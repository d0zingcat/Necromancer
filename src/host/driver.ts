import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomUUID } from "node:crypto";
import { accessSync, constants } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { createInterface } from "node:readline";

export interface AgentRuntimeEvent {
  type: "output" | "approval" | "activity";
  text: string;
  approval?: { id: string; summary: string };
}

export interface AgentRunRequest {
  threadId?: string;
  cwd: string;
  prompt: string;
  mode: "read-only" | "workspace-write";
  outputSchema?: Record<string, unknown>;
  dataOnly?: boolean;
  onStarted?: (threadId: string, turnId: string) => void;
  onEvent?: (event: AgentRuntimeEvent) => void;
  onTool?: (name: string, args: unknown, identity: { threadId: string; turnId: string; callId: string }) => unknown | Promise<unknown>;
  signal?: AbortSignal;
}

export interface AgentRunResult {
  threadId: string;
  turnId: string;
  status: "completed" | "failed" | "interrupted";
  text: string;
  error?: string;
}

export interface AgentDriver {
  run(request: AgentRunRequest): Promise<AgentRunResult>;
  steer(threadId: string, turnId: string, text: string): Promise<void>;
  interrupt(threadId: string, turnId: string): Promise<void>;
  reconcile(threadId: string, turnId: string): Promise<AgentRunResult | undefined>;
  approval(requestId: string, allow: boolean): Promise<void>;
  close(): void;
}

type ObjectValue = Record<string, unknown>;
type RpcId = number | string;
type ActiveTurn = {
  request: AgentRunRequest;
  turnId: string;
  deltas: string;
  finalText: string;
  done: (result: AgentRunResult) => void;
  abort: () => void;
};

type RpcWaiter = {
  resolve: (result: ObjectValue) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
};

const readMailbox = {
  type: "function",
  name: "read_mailbox",
  description: "Read messages and handoffs addressed to your current task in Necromancer.",
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
};
const sendMessage = {
  type: "function",
  name: "send_message",
  description: "Send a durable work handoff or question to another task or the project lead. Use the exact task key from the plan, or lead.",
  inputSchema: {
    type: "object",
    properties: { to: { type: "string" }, text: { type: "string" } },
    required: ["to", "text"],
    additionalProperties: false,
  },
};

export function childEnvironment(): NodeJS.ProcessEnv {
  return {
    ...process.env,
    PATH: [...new Set([
      ...(process.env.PATH ?? "").split(delimiter).filter(Boolean),
      "/opt/homebrew/bin",
      "/usr/local/bin",
      join(homedir(), ".local", "bin"),
      join(homedir(), ".npm-global", "bin"),
      "/usr/bin",
      "/bin",
    ])].join(delimiter),
  };
}

function executable(command: string, env: NodeJS.ProcessEnv): string {
  if (command.includes("/") || command.includes("\\")) return command;
  for (const directory of (env.PATH ?? "").split(delimiter)) {
    const path = join(directory, command);
    try {
      accessSync(path, constants.X_OK);
      return path;
    } catch {
      // Try the next PATH entry.
    }
  }
  return command;
}

function record(input: unknown): ObjectValue {
  return input !== null && typeof input === "object" && !Array.isArray(input) ? input as ObjectValue : {};
}

