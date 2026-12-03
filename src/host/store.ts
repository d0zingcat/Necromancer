import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import type {
  AppSnapshot, Approval, DeliveryDetails, Goal, HostEvent, Message, PlanningActivity, PlanRevision, Project, Task, VerificationResult,
} from '../shared/contracts.js';
import type { IntegrationProposal } from './git.js';

export interface Call {
  id: string;
  phase: 'planning' | 'worker' | 'reviewer';
  startedAt?: string;
  latestActivity?: PlanningActivity;
  threadId?: string;
  turnId?: string;
}

export interface StoredGoal extends Goal {
  sourceContext?: string;
  planningFeedback?: string;
  planningBase?: string;
  planningVerification?: string;
  call?: Call;
  leadThreadId?: string;
  delivery?: DeliveryDetails;
  verification?: VerificationResult;
}

export interface StoredTask extends Task {
  call?: Call;
  lastCall?: Call;
  threadId?: string;
  baseSha?: string;
  artifactSha?: string;
  integration?: IntegrationProposal;
  verification?: VerificationResult;
}

export interface StoredApproval extends Approval {
  requestId: string;
  callId: string;
}

type JsonRow = { body: string };

function parse<T>(row: JsonRow): T {
  return JSON.parse(row.body) as T;
}

function json(value: unknown): string {
  return JSON.stringify(value);
}

function publicGoal(goal: StoredGoal): Goal {
  const { sourceContext, planningFeedback, planningBase, planningVerification, call, leadThreadId, delivery, verification, ...value } = goal;
  if (value.status === 'planning' && call?.phase === 'planning') {
    return {
      ...value,
      planning: {
        startedAt: call.startedAt ?? value.updatedAt,
        leadStarted: Boolean(call.turnId),
        latestActivity: call.latestActivity,
      },
    };
  }
  return value;
}

function publicTask(task: StoredTask): Task {
  const { call, lastCall, threadId, baseSha, artifactSha, integration, verification, ...value } = task;
  return value;
}

function publicApproval(approval: StoredApproval): Approval {
  const { requestId, callId, ...value } = approval;
  return value;
}

export class OrchestrationStore {
  constructor(readonly db: DatabaseSync) {
    db.exec(`
      PRAGMA foreign_keys = ON;
      PRAGMA busy_timeout = 5000;
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS orchestration_projects (
        id TEXT PRIMARY KEY, path TEXT NOT NULL UNIQUE, body TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS orchestration_goals (
        id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES orchestration_projects(id), body TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS orchestration_plans (
        goal_id TEXT NOT NULL REFERENCES orchestration_goals(id), version INTEGER NOT NULL, body TEXT NOT NULL,
        PRIMARY KEY (goal_id, version)
      );
      CREATE TABLE IF NOT EXISTS orchestration_tasks (
        id TEXT PRIMARY KEY, goal_id TEXT NOT NULL REFERENCES orchestration_goals(id), body TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS orchestration_tasks_goal ON orchestration_tasks(goal_id);
      CREATE TABLE IF NOT EXISTS orchestration_attempts (
        task_id TEXT NOT NULL REFERENCES orchestration_tasks(id), attempt INTEGER NOT NULL, body TEXT NOT NULL,
        PRIMARY KEY (task_id, attempt)
      );
      CREATE TABLE IF NOT EXISTS orchestration_messages (
        id TEXT PRIMARY KEY, goal_id TEXT NOT NULL REFERENCES orchestration_goals(id), body TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS orchestration_messages_goal ON orchestration_messages(goal_id);
      CREATE TABLE IF NOT EXISTS orchestration_approvals (
        id TEXT PRIMARY KEY, call_id TEXT NOT NULL, request_id TEXT NOT NULL, body TEXT NOT NULL,
        UNIQUE (call_id, request_id)
      );
      CREATE TABLE IF NOT EXISTS orchestration_events (
        seq INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, goal_id TEXT, created_at TEXT NOT NULL
      );
    `);
  }

  private one<T>(sql: string, ...values: SQLInputValue[]): T | undefined {
    const row = this.db.prepare(sql).get(...values) as JsonRow | undefined;
    return row ? parse<T>(row) : undefined;
  }

  private many<T>(sql: string, ...values: SQLInputValue[]): T[] {
    return (this.db.prepare(sql).all(...values) as JsonRow[]).map(parse<T>);
  }

