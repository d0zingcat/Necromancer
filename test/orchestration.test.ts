import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import type { AgentDriver, AgentRunRequest, AgentRunResult } from '../src/host/driver.js';
import { runVerification } from '../src/host/git.js';
import { Orchestrator } from '../src/host/orchestrator.js';
import { OrchestrationStore } from '../src/host/store.js';
import type { DeliveryDetails, Goal, Project } from '../src/shared/contracts.js';

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args],
    { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

async function eventually<T>(check: () => T | undefined): Promise<T> {
  const end = Date.now() + 10_000;
  while (Date.now() < end) {
    const result = check();
    if (result !== undefined) return result;
    await delay(15);
  }
  assert.fail('State did not reach the expected condition');
}

class Driver implements AgentDriver {
  requests: AgentRunRequest[] = [];
  workerTurns = 0;
  peakWorkers = 0;
  cycle = false;
  conflict = false;
  pending = new Map<string, AgentRunResult>();
  constructor(private readonly failVerification = false) {}

  async run(request: AgentRunRequest): Promise<AgentRunResult> {
    this.requests.push(request);
    const threadId = request.threadId ?? `thread-${this.requests.length}`;
    const turnId = `turn-${this.requests.length}`;
    request.onStarted?.(threadId, turnId);
    let text: string;
    if (request.prompt.startsWith('You are the read-only lead')) {
      const tasks = [
        { key: 'a', title: 'First task', description: 'Implement A', dependencies: this.cycle ? ['c'] : [] },
        { key: 'b', title: 'Second task', description: 'Implement B', dependencies: [] },
        { key: 'c', title: 'Dependent task', description: 'Implement C', dependencies: ['a', 'b'] },
      ];
      text = JSON.stringify({ summary: 'Proposed plan', acceptance: ['A, B and C are present'], tasks });
    } else if (request.prompt.startsWith('Independently review')) {
      assert.equal(request.mode, 'read-only');
      for (const name of ['a', 'b', 'c']) assert.equal(await readFile(join(request.cwd, name), 'utf8'), name);
      text = JSON.stringify({ verdict: 'approved', summary: 'Candidate matches acceptance criteria', findings: [] });
    } else {
      assert.equal(request.mode, 'workspace-write');
      const key = /worker (\w+) on/.exec(request.prompt)?.[1];
      assert.ok(key);
      this.workerTurns++;
      this.peakWorkers = Math.max(this.peakWorkers, this.workerTurns);
      try {
        if (key === 'c') {
          for (const name of ['a', 'b']) assert.equal(await readFile(join(request.cwd, name), 'utf8'), name);
          const inbox = await request.onTool?.('read_mailbox', {}, { threadId, turnId, callId: 'read' }) as { messages: { text: string }[] };
          assert.ok(inbox.messages.find(message => message.text === 'A is available for C'));
        }
        if (key === 'a') {
          const identity = { threadId, turnId, callId: 'send' };
          await request.onTool?.('send_message', { to: 'c', text: 'A is available for C' }, identity);
          await request.onTool?.('send_message', { to: 'c', text: 'A is available for C' }, identity);
        }
        if (key !== 'c') await delay(90);
        await writeFile(join(request.cwd, key), key);
        if (this.conflict && key === 'b') await writeFile(join(request.cwd, 'a'), 'conflicting worker output');
        if (this.failVerification) await writeFile(join(request.cwd, 'unverified'), 'bad');
        text = `Implemented ${key}`;
      } finally {
        this.workerTurns--;
      }
    }
    const result = { threadId, turnId, status: 'completed', text } as const;
    this.pending.set(turnId, result);
    return result;
  }

  async steer(): Promise<void> {}
  async interrupt(): Promise<void> {}
  async reconcile(_threadId: string, turnId: string): Promise<AgentRunResult | undefined> { return this.pending.get(turnId); }
  async approval(): Promise<void> {}
  close(): void {}
}

async function fixture(t: TestContext, driver = new Driver()) {
  const root = await mkdtemp(join(tmpdir(), 'necromancer-orchestration-'));
  const path = join(root, 'project');
  await mkdir(path);
  git(path, 'init', '--initial-branch=main');
  git(path, 'config', 'user.email', 'test@example.invalid');
  git(path, 'config', 'user.name', 'Necromancer Test');
  await writeFile(join(path, 'baseline'), 'baseline');
  git(path, 'add', 'baseline');
  git(path, 'commit', '-m', 'Initial project');
  const db = new DatabaseSync(join(root, 'state.sqlite'));
  const runtime = join(root, 'worktrees');
  const orchestrator = new Orchestrator(db, driver, runtime);
  t.after(async () => {
    await orchestrator.shutdown();
    db.close();
    await rm(root, { recursive: true, force: true });
  });
  await orchestrator.initialize();
  return { root, path, db, runtime, orchestrator, driver };
}

test('adding an unborn repository explains how to proceed and preserves local files and index', async t => {
  const { root, orchestrator, driver } = await fixture(t);
  const path = join(root, 'unborn');
  await mkdir(path);
  git(path, 'init', '--initial-branch=main');
  const stagedPath = join(path, 'staged.txt');
  const untrackedPath = join(path, 'untracked.txt');
  await writeFile(stagedPath, 'staged contents\n');
  git(path, 'add', 'staged.txt');
  await writeFile(stagedPath, 'working-copy edits\n');
  await writeFile(untrackedPath, 'untracked contents\n');
  const beforeStatus = git(path, 'status', '--porcelain');
  const indexPath = join(path, '.git', 'index');
  const beforeIndex = await readFile(indexPath);

  await assert.rejects(orchestrator.command({ type: 'project.add', path }), error => {
    assert.ok(error instanceof Error);
    assert.match(error.message, /当前分支还没有提交/);
    assert.match(error.message, /(?:请|先)[^。]*提交/);
    return true;
  });

  assert.deepEqual(await readFile(indexPath), beforeIndex);
  assert.equal(await readFile(stagedPath, 'utf8'), 'working-copy edits\n');
  assert.equal(await readFile(untrackedPath, 'utf8'), 'untracked contents\n');
  assert.equal(git(path, 'show', ':staged.txt'), 'staged contents');
  assert.equal(git(path, 'status', '--porcelain'), beforeStatus);
  assert.equal(git(path, 'symbolic-ref', '--short', 'HEAD'), 'main');
  assert.equal(git(path, 'branch', '--list'), '');
  assert.equal(orchestrator.snapshot().projects.length, 0);
  assert.equal(driver.requests.length, 0);
});

test('adding a non-Git directory reports a missing Git working tree', async t => {
  const { root, orchestrator } = await fixture(t);
  const path = join(root, 'non-git');
  await mkdir(path);

  await assert.rejects(orchestrator.command({ type: 'project.add', path }), /没有找到可用的 Git 工作区/);
  assert.equal(orchestrator.snapshot().projects.length, 0);
});

test('adding a committed repository accepts a detached HEAD', async t => {
  const { path, orchestrator } = await fixture(t);
  const commit = git(path, 'rev-parse', 'HEAD');
  git(path, 'switch', '--detach', commit);

  const project = await orchestrator.command({ type: 'project.add', path }) as Project;
  assert.equal(project.path, await realpath(path));
  assert.equal(git(path, 'rev-parse', '--abbrev-ref', 'HEAD'), 'HEAD');
  assert.equal(git(path, 'rev-parse', 'HEAD'), commit);
});

test('planning snapshots show the lead starting and its latest activity until a plan is proposed', async t => {
  class PlanningDriver extends Driver {
    override run(request: AgentRunRequest): Promise<AgentRunResult> {
      return super.run({
        ...request,
        onStarted(threadId, turnId) {
          request.onStarted?.(threadId, turnId);
          request.onEvent?.({ type: 'activity', text: '运行命令' });
          request.onEvent?.({ type: 'activity', text: '团队协作' });
        },
      });
    }
  }

  const { path, orchestrator } = await fixture(t, new PlanningDriver());
  const project = await orchestrator.command({ type: 'project.add', path }) as Project;
  const updates: Array<{ kind: string; goal: Goal }> = [];
  const unsubscribe = orchestrator.subscribe(event => {
    if (!['plan.started', 'agent.started', 'plan.activity', 'plan.proposed'].includes(event.kind)) return;
    const goal = orchestrator.snapshot().goals.find(item => item.id === event.goalId);
    if (goal) updates.push({ kind: event.kind, goal });
  });
  t.after(unsubscribe);

  await orchestrator.command({ type: 'goal.create', projectId: project.id, prompt: 'Implement the goal' });
  await eventually(() => updates.some(update => update.kind === 'plan.proposed') ? true : undefined);

  assert.deepEqual(updates.map(update => update.kind), ['plan.started', 'agent.started', 'plan.activity', 'plan.activity', 'plan.proposed']);
  const [preparing, started, command, collaboration, proposed] = updates.map(update => update.goal);
  const startedAt = preparing.planning?.startedAt;
  assert.ok(startedAt && Number.isFinite(Date.parse(startedAt)));
  assert.equal(preparing.planning?.leadStarted, false);
  assert.equal(started.planning?.leadStarted, true);
  assert.equal(started.planning?.latestActivity, undefined);
  assert.equal(command.planning?.latestActivity?.text, '运行命令');
  assert.equal(collaboration.planning?.latestActivity?.text, '团队协作');
  assert.equal(collaboration.planning?.startedAt, startedAt);
  assert.ok(Date.parse(collaboration.planning?.latestActivity?.at ?? '') >= Date.parse(startedAt));
  assert.equal(proposed.status, 'awaiting_approval');
  assert.equal(proposed.planning, undefined);
});

test('approval pins a plan, workers respect the DAG, and Git only advances the tested candidate', async t => {
  const { path, orchestrator, driver } = await fixture(t);
  const originalHead = git(path, 'rev-parse', 'HEAD');
  await writeFile(join(path, 'baseline'), 'user working copy');
  const project = await orchestrator.command({ type: 'project.add', path, verification: 'test -f baseline' }) as Project;
  const goal = await orchestrator.command({ type: 'goal.create', projectId: project.id, prompt: 'Implement A, B and C' }, 'External sample') as Goal;
  const getGoal = () => orchestrator.snapshot().goals.find(item => item.id === goal.id)!;
  await eventually(() => getGoal().status === 'awaiting_approval' ? true : undefined);
  assert.equal(driver.requests.length, 1);
  assert.equal(git(path, 'branch', '--list', 'necromancer/*'), '');
  orchestrator.updateSourceContext(goal.id, 'Additional linked source');
  assert.equal(driver.requests.length, 1);
  await orchestrator.command({ type: 'goal.revise', goalId: goal.id, feedback: 'Keep all three tasks' });
  await eventually(() => getGoal().plan?.version === 2 ? true : undefined);
  assert.match(driver.requests[1].prompt, /> Additional linked source/);
  await assert.rejects(orchestrator.command({ type: 'goal.approve', goalId: goal.id, version: 1 }), /current pending/);
  await orchestrator.command({ type: 'goal.approve', goalId: goal.id, version: 2 });
  await orchestrator.command({ type: 'goal.approve', goalId: goal.id, version: 2 });
  await eventually(() => ['blocked', 'delivered'].includes(getGoal().status) ? getGoal() : undefined);
  const final = getGoal();
  assert.equal(final.status, 'delivered', JSON.stringify(orchestrator.snapshot()));
  assert.equal(driver.peakWorkers, 2);
  const delivery = await orchestrator.command({ type: 'goal.delivery', goalId: goal.id }) as DeliveryDetails;
  assert.equal(delivery.verification.status, 'passed');
  assert.deepEqual(delivery.files, ['a', 'b', 'c']);
  assert.equal(git(path, 'rev-parse', delivery.branch), delivery.commit);
  assert.equal(git(path, 'rev-parse', 'HEAD'), originalHead);
  assert.equal(await readFile(join(path, 'baseline'), 'utf8'), 'user working copy');
  assert.equal(orchestrator.snapshot().messages.filter(message => message.text === 'A is available for C').length, 1);
});

test('cycles fail before approval and configured tests fail before candidate ref advancement', async t => {
  const { path, orchestrator, driver } = await fixture(t, new Driver(true));
  const originalHead = git(path, 'rev-parse', 'HEAD');
  const project = await orchestrator.command({ type: 'project.add', path, verification: 'test ! -f unverified' }) as Project;
  driver.cycle = true;
  const goal = await orchestrator.command({ type: 'goal.create', projectId: project.id, prompt: 'Implement tasks' }) as Goal;
  const getGoal = () => orchestrator.snapshot().goals.find(item => item.id === goal.id)!;
  await eventually(() => getGoal().status === 'blocked' ? true : undefined);
  assert.match(getGoal().error ?? '', /cycle/);
  assert.equal(orchestrator.snapshot().tasks.length, 0);
  driver.cycle = false;
  await orchestrator.command({ type: 'goal.retry', goalId: goal.id });
  await eventually(() => getGoal().status === 'awaiting_approval' ? true : undefined);
  await orchestrator.command({ type: 'goal.approve', goalId: goal.id, version: 1 });
  await eventually(() => getGoal().status === 'blocked' ? true : undefined);
  const tasks = orchestrator.snapshot().tasks;
  assert.equal(tasks.filter(task => task.status === 'blocked').length, 2);
  assert.equal(tasks.find(task => task.key === 'c')?.attempt, 0);
  assert.equal(git(path, 'rev-parse', `necromancer/${goal.id}`), originalHead);
  assert.equal(orchestrator.snapshot().messages.filter(message => message.from === 'verification').length, 2);
});

test('initialization reconciles a known planning turn and marks an unconfirmed worker interrupted', async t => {
  const { path, db, runtime, driver } = await fixture(t);
  const store = new OrchestrationStore(db);
  const base = git(path, 'rev-parse', 'HEAD');
  const createdAt = new Date().toISOString();
  store.saveProject({ id: 'project', name: 'Fixture', path, verification: '', createdAt });
  store.saveGoal({
    id: 'planning', projectId: 'project', title: 'Planning', prompt: 'Recover this turn', status: 'planning',
    createdAt, updatedAt: createdAt, planningBase: base,
    call: { id: 'call-planning', phase: 'planning', threadId: 'known-thread', turnId: 'known-turn' },
  });
  driver.pending.set('known-turn', {
    threadId: 'known-thread', turnId: 'known-turn', status: 'completed',
    text: JSON.stringify({ summary: 'Recovered', acceptance: ['Verify change'], tasks: [
      { key: 'a', title: 'First task', description: 'Implement A', dependencies: [] },
    ] }),
  });
  store.saveGoal({ id: 'execution', projectId: 'project', branch: 'necromancer/execution', commit: base, approvedVersion: 1,
    title: 'Execution', prompt: 'Reconcile worker', status: 'running', createdAt, updatedAt: createdAt });
  store.saveTask({ id: 'in-flight', goalId: 'execution', key: 'a', role: 'worker', title: 'First task', description: 'Implement A',
    dependencies: [], status: 'running', runtime: 'running', attempt: 1,
    call: { id: 'call-worker', phase: 'worker', threadId: 'missing-thread', turnId: 'missing-turn' },
  });
  const restarted = new Orchestrator(db, driver, runtime);
  t.after(async () => { await restarted.shutdown(); });
  await restarted.initialize();
  assert.equal(restarted.snapshot().goals.find(goal => goal.id === 'planning')?.plan?.summary, 'Recovered');
  await eventually(() => restarted.snapshot().tasks.find(task => task.id === 'in-flight')?.status === 'interrupted' ? true : undefined);
  assert.equal(driver.requests.length, 0);
});

test('conflicting workers leave the last valid candidate available and hold dependents', async t => {
  const { path, orchestrator, driver } = await fixture(t);
  driver.conflict = true;
  const base = git(path, 'rev-parse', 'HEAD');
  const project = await orchestrator.command({ type: 'project.add', path, verification: 'test -f baseline' }) as Project;
  const goal = await orchestrator.command({ type: 'goal.create', projectId: project.id, prompt: 'Implement tasks' }) as Goal;
  const getGoal = () => orchestrator.snapshot().goals.find(item => item.id === goal.id)!;
  await eventually(() => getGoal().status === 'awaiting_approval' ? true : undefined);
  await orchestrator.command({ type: 'goal.approve', goalId: goal.id, version: 1 });
  await eventually(() => getGoal().status === 'blocked' ? true : undefined);
  const tasks = orchestrator.snapshot().tasks;
  assert.equal(tasks.filter(task => task.status === 'completed').length, 1);
  assert.match(tasks.find(task => task.status === 'blocked')?.error ?? '', /conflict/i);
  assert.equal(tasks.find(task => task.key === 'c')?.attempt, 0);
  assert.equal(git(path, 'rev-list', '--count', `${base}..necromancer/${goal.id}`), '1');
});

test('cancelling verification stops a running shell and its subprocess', { timeout: 2_000 }, async () => {
  const controller = new AbortController();
  const started = runVerification(tmpdir(), 'sleep 60', controller.signal);
  await delay(100);
  controller.abort();
  const result = await started;
  assert.equal(result.status, 'failed');
  assert.match(result.stderr, /interrupted/);
});

test('goal creation and external source adoption share one transaction', async t => {
  const { path, db, orchestrator, driver } = await fixture(t);
  const project = await orchestrator.command({ type: 'project.add', path }) as Project;
  db.exec('CREATE TABLE adoption_test (goal_id TEXT)');
  await assert.rejects(orchestrator.command({ type: 'goal.create', projectId: project.id, prompt: 'Prepare a plan' }, undefined,
    goalId => {
      db.prepare('INSERT INTO adoption_test (goal_id) VALUES (?)').run(goalId);
      throw new Error('Source adoption failed');
    }), /Source adoption failed/);
  assert.equal(orchestrator.snapshot().goals.length, 0);
  assert.equal(db.prepare('SELECT goal_id FROM adoption_test').all().length, 0);
  assert.equal(driver.requests.length, 0);
});