function string(input: unknown): string {
  return typeof input === "string" ? input : "";
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function resultOf(threadId: string, turn: ObjectValue, fallback: string): AgentRunResult | undefined {
  if (turn.status !== "completed" && turn.status !== "failed" && turn.status !== "interrupted") return undefined;
  const messages = (Array.isArray(turn.items) ? turn.items : []).map(record)
    .filter((item) => item.type === "agentMessage" && typeof item.text === "string");
  const finalMessages = messages.filter((item) => item.phase === "final_answer");
  return {
    threadId,
    turnId: string(turn.id),
    status: turn.status,
    text: string((finalMessages.at(-1) ?? messages.at(-1))?.text) || fallback.trim(),
    error: string(record(turn.error).message) || undefined,
  };
}

export class CodexDriver implements AgentDriver {
  private child?: ChildProcessWithoutNullStreams;
  private init?: Promise<void>;
  private nextId = 1;
  private readonly pending = new Map<RpcId, RpcWaiter>();
  private readonly active = new Map<string, ActiveTurn>();
  private readonly loaded = new Set<string>();
  private readonly approvals = new Map<string, { id: RpcId; threadId: string }>();
  private stopped = false;

  constructor(private readonly options: { binary?: string; args?: string[]; env?: NodeJS.ProcessEnv; rpcTimeoutMs?: number } = {}) {}

  async connect(): Promise<void> {
    if (this.stopped) throw new Error("Codex driver 已停止。");
    this.init ??= this.start();
    try {
      await this.init;
    } catch (error) {
      this.child?.kill();
      this.init = undefined;
      throw error;
    }
  }

  private async start(): Promise<void> {
    const env = this.options.env ?? childEnvironment();
    const binary = executable(this.options.binary ?? process.env.NECROMANCER_CODEX_BIN ?? "codex", env);
    const child = spawn(binary, this.options.args ?? ["app-server", "--listen", "stdio://"], { env, stdio: "pipe" });
    this.child = child;
    child.stderr.resume();
    child.stdin.on("error", () => undefined);
    const input = createInterface({ input: child.stdout, crlfDelay: Infinity });
    input.on("line", (line) => {
      try {
        const event = record(JSON.parse(line));
        void this.receive(event).catch(() => undefined);
      } catch {
        // Ignore stdout that does not belong to the JSONL protocol.
      }
    });
    child.once("error", (error) => this.disconnected(child, error));
    child.once("exit", (code, signal) => this.disconnected(child, new Error(
      `Codex App Server 已退出（${signal ?? code ?? "未知状态"}）。`,
    )));
    await this.rpc("initialize", {
      clientInfo: { name: "necromancer", title: "Necromancer", version: "0.1.0" },
      capabilities: { experimentalApi: true },
    });
    this.send({ method: "initialized" });
  }

  private send(payload: ObjectValue): void {
    if (!this.child?.stdin.writable) throw new Error("Codex App Server 未连接。");
    this.child.stdin.write(JSON.stringify(payload) + "\n");
  }

  private rpc(method: string, params: ObjectValue): Promise<ObjectValue> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Codex ${method} 响应超时。`));
      }, this.options.rpcTimeoutMs ?? 45_000);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.send({ id, method, params });
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(error);
      }
    });
  }

  private disconnected(child: ChildProcessWithoutNullStreams, error: Error): void {
    if (this.child !== child) return;
    this.child = undefined;
    this.init = undefined;
    this.loaded.clear();
    this.approvals.clear();
    for (const waiter of this.pending.values()) {
      clearTimeout(waiter.timer);
      waiter.reject(error);
    }
    this.pending.clear();
    for (const [threadId, active] of this.active) {
      this.finish(threadId, { threadId, turnId: active.turnId, status: "interrupted", text: active.finalText || active.deltas, error: error.message });
    }
  }

  async run(request: AgentRunRequest): Promise<AgentRunResult> {
    request.signal?.throwIfAborted();
    await this.connect();
    const approvalPolicy = request.mode === "read-only" ? "never" : "on-request";
    const sandbox = request.mode === "read-only" ? "read-only" : "workspace-write";
    const config = {
      // Agent turns inherit the user's auth and model configuration, but use the host's task boundary.
      "features.multi_agent": false,
      ...(request.dataOnly ? {
        "features.shell_tool": false,
        "features.apps": false,
        web_search: "disabled",
        mcp_servers: {},
      } : {}),
    };
    let threadId = request.threadId ?? "";
    if (!threadId) {
      const created = await this.rpc("thread/start", {
        cwd: request.cwd, approvalPolicy, approvalsReviewer: "user", sandbox, config,
        ...(request.onTool ? { dynamicTools: [readMailbox, sendMessage] } : {}),
      });
      threadId = string(record(created.thread).id);
      if (!threadId) throw new Error("Codex 未返回会话 ID。");
      this.loaded.add(threadId);
    } else if (!this.loaded.has(threadId)) {
      await this.rpc("thread/resume", { threadId, cwd: request.cwd, excludeTurns: true, approvalPolicy, approvalsReviewer: "user", sandbox, config });
      this.loaded.add(threadId);
    }
    if (this.active.has(threadId)) throw new Error("当前 Codex 会话仍在执行上一轮。");
    request.signal?.throwIfAborted();

    let resolveTurn!: (result: AgentRunResult) => void;
    const finished = new Promise<AgentRunResult>((resolve) => { resolveTurn = resolve; });
    const active: ActiveTurn = {
      request, turnId: "", deltas: "", finalText: "", done: resolveTurn,
      abort: () => {
        if (active.turnId) {
          void this.interrupt(threadId, active.turnId).catch(() => undefined);
        }
      },
    };
    this.active.set(threadId, active);
    request.signal?.addEventListener("abort", active.abort, { once: true });
    const sandboxPolicy = request.mode === "read-only"
      ? { type: "readOnly", networkAccess: false }
      : {
        type: "workspaceWrite", writableRoots: [request.cwd], networkAccess: false,
        excludeSlashTmp: true, excludeTmpdirEnvVar: true,
      };

    try {
      const started = await this.rpc("turn/start", {
        threadId,
        cwd: request.cwd,
        input: [{ type: "text", text: request.prompt }],
        approvalPolicy,
        approvalsReviewer: "user",
        sandboxPolicy,
        outputSchema: request.outputSchema,
      });
      const turn = record(started.turn);
      this.started(threadId, string(turn.id));
      const terminal = resultOf(threadId, turn, active.finalText || active.deltas);
      if (terminal) this.finish(threadId, terminal);
      return await finished;
    } catch (error) {
      const hasProviderTurn = Boolean(active.turnId);
      this.finish(threadId, {
        threadId, turnId: active.turnId, status: hasProviderTurn ? "interrupted" : "failed",
        text: active.finalText || active.deltas, error: messageOf(error),
      });
      return await finished;
    }
  }

  private started(threadId: string, turnId: string): void {
    const active = this.active.get(threadId);
    if (!active || !turnId || active.turnId) return;
    active.turnId = turnId;
    active.request.onStarted?.(threadId, turnId);
    if (active.request.signal?.aborted) active.abort();
  }

  private finish(threadId: string, result: AgentRunResult): void {
    const active = this.active.get(threadId);
    if (!active) return;
    active.request.signal?.removeEventListener("abort", active.abort);
    this.active.delete(threadId);
    for (const [id, request] of this.approvals) {
      if (request.threadId === threadId) this.approvals.delete(id);
    }
    active.done(result);
  }

  async steer(threadId: string, turnId: string, text: string): Promise<void> {
    await this.connect();
    await this.rpc("turn/steer", { threadId, expectedTurnId: turnId, input: [{ type: "text", text }] });
  }

  async interrupt(threadId: string, turnId: string): Promise<void> {
    await this.connect();
    await this.rpc("turn/interrupt", { threadId, turnId });
  }

  async reconcile(threadId: string, turnId: string): Promise<AgentRunResult | undefined> {
    await this.connect();
    try {
      const response = await this.rpc("thread/read", { threadId, includeTurns: true });
      const turns = record(response.thread).turns;
      const turn = Array.isArray(turns) ? turns.map(record).find((item) => item.id === turnId) : undefined;
      return turn ? resultOf(threadId, turn, "") : undefined;
    } catch {
      return undefined;
    }
  }

  async approval(requestId: string, allow: boolean): Promise<void> {
    const request = this.approvals.get(requestId);
    if (!request) throw new Error("该 Codex 审批已结束或已失效。");
    this.send({ id: request.id, result: { decision: allow ? "accept" : "decline" } });
    this.approvals.delete(requestId);
  }

  close(): void {
    this.stopped = true;
    const child = this.child;
    if (!child) return;
    child.kill();
    this.disconnected(child, new Error("Codex App Server 已停止。"));
  }

  private async receive(message: ObjectValue): Promise<void> {
    const id = typeof message.id === "string" || typeof message.id === "number" ? message.id : undefined;
    const method = string(message.method);
    if (!method && id !== undefined) {
      const waiter = this.pending.get(id);
      if (!waiter) return;
      this.pending.delete(id);
      clearTimeout(waiter.timer);
      if (message.error) waiter.reject(new Error(string(record(message.error).message) || "Codex 请求失败。"));
      else waiter.resolve(record(message.result));
      return;
    }

    const params = record(message.params);
    const threadId = string(params.threadId);
    const turnId = string(params.turnId);
    const active = this.active.get(threadId);
    if (id !== undefined) {
      await this.receiveRequest(id, method, params, active);
      return;
    }
    if (!active || (turnId && active.turnId && turnId !== active.turnId)) return;
    const turn = record(params.turn);
    if (method === "turn/started") this.started(threadId, string(turn.id));
    else if (method === "turn/completed" && (!active.turnId || turn.id === active.turnId)) {
      this.started(threadId, string(turn.id));
      const result = resultOf(threadId, turn, active.finalText || active.deltas);
      if (result) this.finish(threadId, result);
    } else if (method === "item/agentMessage/delta") {
      const delta = string(params.delta);
      active.deltas = (active.deltas + delta).slice(-128_000);
      active.request.onEvent?.({ type: "output", text: delta });
    } else if (method === "item/completed") {
      const item = record(params.item);
      if (item.type === "agentMessage" && item.phase !== "commentary") active.finalText = string(item.text);
    } else if (method === "item/started") {
      const item = record(params.item);
      const labels: Record<string, string> = {
        commandExecution: "运行命令", fileChange: "编辑文件", dynamicToolCall: "团队协作", collabAgentToolCall: "团队协作",
      };
      const label = labels[string(item.type)];
      if (label) active.request.onEvent?.({ type: "activity", text: label });
    }
  }

  private async receiveRequest(id: RpcId, method: string, params: ObjectValue, active?: ActiveTurn): Promise<void> {
    if (method === "item/tool/call") {
      let result: { success: boolean; contentItems: Array<{ type: "inputText"; text: string }> };
      try {
        if (!active?.request.onTool || (active.turnId && active.turnId !== params.turnId)) {
          throw new Error("当前任务没有可用的团队工具。");
        }
        const answer = await active.request.onTool(string(params.tool), params.arguments, {
          threadId: string(params.threadId), turnId: string(params.turnId), callId: string(params.callId),
        });
        result = { success: true, contentItems: [{ type: "inputText", text: JSON.stringify(answer ?? null) }] };
      } catch (error) {
        result = { success: false, contentItems: [{ type: "inputText", text: messageOf(error) }] };
      }
      this.send({ id, result });
      return;
    }
    if (method === "item/commandExecution/requestApproval" || method === "item/fileChange/requestApproval") {
      if (!active?.request.onEvent || active.request.mode === "read-only" || (active.turnId && active.turnId !== params.turnId)) {
        this.send({ id, result: { decision: "decline" } });
        return;
      }
      const requestId = randomUUID();
      this.approvals.set(requestId, { id, threadId: string(params.threadId) });
      const summary = [string(params.command), string(params.reason), string(params.cwd)].filter(Boolean).join("\n") || "Codex 请求批准此操作。";
      active.request.onEvent({ type: "approval", text: summary, approval: { id: requestId, summary } });
      return;
    }
    this.send({ id, error: { code: -32601, message: "This request is unavailable in Necromancer." } });
  }
}
