import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { AppSnapshot, HostCommand, HostEvent, SourceMessage } from "../shared/contracts.js";
import { CodexDriver, type AgentDriver } from "./driver.js";
import { FeishuConnector } from "./feishu.js";
import { Orchestrator } from "./orchestrator.js";

function sourceContext(sources: SourceMessage[]): string {
  return sources.map((source) => JSON.stringify({
    author: source.author, date: source.createdAt, text: source.text.slice(0, 12_000),
  })).join("\n").slice(0, 32_000);
}

export class HostService {
  private readonly db: DatabaseSync;
  private readonly driver: AgentDriver;
  private readonly orchestrator: Orchestrator;
  private readonly feishu: FeishuConnector;
  private readonly adopting = new Set<string>();
  private stopped = false;

  constructor(dataRoot: string, driver: AgentDriver = new CodexDriver()) {
    mkdirSync(dataRoot, { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(join(dataRoot, "workbench.sqlite"));
    this.db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
    this.driver = driver;
    this.orchestrator = new Orchestrator(this.db, driver, join(dataRoot, "worktrees"));
    const scratch = join(dataRoot, "source-classification");
    mkdirSync(scratch, { recursive: true, mode: 0o700 });
    this.feishu = new FeishuConnector(this.db, async ({ prompt, schema, signal }) => {
      const result = await this.driver.run({ cwd: scratch, prompt, mode: "read-only", outputSchema: schema, signal, dataOnly: true });
      if (result.status !== "completed") throw new Error(result.error ?? "Codex 未能生成飞书建议。");
      return result.text;
    });
  }

  async initialize(): Promise<void> {
    await this.orchestrator.initialize();
    this.feishu.start(() => this.orchestrator.emit("feishu.changed"));
    this.orchestrator.emit("host.ready");
  }

  snapshot(): AppSnapshot {
    return {
      ...this.orchestrator.snapshot(),
      bindings: this.feishu.listBindings(),
      sourceMessages: this.feishu.listMessages(),
      suggestions: this.feishu.listSuggestions(),
    };
  }

  events(after: number): HostEvent[] {
    return this.orchestrator.events(Number.isSafeInteger(after) && after >= 0 ? after : 0);
  }

  subscribe(callback: (event: HostEvent) => void): () => void {
    return this.orchestrator.subscribe(callback);
  }

  async command(command: HostCommand): Promise<unknown> {
    if (!command || typeof command !== "object" || !("type" in command)) throw new Error("无效的工作台请求。");
    if (this.stopped) throw new Error("工作台正在停止。");
    switch (command.type) {
      case "goal.create":
        return this.createGoal(command);
      case "feishu.configure": {
        this.requireProject(command.projectId);
        const binding = this.feishu.configure(command);
        this.orchestrator.emit("feishu.changed");
        return binding;
      }
      case "feishu.pull":
        void this.feishu.pull(command.id).catch(() => undefined);
        return { id: command.id };
      case "source.attach": {
        const snapshot = this.snapshot();
        const source = snapshot.sourceMessages.find((item) => item.id === command.id);
        const goal = snapshot.goals.find((item) => item.id === command.goalId);
        if (!source || !goal || source.projectId !== goal.projectId) throw new Error("请选择同一项目下的任务和消息。");
        const attached = this.feishu.attachMessage(source.id, goal.id);
        this.orchestrator.updateSourceContext(goal.id, sourceContext(this.feishu.listMessages().filter((item) => item.goalId === goal.id)));
        this.orchestrator.emit("feishu.changed", goal.id);
        return attached;
      }
      case "suggestion.dismiss": {
        if (this.adopting.has(command.id)) throw new Error("这条建议正在生成计划。");
        const dismissed = this.feishu.markSuggestion(command.id, "dismissed");
        this.orchestrator.emit("feishu.changed");
        return dismissed;
      }
      default:
        return this.orchestrator.command(command);
    }
  }

  async shutdown(): Promise<void> {
    if (this.stopped) return;
    this.stopped = true;
    this.feishu.stop();
    try {
      await this.orchestrator.shutdown();
    } finally {
      this.driver.close();
      this.db.close();
    }
  }

  private requireProject(projectId: string): void {
    if (!this.orchestrator.snapshot().projects.some((project) => project.id === projectId)) throw new Error("项目不存在。");
  }

  private async createGoal(command: Extract<HostCommand, { type: "goal.create" }>): Promise<unknown> {
    const snapshot = this.snapshot();
    const suggestion = command.suggestionId
      ? snapshot.suggestions.find((item) => item.id === command.suggestionId && item.projectId === command.projectId && item.status === "new")
      : undefined;
    if (command.suggestionId && (!suggestion || this.adopting.has(command.suggestionId))) {
      throw new Error("这条建议已处理或不可用。");
    }
    const ids = [...new Set([...(command.sourceIds ?? []), ...(suggestion?.sourceIds ?? [])])];
    const sources = ids.map((id) => snapshot.sourceMessages.find((item) => item.id === id && item.projectId === command.projectId));
    if (sources.some((source) => !source)) throw new Error("这条来源不属于当前项目。");
    const context = sourceContext(sources.filter((source): source is SourceMessage => source !== undefined));

    if (suggestion) this.adopting.add(suggestion.id);
    try {
      return await this.orchestrator.command(command, context || undefined, (goalId) => {
        if (suggestion) this.feishu.markSuggestion(suggestion.id, "used", goalId);
        for (const id of ids.filter((id) => !suggestion?.sourceIds.includes(id))) this.feishu.attachMessage(id, goalId);
      });
    } finally {
      if (suggestion) this.adopting.delete(suggestion.id);
    }
  }
}
