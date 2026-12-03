import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import type { AppSnapshot, DeliveryDetails, Goal, HostCommand, Message, PlanRevision, Project, Task } from '../shared/contracts';
import { EmptyState, Icon, IconButton, Modal, formatDate, type IconName } from './ui';

export type Execute = (command: HostCommand) => Promise<boolean>;

const goalStatus = {
  planning: ['正在规划', 'active'],
  awaiting_approval: ['待确认计划', 'warning'],
  running: ['执行中', 'active'],
  blocked: ['已阻塞', 'danger'],
  review: ['评审中', 'active'],
  delivered: ['已交付', 'done'],
  cancelled: ['已取消', 'neutral'],
} as const;

const taskStatus = {
  pending: ['等待执行', 'neutral'],
  running: ['执行中', 'active'],
  integrating: ['集成中', 'active'],
  blocked: ['已阻塞', 'danger'],
  interrupted: ['已中断', 'warning'],
  completed: ['已完成', 'done'],
  cancelled: ['已取消', 'neutral'],
} as const;

const roleNames = { lead: 'Lead', worker: '开发 Agent', reviewer: '评审 Agent' } as const;
const runtimeLabels = { idle: '空闲', running: '运行中', waiting: '等待输入', interrupted: '已中断' } as const;

export function Badge({ label, tone = 'neutral' }: { label: string; tone?: string }) {
  return <span className="badge" data-tone={tone}><i className="badge-dot" aria-hidden="true" />{label}</span>;
}

export function GoalBadge({ status }: { status: Goal['status'] }) {
  const [label, tone] = goalStatus[status];
  return <Badge label={label} tone={tone} />;
}

function TaskBadge({ status }: { status: Task['status'] }) {
  const [label, tone] = taskStatus[status];
  return <Badge label={label} tone={tone} />;
}

export function PageHeader({ title, description, children }: { title: string; description?: string; children?: ReactNode }) {
  return (
    <header className="page-header">
      <div>
        <h1>{title}</h1>
        {description && <p>{description}</p>}
      </div>
      {children && <div className="page-actions">{children}</div>}
    </header>
  );
}

export function Composer({ label, placeholder, target, disabled, onSend, autoFocus = false }: {
  label: string;
  placeholder: string;
  target: string;
  disabled: boolean;
  onSend: (text: string) => Promise<boolean>;
  autoFocus?: boolean;
}) {
  const [value, setValue] = useState('');
  const [sending, setSending] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const request = value.trim();
    if (!request || disabled || sending) return;
    setSending(true);
    try {
      if (await onSend(request)) setValue((current) => current.trim() === request ? '' : current);
    } finally {
      setSending(false);
    }
  }

  return (
    <form className="composer" onSubmit={submit}>
      <textarea
        rows={2}
        aria-label={label}
        placeholder={placeholder}
        autoFocus={autoFocus}
        value={value}
        onChange={(event) => setValue(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== 'Enter' || event.nativeEvent.isComposing || (!event.metaKey && !event.ctrlKey)) return;
          event.preventDefault();
          event.currentTarget.form?.requestSubmit();
        }}
      />
      <div className="composer-controls">
        <span className="composer-target"><Icon name="message" size={13} /><span>{target}</span></span>
        <button className="button button-primary submit" type="submit" disabled={!value.trim() || disabled || sending} aria-label={label} title={`${label}（⌘↵）`}>
          <Icon name="arrowUp" />
        </button>
      </div>
    </form>
  );
}

function WorkflowPreview() {
  return (
    <div className="workflow" role="img" aria-label="工作流程：Lead 规划，开发 Agent 实现，评审 Agent 检查，最后由你验收">
      <div className="workflow-flow" aria-hidden="true">
        <div className="flow-node primary"><Icon name="spark" size={15} />Lead 规划</div>
        <span className="flow-down" />
        <div className="flow-node"><Icon name="code" size={14} />Agent 实现</div>
        <span className="flow-down" />
        <div className="flow-node"><Icon name="shield" size={14} />评审与验证</div>
      </div>
    </div>
  );
}