  transaction<T>(update: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const value = update();
      this.db.exec('COMMIT');
      return value;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  project(id: string): Project | undefined {
    return this.one('SELECT body FROM orchestration_projects WHERE id = ?', id);
  }

  projectByPath(path: string): Project | undefined {
    return this.one('SELECT body FROM orchestration_projects WHERE path = ?', path);
  }

  saveProject(project: Project): void {
    this.db.prepare(`INSERT INTO orchestration_projects (id, path, body) VALUES (?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET body = excluded.body`).run(project.id, project.path, json(project));
  }

  goal(id: string): StoredGoal | undefined {
    return this.one('SELECT body FROM orchestration_goals WHERE id = ?', id);
  }

  goals(): StoredGoal[] {
    return this.many('SELECT body FROM orchestration_goals ORDER BY rowid');
  }

  saveGoal(goal: StoredGoal): void {
    this.db.prepare(`INSERT INTO orchestration_goals (id, project_id, body) VALUES (?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET body = excluded.body`).run(goal.id, goal.projectId, json(goal));
  }

  savePlan(goalId: string, plan: PlanRevision): void {
    this.db.prepare('INSERT INTO orchestration_plans (goal_id, version, body) VALUES (?, ?, ?)')
      .run(goalId, plan.version, json(plan));
  }

  task(id: string): StoredTask | undefined {
    return this.one('SELECT body FROM orchestration_tasks WHERE id = ?', id);
  }

  tasks(goalId: string): StoredTask[] {
    return this.many('SELECT body FROM orchestration_tasks WHERE goal_id = ? ORDER BY rowid', goalId);
  }

  attempt(taskId: string, attempt: number): StoredTask | undefined {
    return this.one('SELECT body FROM orchestration_attempts WHERE task_id = ? AND attempt = ?', taskId, attempt);
  }

  saveTask(task: StoredTask, snapshotAttempt = true): void {
    this.db.prepare(`INSERT INTO orchestration_tasks (id, goal_id, body) VALUES (?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET body = excluded.body`).run(task.id, task.goalId, json(task));
    if (snapshotAttempt && task.attempt > 0) {
      this.db.prepare(`INSERT INTO orchestration_attempts (task_id, attempt, body) VALUES (?, ?, ?)
        ON CONFLICT(task_id, attempt) DO UPDATE SET body = excluded.body`).run(task.id, task.attempt, json(task));
    }
  }

  addMessage(message: Message): boolean {
    return Boolean(this.db.prepare('INSERT OR IGNORE INTO orchestration_messages (id, goal_id, body) VALUES (?, ?, ?)')
      .run(message.id, message.goalId, json(message)).changes);
  }

  messages(goalId: string): Message[] {
    return this.many('SELECT body FROM orchestration_messages WHERE goal_id = ? ORDER BY rowid', goalId);
  }

  approval(id: string): StoredApproval | undefined {
    return this.one('SELECT body FROM orchestration_approvals WHERE id = ?', id);
  }

  addApproval(approval: StoredApproval): boolean {
    return Boolean(this.db.prepare(`INSERT OR IGNORE INTO orchestration_approvals (id, call_id, request_id, body)
      VALUES (?, ?, ?, ?)`).run(approval.id, approval.callId, approval.requestId, json(approval)).changes);
  }

  removeApproval(id: string): void {
    this.db.prepare('DELETE FROM orchestration_approvals WHERE id = ?').run(id);
  }

  clearApprovals(callId: string): void {
    this.db.prepare('DELETE FROM orchestration_approvals WHERE call_id = ?').run(callId);
  }

  hasApprovals(callId: string): boolean {
    return Boolean(this.db.prepare('SELECT 1 FROM orchestration_approvals WHERE call_id = ? LIMIT 1').get(callId));
  }

  appendEvent(kind: string, goalId?: string): HostEvent {
    const createdAt = new Date().toISOString();
    const { lastInsertRowid } = this.db.prepare('INSERT INTO orchestration_events (kind, goal_id, created_at) VALUES (?, ?, ?)')
      .run(kind, goalId ?? null, createdAt);
    return { seq: Number(lastInsertRowid), kind, goalId, createdAt };
  }

  events(after: number): HostEvent[] {
    const rows = this.db.prepare(`SELECT seq, kind, goal_id AS goalId, created_at AS createdAt
      FROM orchestration_events WHERE seq > ? ORDER BY seq LIMIT 1000`).all(after) as unknown as Array<HostEvent & { goalId: string | null }>;
    return rows.map(row => ({ ...row, goalId: row.goalId ?? undefined }));
  }

  snapshot(): AppSnapshot {
    const cursor = this.db.prepare('SELECT COALESCE(MAX(seq), 0) AS seq FROM orchestration_events').get() as { seq: number };
    return {
      cursor: cursor.seq,
      projects: this.many('SELECT body FROM orchestration_projects ORDER BY rowid'),
      goals: this.goals().map(publicGoal),
      tasks: this.many<StoredTask>('SELECT body FROM orchestration_tasks ORDER BY rowid').map(publicTask),
      messages: this.many('SELECT body FROM orchestration_messages ORDER BY rowid'),
      approvals: this.many<StoredApproval>('SELECT body FROM orchestration_approvals ORDER BY rowid').map(publicApproval),
      bindings: [],
      sourceMessages: [],
      suggestions: [],
    };
  }
}
