export type Role = "lead" | "worker" | "reviewer";
export type GoalStatus = "planning" | "awaiting_approval" | "running" | "blocked" | "review" | "delivered" | "cancelled";
export type TaskStatus = "pending" | "running" | "integrating" | "blocked" | "interrupted" | "completed" | "cancelled";
export type RuntimeStatus = "idle" | "running" | "waiting" | "interrupted";

export interface Project {
  id: string;
  name: string;
  path: string;
  verification: string;
  createdAt: string;
}

export interface PlannedTask {
  key: string;
  title: string;
  description: string;
  dependencies: string[];
}

export interface PlanRevision {
  version: number;
  summary: string;
  acceptance: string[];
  tasks: PlannedTask[];
  verification: string;
  baseCommit: string;
  createdAt: string;
}

export interface PlanningActivity {
  text: string;
  at: string;
}

export interface Goal {
  id: string;
  projectId: string;
  title: string;
  prompt: string;
  status: GoalStatus;
  planning?: { startedAt: string; leadStarted: boolean; latestActivity?: PlanningActivity };
  plan?: PlanRevision;
  approvedVersion?: number;
  branch?: string;
  commit?: string;
  error?: string;
  createdAt: string;
  updatedAt: string;
}

export interface Task {
  id: string;
  goalId: string;
  key: string;
  title: string;
  description: string;
  dependencies: string[];
  status: TaskStatus;
  role: Role;
  assignee?: string;
  runtime: RuntimeStatus;
  attempt: number;
  summary?: string;
  error?: string;
  commit?: string;
  worktree?: string;
}

export interface Message {
  id: string;
  goalId: string;
  taskId?: string;
  from: string;
  to?: string;
  text: string;
  kind: "user" | "agent" | "system";
  createdAt: string;
}

export interface Approval {
  id: string;
  goalId: string;
  taskId?: string;
  summary: string;
  createdAt: string;
}

export interface VerificationResult {
  status: "passed" | "failed" | "unconfigured";
  command: string;
  stdout: string;
  stderr: string;
  exitCode?: number;
}

export interface DeliveryDetails {
  branch: string;
  commit: string;
  baseCommit: string;
  diff: string;
  files: string[];
  review: string;
  verification: VerificationResult;
}

export interface FeishuBinding {
  id: string;
  projectId: string;
  profile: string;
  chatId: string;
  enabled: boolean;
  autoSuggest: boolean;
  status: "idle" | "syncing" | "ready" | "error";
  error?: string;
  lastSyncAt?: string;
}

export interface SourceMessage {
  id: string;
  bindingId: string;
  projectId: string;
  author: string;
  text: string;
  createdAt: string;
  url?: string;
  goalId?: string;
}

export interface Suggestion {
  id: string;
  projectId: string;
  sourceIds: string[];
  title: string;
  reason: string;
  goalPrompt: string;
  status: "new" | "used" | "dismissed";
  createdAt: string;
}

export interface AppSnapshot {
  projects: Project[];
  goals: Goal[];
  tasks: Task[];
  messages: Message[];
  approvals: Approval[];
  bindings: FeishuBinding[];
  sourceMessages: SourceMessage[];
  suggestions: Suggestion[];
  cursor: number;
}

export interface HostEvent {
  seq: number;
  kind: string;
  goalId?: string;
  createdAt: string;
}

export type HostCommand =
  | { type: "project.add"; path: string; name?: string; verification?: string }
  | { type: "project.update"; id: string; name?: string; verification?: string }
  | { type: "goal.create"; projectId: string; prompt: string; sourceIds?: string[]; suggestionId?: string }
  | { type: "goal.revise"; goalId: string; feedback: string }
  | { type: "goal.approve"; goalId: string; version: number }
  | { type: "goal.cancel"; goalId: string }
  | { type: "goal.delivery"; goalId: string }
  | { type: "goal.retry"; goalId: string }
  | { type: "task.message"; taskId: string; text: string }
  | { type: "task.retry"; taskId: string }
  | { type: "approval.resolve"; id: string; allow: boolean }
  | { type: "feishu.configure"; id?: string; projectId: string; profile: string; chatId: string; enabled: boolean; autoSuggest: boolean }
  | { type: "feishu.pull"; id: string }
  | { type: "source.attach"; id: string; goalId: string }
  | { type: "suggestion.dismiss"; id: string };

export interface DesktopApi {
  snapshot(): Promise<AppSnapshot>;
  command(command: HostCommand): Promise<unknown>;
  events(after: number): Promise<HostEvent[]>;
  onEvent(callback: (event: HostEvent) => void): () => void;
  chooseRepository(): Promise<string | null>;
  openExternal(url: string): Promise<void>;
}

export const ipc = {
  snapshot: "necromancer:snapshot",
  command: "necromancer:command",
  events: "necromancer:events",
  event: "necromancer:event",
  chooseRepository: "necromancer:choose-repository",
  openExternal: "necromancer:open-external",
} as const;
declare global {
  interface Window {
    necromancer: DesktopApi;
  }
}