export function HomeView({ snapshot, busy, addProject, openGoal, openProject }: {
  snapshot: AppSnapshot;
  busy: boolean;
  addProject: () => void;
  openGoal: (goal: Goal) => void;
  openProject: (project: Project) => void;
}) {
  const currentGoals = sortGoals(snapshot.goals).filter((goal) => goal.status !== 'cancelled' && goal.status !== 'delivered').slice(0, 6);

  return (
    <>
      <PageHeader title="工作台" description={snapshot.projects.length > 0 ? '查看项目与正在推进的工作。' : '在本机编排团队，让 Codex 从需求推进到可评审的代码。'}>
        {snapshot.projects.length > 0 && <button className="button button-secondary" type="button" onClick={addProject} disabled={busy}><Icon name="plus" />添加仓库</button>}
      </PageHeader>
      {snapshot.projects.length === 0 ? (
        <section className="welcome">
          <div className="welcome-copy">
            <span className="welcome-icon"><Icon name="branch" size={24} /></span>
            <h2>添加第一个代码仓库</h2>
            <p>选一个已有提交的本地 Git 仓库，把需求交给 Lead。确认计划后，团队会按依赖执行，在独立工作区准备变更与测试结果。</p>
            <button className="button button-primary" type="button" onClick={addProject} disabled={busy}><Icon name="folder" />选择 Git 仓库<Icon name="arrowRight" size={14} /></button>
          </div>
          <WorkflowPreview />
        </section>
      ) : (
        <>
          {currentGoals.length > 0 && (
            <section>
              <div className="list-section-heading"><h2>正在推进</h2></div>
              <GoalList goals={currentGoals} projectNames={new Map(snapshot.projects.map((project) => [project.id, project.name]))} open={openGoal} />
            </section>
          )}
          <section>
            <div className="list-section-heading"><h2>项目</h2></div>
            <ul className="row-list">
              {snapshot.projects.map((project) => (
                <li key={project.id}>
                  <button className="row-button" type="button" onClick={() => openProject(project)}>
                    <Icon name="folder" />
                    <span className="row-primary"><span className="row-title">{project.name}</span><span className="row-subtitle">{project.path}</span></span>
                    <span className="chevron-icon"><Icon name="chevron" size={14} /></span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        </>
      )}
    </>
  );
}

function sortGoals(goals: Goal[]) {
  return [...goals].sort((first, second) => second.updatedAt.localeCompare(first.updatedAt));
}

function GoalList({ goals, projectNames, open }: { goals: Goal[]; projectNames?: Map<string, string>; open: (goal: Goal) => void }) {
  return (
    <ul className="row-list">
      {goals.map((goal) => (
        <li key={goal.id}>
          <button className="row-button" type="button" onClick={() => open(goal)}>
            <span className="row-icon"><Icon name={goal.status === 'delivered' ? 'check' : 'message'} /></span>
            <span className="row-primary">
              <span className="row-title">{goal.title}</span>
              <span className="row-subtitle">{[projectNames?.get(goal.projectId), formatDate(goal.updatedAt)].filter(Boolean).join(' · ')}</span>
            </span>
            <GoalBadge status={goal.status} />
            <span className="chevron-icon"><Icon name="chevron" size={14} /></span>
          </button>
        </li>
      ))}
    </ul>
  );
}

export function ProjectView({ project, snapshot, busy, execute, createGoal, openGoal }: {
  project: Project;
  snapshot: AppSnapshot;
  busy: boolean;
  execute: Execute;
  createGoal: (prompt: string) => Promise<boolean>;
  openGoal: (goal: Goal) => void;
}) {
  const [settings, setSettings] = useState(false);
  const goals = sortGoals(snapshot.goals.filter((goal) => goal.projectId === project.id));

  return (
    <>
      <PageHeader title={project.name} description={project.path}>
        <button className="button button-secondary" type="button" onClick={() => setSettings(true)}><Icon name="settings" />项目设置</button>
      </PageHeader>
      <section aria-labelledby="assign-heading">
        <div className="list-section-heading"><h2 id="assign-heading">把需求交给 Lead</h2></div>
        <Composer label="创建工作目标" placeholder="描述要实现的变更、约束和验收标准…" target={`Lead · ${project.name}`} disabled={busy} onSend={createGoal} />
      </section>
      <section aria-labelledby="goal-list-heading">
        <div className="list-section-heading"><h2 id="goal-list-heading">项目工作</h2></div>
        {goals.length > 0 ? <GoalList goals={goals} open={openGoal} /> : <EmptyState title="还没有工作记录" icon="list">提交需求后，可以在这里追踪计划、任务及交付。</EmptyState>}
      </section>
      {settings && <ProjectSettings project={project} busy={busy} execute={execute} close={() => setSettings(false)} />}
    </>
  );
}

function ProjectSettings({ project, busy, execute, close }: { project: Project; busy: boolean; execute: Execute; close: () => void }) {
  const [name, setName] = useState(project.name);
  const [verification, setVerification] = useState(project.verification);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!name.trim() || busy) return;
    if (await execute({ type: 'project.update', id: project.id, name: name.trim(), verification: verification.trim() })) close();
  }

  return (
    <Modal title="项目设置" close={close}>
      <form className="stack" onSubmit={save}>
        <div className="field"><label htmlFor="project-name">项目名称</label><input id="project-name" value={name} onChange={(event) => setName(event.target.value)} required /></div>
        <div className="field"><label htmlFor="verify-command">验证命令</label><input id="verify-command" placeholder="例如 npm test" value={verification} onChange={(event) => setVerification(event.target.value)} /></div>
        <p className="muted">命令在交付工作区运行。验证结果会和代码变更一起保留。</p>
        <div className="modal-footer"><button type="button" className="button button-quiet" onClick={close}>取消</button><button type="submit" className="button button-primary" disabled={busy || !name.trim()}>保存</button></div>
      </form>
    </Modal>
  );
}

function Plan({ plan, awaiting, busy, execute, goalId }: { plan: PlanRevision; awaiting: boolean; busy: boolean; execute: Execute; goalId: string }) {
  const [revising, setRevising] = useState(false);
  const tasksByKey = new Map(plan.tasks.map((task) => [task.key, task.title]));

  return (
    <section className="panel plan-section" aria-labelledby="plan-heading">
      <div className="panel-heading"><h2 id="plan-heading">执行计划</h2><span className="muted">第 {plan.version} 版</span></div>
      <p className="display-text">{plan.summary}</p>
      <ol className="plan-steps">
        {plan.tasks.map((task) => (
          <li key={task.key}>
            <Icon name="branch" size={14} />
            <div>
              <div className="row-title">{task.title}</div>
              {task.description && <div className="row-subtitle">{task.description}</div>}
              {task.dependencies.length > 0 && <div className="row-subtitle">依赖 {task.dependencies.map((dependency) => tasksByKey.get(dependency) ?? dependency).join('、')}</div>}
            </div>
          </li>
        ))}
      </ol>
      {plan.acceptance.length > 0 && (
        <div>
          <h3 className="row-title">验收标准</h3>
          <ul className="acceptance-list">{plan.acceptance.map((condition, index) => <li key={`${index}-${condition}`}>{condition}</li>)}</ul>
        </div>
      )}
      {plan.verification && <p className="row-subtitle">验证命令 <code>{plan.verification}</code></p>}
      {awaiting && (revising ? (
        <div className="stack">
          <Composer label="提交修改意见" placeholder="指出需要调整的任务、依赖或验收标准…" target="Lead · 修订计划" disabled={busy} autoFocus onSend={async (feedback) => {
            const revised = await execute({ type: 'goal.revise', goalId, feedback });
            if (revised) setRevising(false);
            return revised;
          }} />
          <div className="plan-actions"><button className="button button-quiet" type="button" onClick={() => setRevising(false)}>返回计划</button></div>
        </div>
      ) : (
        <div className="plan-actions">
          <button className="button button-secondary" type="button" disabled={busy} onClick={() => setRevising(true)}>修改计划</button>
          <button className="button button-primary" type="button" disabled={busy} onClick={() => void execute({ type: 'goal.approve', goalId, version: plan.version })}><Icon name="check" />确认并执行</button>
        </div>
      ))}
    </section>
  );
}

const planningActivityTime = new Intl.DateTimeFormat('zh-CN', {
  hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
});

function PlanningProgress({ planning, updatedAt }: Pick<Goal, 'planning' | 'updatedAt'>) {
  const [currentTime, setCurrentTime] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setCurrentTime(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, []);

  const elapsed = Math.max(0, Math.floor((currentTime - Date.parse(planning?.startedAt ?? updatedAt)) / 1_000));
  const minutes = Math.floor(elapsed / 60);
  const duration = minutes ? `${minutes} 分 ${elapsed % 60} 秒` : `${elapsed} 秒`;
  const activity = planning?.latestActivity;

  return (
    <div className="progress-note planning-progress">
      <Icon name="spark" />
      <div>
        <div className="planning-progress-heading">
          <span role="status">{planning?.leadStarted ? 'Lead 正在拟定计划' : '正在准备规划环境'}</span>
          {Number.isFinite(elapsed) && <span className="row-subtitle planning-progress-elapsed" role="timer">已用时 {duration}</span>}
        </div>
        {activity && <p className="row-subtitle planning-progress-activity">最近活动 · {activity.text} · <time dateTime={activity.at}>{planningActivityTime.format(new Date(activity.at))}</time></p>}
      </div>
    </div>
  );
}

export function GoalView({ goal, snapshot, busy, execute, openTask, selectedTaskId, readDelivery, openExternal }: {
  goal: Goal;
  snapshot: AppSnapshot;
  busy: boolean;
  execute: Execute;
  openTask: (task: Task) => void;
  selectedTaskId: string | null;
  readDelivery: () => Promise<DeliveryDetails>;
  openExternal: (url: string) => void;
}) {
  const [section, setSection] = useState<'overview' | 'delivery'>('overview');
  const [showPlan, setShowPlan] = useState(false);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const tasks = snapshot.tasks.filter((task) => task.goalId === goal.id);
  const messages = snapshot.messages.filter((message) => message.goalId === goal.id && !(message.kind === 'user' && !message.taskId && message.createdAt === goal.createdAt && message.text === goal.prompt));
  const approvals = snapshot.approvals.filter((approval) => approval.goalId === goal.id);
  const sourceMessages = snapshot.sourceMessages.filter((message) => message.goalId === goal.id);
  const hasEvidence = goal.status === 'review' || goal.status === 'delivered';
  const active = goal.status !== 'delivered' && goal.status !== 'cancelled';
  const isPlanning = goal.status === 'planning';
  const awaiting = goal.status === 'awaiting_approval';
  const blockedWorker = tasks.find((task) => task.role === 'worker' && (task.status === 'blocked' || task.status === 'interrupted'));
  const retry = <button type="button" className="button button-secondary" disabled={busy} onClick={() => {
    if (blockedWorker) openTask(blockedWorker);
    else void execute({ type: 'goal.retry', goalId: goal.id });
  }}>{blockedWorker ? '查看阻塞任务' : '重试'}</button>;

  return (
    <>
      <PageHeader title={goal.title}>
        <GoalBadge status={goal.status} />
        {hasEvidence && section === 'overview' && <button className="button button-primary" type="button" onClick={() => setSection('delivery')}><Icon name="code" />查看交付</button>}
        {active && <button className="button button-quiet" type="button" onClick={() => setConfirmCancel(true)} disabled={busy}>取消工作</button>}
      </PageHeader>
      {hasEvidence && (
        <div className="tabs goal-tabs" role="group" aria-label="工作视图">
          <button type="button" aria-pressed={section === 'overview'} onClick={() => setSection('overview')}>概览</button>
          <button type="button" aria-pressed={section === 'delivery'} onClick={() => setSection('delivery')}>变更与测试</button>
        </div>
      )}
      {hasEvidence && section === 'delivery' ? (
        <DeliveryView readDelivery={readDelivery} pending={goal.status === 'review'} revision={goal.commit} />
      ) : (
        <>
          {(goal.error || goal.status === 'blocked') && <div className={`workspace-message ${goal.error ? 'error' : ''}`} role="status"><Icon name="warning" /><span>{goal.error || '工作已暂停。查看任务详情定位阻塞，再重试。'}</span>{goal.status === 'blocked' && retry}</div>}
          <section className="panel goal-prompt" aria-labelledby="request-heading">
            <div className="panel-heading"><h2 id="request-heading">工作需求</h2><span className="row-subtitle">{formatDate(goal.createdAt)}</span></div>
            <p className="display-text">{goal.prompt}</p>
            {sourceMessages.length > 0 && <details className="source-evidence"><summary>{sourceMessages.length} 条飞书来源</summary>{sourceMessages.map((source) => (
              <div className="source-quote" key={source.id}>
                <div className="mail-subtitle">{source.author} · {formatDate(source.createdAt)}</div>
                <p className="display-text">{source.text}</p>
                {source.url && <button className="button button-quiet source" type="button" onClick={() => openExternal(source.url!)}><Icon name="link" size={13} />打开飞书原文</button>}
              </div>
            ))}</details>}
          </section>
          {isPlanning && <PlanningProgress planning={goal.planning} updatedAt={goal.updatedAt} />}
          {goal.plan && (
            awaiting || showPlan ? <Plan key={goal.plan.version} plan={goal.plan} awaiting={awaiting} busy={busy} execute={execute} goalId={goal.id} /> :
              <button className="button button-secondary" type="button" onClick={() => setShowPlan(true)}><Icon name="file" />查看第 {goal.plan.version} 版计划</button>
          )}
          {approvals.map((approval) => (
            <section className="panel approval-card" key={approval.id} aria-label="运行审批">
              <div className="panel-heading"><h2>需要你的决定</h2><Badge label="运行审批" tone="warning" /></div>
              <p className="display-text">{approval.summary}</p>
              <div className="plan-actions">
                <button className="button button-secondary" type="button" disabled={busy} onClick={() => void execute({ type: 'approval.resolve', id: approval.id, allow: false })}>拒绝</button>
                <button className="button button-primary" type="button" disabled={busy} onClick={() => void execute({ type: 'approval.resolve', id: approval.id, allow: true })}>允许本次操作</button>
              </div>
            </section>
          ))}
          {tasks.length > 0 && (
            <section aria-labelledby="task-list-heading">
              <div className="list-section-heading"><h2 id="task-list-heading">团队任务</h2></div>
              <ul className="row-list">
                {tasks.map((task) => {
                  const dependencies = findDependencies(task, tasks).filter(({ dependency }) => dependency?.status !== 'completed');
                  const blockedOn = dependencies.length > 0 && task.status === 'pending';
                  return (
                    <li key={task.id}>
                      <button className="row-button" type="button" onClick={() => openTask(task)} aria-pressed={selectedTaskId === task.id}>
                        <span className="row-icon"><Icon name={task.role === 'reviewer' ? 'shield' : 'code'} /></span>
                        <span className="row-primary">
                          <span className="row-title">{task.title}</span>
                          <span className="row-subtitle">{task.assignee ?? roleNames[task.role]}{blockedOn ? ` · 等待 ${dependencies.map(({ name }) => name).join('、')}` : task.runtime !== 'idle' ? ` · ${runtimeLabels[task.runtime]}` : ''}</span>
                        </span>
                        <TaskBadge status={task.status} />
                        <span className="chevron-icon"><Icon name="chevron" size={14} /></span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </section>
          )}
          {messages.length > 0 && (
            <section aria-labelledby="activity-heading">
              <div className="list-section-heading"><h2 id="activity-heading">项目活动</h2></div>
              <div className="panel"><Timeline messages={messages} /></div>
            </section>
          )}
        </>
      )}
      {confirmCancel && (
        <Modal title="取消这项工作？" close={() => setConfirmCancel(false)}>
          <p className="muted">团队将停止处理这个目标。</p>
          <div className="modal-footer">
            <button type="button" className="button button-secondary" onClick={() => setConfirmCancel(false)}>继续工作</button>
            <button type="button" className="button button-danger" disabled={busy} onClick={async () => { if (await execute({ type: 'goal.cancel', goalId: goal.id })) setConfirmCancel(false); }}>确认取消</button>
          </div>
        </Modal>
      )}
    </>
  );
}

function findDependencies(task: Task, tasks: Task[]) {
  return task.dependencies.map((id) => {
    const dependency = tasks.find((candidate) => candidate.id === id || candidate.key === id);
    return { id, dependency, name: dependency?.title ?? id };
  });
}

export function TaskInspector({ task, tasks, goalStatus, messages, busy, execute, close, openTask }: {
  task: Task;
  tasks: Task[];
  goalStatus: Goal['status'];
  messages: Message[];
  busy: boolean;
  execute: Execute;
  close: () => void;
  openTask: (task: Task) => void;
}) {
  const assignee = task.assignee ?? roleNames[task.role];
  const [section, setSection] = useState<'activity' | 'dependencies'>('activity');
  const dependencies = findDependencies(task, tasks);
  const chat = messages.filter((message) => message.taskId === task.id);
  const canAmend = goalStatus === 'blocked' && task.role === 'worker' && task.status === 'completed' && tasks.some((item) => item.role === 'reviewer' && item.status === 'blocked');
  const canRetry = (goalStatus === 'running' || goalStatus === 'blocked') && (task.status === 'blocked' || task.status === 'interrupted' || canAmend);
  const canMessage = goalStatus !== 'delivered' && goalStatus !== 'cancelled' && task.status !== 'cancelled' && (task.status !== 'completed' || canAmend);

  return (
    <>
      <button className="inspect-backdrop" type="button" aria-label="关闭任务详情" tabIndex={-1} onClick={close} />
      <aside className="inspector" aria-label="任务详情">
        <header className="inspector-header">
          <div className="inspector-title"><h2>{task.title}</h2><IconButton icon="close" label="关闭任务详情" onClick={close} /></div>
          <div className="inspector-status"><TaskBadge status={task.status} /><span className="row-subtitle">{assignee} · {runtimeLabels[task.runtime]}</span></div>
          <div className="tabs" role="group" aria-label="任务视图">
            <button type="button" aria-pressed={section === 'activity'} onClick={() => setSection('activity')}>活动</button>
            <button type="button" aria-pressed={section === 'dependencies'} onClick={() => setSection('dependencies')}>依赖{dependencies.length > 0 && ` ${dependencies.length}`}</button>
          </div>
        </header>
        <div className="inspector-scroll">
          {section === 'activity' ? (
            <>
              {task.description && <div className="inspector-section"><h3>任务说明</h3><p className="display-text">{task.description}</p></div>}
              {task.error && <div className="inspector-section"><div className="workspace-message error" role="status"><Icon name="warning" /><span>{task.error}</span></div></div>}
              {canRetry && <div className="inspector-section"><button type="button" className="button button-secondary" disabled={busy} onClick={() => void execute({ type: 'task.retry', taskId: task.id })}><Icon name="refresh" />{canAmend ? '重新处理任务' : '重试任务'}</button></div>}
              {task.summary && <div className="inspector-section"><h3>执行摘要</h3><p className="display-text">{task.summary}</p></div>}
              {(task.commit || task.worktree) && (
                <div className="inspector-section">
                  <h3>工作区</h3>
                  <dl className="definition-list">
                    {task.worktree && <div><dt>路径</dt><dd>{task.worktree}</dd></div>}
                    {task.commit && <div><dt>提交</dt><dd><code title={task.commit}>{task.commit.slice(0, 12)}</code></dd></div>}
                  </dl>
                </div>
              )}
              {chat.length > 0 && <div className="inspector-section"><h3>任务活动</h3><Timeline messages={chat} /></div>}
            </>
          ) : (
            <>
              {dependencies.length === 0 && <p className="muted">这项任务没有上游依赖。</p>}
              {dependencies.length > 0 && (
                <ul className="row-list">
                  {dependencies.map(({ id, dependency, name }) => (
                    <li key={id}>
                      <button className="row-button" disabled={!dependency} type="button" onClick={() => { if (dependency) openTask(dependency); }}>
                        <Icon name="link" size={14} />
                        <span className="row-primary"><span className="row-title">{name}</span></span>
                        {dependency && <TaskBadge status={dependency.status} />}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </>
          )}
        </div>
        {canMessage && <div className="inspector-footer"><Composer label="发送给负责人" placeholder="向负责人补充信息…" target={assignee} disabled={busy} onSend={(text) => execute({ type: 'task.message', taskId: task.id, text })} /></div>}
      </aside>
    </>
  );
}

function Timeline({ messages }: { messages: Message[] }) {
  return (
    <ol className="timeline">
      {[...messages].sort((first, second) => first.createdAt.localeCompare(second.createdAt)).map((message) => {
        const icon: IconName = message.kind === 'system' ? 'terminal' : message.kind === 'agent' ? 'spark' : 'message';
        const sender = message.from === 'user' ? '你' : message.from === 'system' ? '系统' : message.from;
        return (
          <li key={message.id}>
            <span className="timeline-icon"><Icon name={icon} /></span>
            <div className="timeline-meta"><strong>{sender}</strong>{message.to && <span>发给 {message.to}</span>}<time dateTime={message.createdAt}>{formatDate(message.createdAt)}</time></div>
            {message.kind === 'system' && message.text.length > 250 ? (
              <details><summary>{message.text.split('\n')[0].slice(0, 76)}</summary><p className="timeline-text">{message.text}</p></details>
            ) : <p className="timeline-text">{message.text}</p>}
          </li>
        );
      })}
    </ol>
  );
}

function DeliveryView({ readDelivery, pending, revision }: { readDelivery: () => Promise<DeliveryDetails>; pending: boolean; revision?: string }) {
  const [delivery, setDelivery] = useState<DeliveryDetails | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [refresh, setRefresh] = useState(0);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    void readDelivery().then((result) => {
      if (active) setDelivery(result);
    }).catch((failure: unknown) => {
      if (active) setError(failure instanceof Error ? failure.message : String(failure));
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; };
  }, [readDelivery, pending, revision, refresh]);

  if (!delivery && loading) return <p className="progress-note" role="status">正在读取交付记录…</p>;
  if (!delivery && pending) return <EmptyState title="团队正在评审" icon="shield">完成后会在这里显示固定版本的变更、评审结论与测试结果。</EmptyState>;
  if (!delivery) return <EmptyState title="交付记录暂时无法读取" icon="warning" action={<button className="button button-secondary" type="button" onClick={() => setRefresh((value) => value + 1)}>重新读取</button>}>{error}</EmptyState>;

  const verification = delivery.verification;
  const verificationStatus = verification.status === 'passed' ? '通过' : verification.status === 'failed' ? '失败' : '未配置';
  const verificationTone = verification.status === 'passed' ? 'done' : verification.status === 'failed' ? 'danger' : 'warning';

  return (
    <div className="stack">
      <section className="panel">
        <div className="panel-heading delivery-header"><h2>交付版本</h2><Badge label={`${delivery.files.length} 个变更文件`} tone="active" /></div>
        <dl className="definition-list">
          <div><dt>分支</dt><dd><code>{delivery.branch}</code></dd></div>
          <div><dt>提交</dt><dd><code title={delivery.commit}>{delivery.commit.slice(0, 12)}</code></dd></div>
          <div><dt>基线</dt><dd><code title={delivery.baseCommit}>{delivery.baseCommit.slice(0, 12)}</code></dd></div>
        </dl>
        {delivery.diff && (
          <details className="evidence" open>
            <summary>代码变更</summary>
            <pre>{delivery.diff.split('\n').map((line, index) => <span className={`diff-line ${diffKind(line)}`} key={index}>{line || ' '}</span>)}</pre>
          </details>
        )}
        {delivery.files.length > 0 && <details className="evidence"><summary>文件路径</summary><pre>{delivery.files.join('\n')}</pre></details>}
      </section>
      <section className="panel">
        <div className="panel-heading delivery-header"><h2>评审</h2><Icon name="shield" /></div>
        <p className="display-text">{delivery.review || '暂无评审摘要。'}</p>
      </section>
      <section className="panel">
        <div className="panel-heading delivery-header"><h2>验证结果</h2><Badge label={verificationStatus} tone={verificationTone} /></div>
        {verification.command && <dl className="definition-list"><div><dt>命令</dt><dd><code>{verification.command}</code></dd></div>{verification.exitCode !== undefined && <div><dt>退出状态</dt><dd><code>{verification.exitCode}</code></dd></div>}</dl>}
        {verification.stdout && <details className="evidence" open><summary>标准输出</summary><pre>{verification.stdout}</pre></details>}
        {verification.stderr && <details className="evidence" open><summary>错误输出</summary><pre>{verification.stderr}</pre></details>}
      </section>
    </div>
  );
}

function diffKind(line: string) {
  if (line.startsWith('+') && !line.startsWith('+++')) return 'diff-add';
  if (line.startsWith('-') && !line.startsWith('---')) return 'diff-remove';
  return 'diff-context';
}
