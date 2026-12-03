import { useState, type FormEvent } from 'react';
import type { AppSnapshot, FeishuBinding, Project, SourceMessage, Suggestion } from '../shared/contracts';
import { Badge, PageHeader, type Execute } from './workbench';
import { EmptyState, Icon, Modal, formatDate } from './ui';

export type CreateGoal = (projectId: string, prompt: string, sourceIds?: string[], suggestionId?: string) => Promise<boolean>;

type Draft = { projectId: string; title: string; prompt: string; sourceIds: string[]; suggestionId?: string };

export function InboxView({ snapshot, busy, execute, createGoal, openExternal, addProject }: {
  snapshot: AppSnapshot;
  busy: boolean;
  execute: Execute;
  createGoal: CreateGoal;
  openExternal: (url: string) => void;
  addProject: () => void;
}) {
  const [section, setSection] = useState<'pending' | 'linked' | 'sources'>('pending');
  const [draft, setDraft] = useState<Draft | null>(null);
  const [attach, setAttach] = useState<SourceMessage | null>(null);
  const projects = new Map(snapshot.projects.map((project) => [project.id, project]));
  const sources = new Map(snapshot.sourceMessages.map((source) => [source.id, source]));
  const suggestions = snapshot.suggestions.filter((suggestion) => suggestion.status === 'new').sort((first, second) => second.createdAt.localeCompare(first.createdAt));
  const pending = snapshot.sourceMessages.filter((source) => !source.goalId).sort((first, second) => second.createdAt.localeCompare(first.createdAt));
  const linked = snapshot.sourceMessages.filter((source) => source.goalId).sort((first, second) => second.createdAt.localeCompare(first.createdAt));

  function draftFromSuggestion(suggestion: Suggestion) {
    setDraft({ projectId: suggestion.projectId, title: suggestion.title, prompt: suggestion.goalPrompt, sourceIds: suggestion.sourceIds, suggestionId: suggestion.id });
  }

  function draftFromSource(source: SourceMessage) {
    setDraft({
      projectId: source.projectId,
      title: '从飞书消息创建工作',
      prompt: '',
      sourceIds: [source.id],
    });
  }

  return (
    <>
      <PageHeader title="收件箱" description="审阅飞书来源，并把相关消息带进项目工作。" />
      <div className="tabs goal-tabs" role="group" aria-label="收件箱视图">
        <button type="button" aria-pressed={section === 'pending'} onClick={() => setSection('pending')}>待处理</button>
        <button type="button" aria-pressed={section === 'linked'} onClick={() => setSection('linked')}>已关联</button>
        <button type="button" aria-pressed={section === 'sources'} onClick={() => setSection('sources')}>来源设置</button>
      </div>
      {section === 'pending' && (
        <>
          {suggestions.length === 0 && pending.length === 0 && (
            <EmptyState title="暂无待处理消息" icon="inbox" action={<button className="button button-secondary" type="button" onClick={() => setSection('sources')}>管理飞书来源</button>}>
              {snapshot.bindings.length > 0 ? '同步到的消息与建议会出现在这里。' : '添加飞书群组后，可将同步到的消息关联到工作目标。'}
            </EmptyState>
          )}
          {suggestions.length > 0 && (
            <section className="inbox-section">
              <div className="list-section-heading"><h2>任务建议</h2></div>
              <div className="mail-list">
                {suggestions.map((suggestion) => (
                  <article className="panel mail-card" key={suggestion.id}>
                    <div className="panel-heading"><div><h3>{suggestion.title}</h3><p className="mail-subtitle">{[projects.get(suggestion.projectId)?.name, formatDate(suggestion.createdAt)].filter(Boolean).join(' · ')}</p></div><Badge label="建议" tone="active" /></div>
                    <p className="display-text">{suggestion.reason}</p>
                    {suggestion.sourceIds.length > 0 && <details className="source-evidence"><summary>{suggestion.sourceIds.length} 条飞书来源</summary>{suggestion.sourceIds.map((id) => {
                      const source = sources.get(id);
                      return source ? <div key={id} className="source-quote"><div className="mail-subtitle">{source.author} · {formatDate(source.createdAt)}</div><p className="display-text">{source.text}</p>{source.url && <SourceLink url={source.url} openExternal={openExternal} />}</div> : null;
                    })}</details>}
                    <div className="mail-actions">
                      <button className="button button-primary" type="button" disabled={busy || !projects.has(suggestion.projectId)} onClick={() => draftFromSuggestion(suggestion)}>采纳并新建工作</button>
                      <button className="button button-quiet" type="button" disabled={busy} onClick={() => void execute({ type: 'suggestion.dismiss', id: suggestion.id })}>忽略建议</button>
                    </div>
                  </article>
                ))}
              </div>
            </section>
          )}
          {pending.length > 0 && (
            <section className="inbox-section">
              <div className="list-section-heading"><h2>飞书消息</h2></div>
              <div className="mail-list">
                {pending.map((source) => (
                  <SourceCard key={source.id} source={source} project={projects.get(source.projectId)} openExternal={openExternal}>
                    <button className="button button-secondary" type="button" disabled={busy || !projects.has(source.projectId)} onClick={() => draftFromSource(source)}>新建工作</button>
                    <button className="button button-quiet" type="button" disabled={busy || !snapshot.goals.some((goal) => goal.projectId === source.projectId)} onClick={() => setAttach(source)}>关联已有工作</button>
                  </SourceCard>
                ))}
              </div>
            </section>
          )}
        </>
      )}
      {section === 'linked' && (linked.length > 0 ? (
        <div className="mail-list">
          {linked.map((source) => <SourceCard key={source.id} source={source} project={projects.get(source.projectId)} openExternal={openExternal} heading="h2"><Badge label={snapshot.goals.find((goal) => goal.id === source.goalId)?.title ?? '已关联'} tone="done" /></SourceCard>)}
        </div>
      ) : <EmptyState title="还没有已关联的消息" icon="link">消息关联到目标后会保存在这里。</EmptyState>)}
      {section === 'sources' && <Sources snapshot={snapshot} busy={busy} execute={execute} addProject={addProject} />}
      {draft && <CreateFromSource draft={draft} sources={sources} project={projects.get(draft.projectId)} busy={busy} createGoal={createGoal} close={() => setDraft(null)} />}
      {attach && <AttachSource source={attach} snapshot={snapshot} busy={busy} execute={execute} close={() => setAttach(null)} />}
    </>
  );
}

function SourceLink({ url, openExternal }: { url: string; openExternal: (url: string) => void }) {
  return <button className="button button-quiet source" type="button" onClick={() => openExternal(url)}><Icon name="link" size={14} />打开飞书原文</button>;
}

function SourceCard({ source, project, children, openExternal, heading: Heading = 'h3' }: {
  source: SourceMessage;
  project?: Project;
  children: React.ReactNode;
  openExternal: (url: string) => void;
  heading?: 'h2' | 'h3';
}) {
  return (
    <article className="panel mail-card">
      <div className="panel-heading">
        <div><Heading>{source.author || '飞书消息'}</Heading><p className="mail-subtitle">{[project?.name, formatDate(source.createdAt)].filter(Boolean).join(' · ')}</p></div>
        <span className="source-label"><Icon name="message" size={13} />飞书</span>
      </div>
      <p className="display-text">{source.text}</p>
      <div className="mail-actions">{children}{source.url && <SourceLink url={source.url} openExternal={openExternal} />}</div>
    </article>
  );
}

function CreateFromSource({ draft, project, sources, busy, createGoal, close }: {
  draft: Draft;
  project?: Project;
  sources: Map<string, SourceMessage>;
  busy: boolean;
  createGoal: CreateGoal;
  close: () => void;
}) {
  const [prompt, setPrompt] = useState(draft.prompt);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!prompt.trim() || !project || busy) return;
    if (await createGoal(project.id, prompt.trim(), draft.sourceIds, draft.suggestionId)) close();
  }

  return (
    <Modal title="从飞书创建工作" close={close}>
      <form onSubmit={submit} className="stack">
        {project && <p className="muted">项目　{project.name}</p>}
        {draft.suggestionId && <h3 className="row-title">{draft.title}</h3>}
        <div className="field"><label htmlFor="source-goal-prompt">需求</label><textarea id="source-goal-prompt" placeholder="说明你希望团队根据这条消息完成什么…" value={prompt} onChange={(event) => setPrompt(event.target.value)} autoFocus required /></div>
        {draft.sourceIds.map((id) => {
          const source = sources.get(id);
          return source ? <div className="source-quote" key={id}><div className="mail-subtitle">{source.author} · 飞书</div><p className="display-text">{source.text}</p></div> : null;
        })}
        <div className="modal-footer"><button className="button button-quiet" type="button" onClick={close}>取消</button><button className="button button-primary" type="submit" disabled={busy || !prompt.trim() || !project}>交给 Lead</button></div>
      </form>
    </Modal>
  );
}

function AttachSource({ source, snapshot, busy, execute, close }: { source: SourceMessage; snapshot: AppSnapshot; busy: boolean; execute: Execute; close: () => void }) {
  const [goalId, setGoalId] = useState('');
  const goals = snapshot.goals.filter((goal) => goal.projectId === source.projectId);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!goalId || busy) return;
    if (await execute({ type: 'source.attach', id: source.id, goalId })) close();
  }

  return (
    <Modal title="关联到已有工作" close={close}>
      <form className="stack" onSubmit={submit}>
        <div className="field">
          <label htmlFor="related-source-goal">工作目标</label>
          <select id="related-source-goal" value={goalId} onChange={(event) => setGoalId(event.target.value)} required>
            <option value="">选择这个项目中的工作</option>
            {goals.map((goal) => <option key={goal.id} value={goal.id}>{goal.title}</option>)}
          </select>
        </div>
        <div className="modal-footer"><button className="button button-quiet" type="button" onClick={close}>取消</button><button className="button button-primary" type="submit" disabled={busy || !goalId}>关联</button></div>
      </form>
    </Modal>
  );
}

function Sources({ snapshot, busy, execute, addProject }: { snapshot: AppSnapshot; busy: boolean; execute: Execute; addProject: () => void }) {
  const [editing, setEditing] = useState<FeishuBinding | 'new' | null>(null);
  const syncStates = { idle: '未同步', syncing: '同步中', ready: '已同步', error: '同步失败' } as const;

  if (snapshot.projects.length === 0) {
    return <EmptyState title="先添加一个项目" icon="folder" action={<button className="button button-primary" type="button" onClick={addProject} disabled={busy}>选择 Git 仓库</button>}>飞书来源按项目关联。</EmptyState>;
  }

  return (
    <>
      <div className="list-section-heading"><h2>飞书群组</h2><button className="button button-secondary" type="button" onClick={() => setEditing('new')} disabled={busy}><Icon name="plus" />添加来源</button></div>
      {snapshot.bindings.length === 0 ? <EmptyState title="尚未配置来源" icon="link">使用已登录的飞书 CLI 配置关联一个群组。</EmptyState> : (
        <div className="mail-list">
          {snapshot.bindings.map((binding) => (
            <section className="panel mail-card" key={binding.id}>
              <div className="panel-heading">
                <div>
                  <h3>{snapshot.projects.find((project) => project.id === binding.projectId)?.name ?? '飞书群组'}</h3>
                  <p className="mail-subtitle wrapped"><code>{binding.chatId}</code> · {binding.profile}</p>
                </div>
                <Badge label={binding.enabled ? syncStates[binding.status] : '已停用'} tone={binding.status === 'error' ? 'danger' : binding.status === 'syncing' ? 'active' : 'neutral'} />
              </div>
              {binding.lastSyncAt && <p className="row-subtitle">最近同步 {formatDate(binding.lastSyncAt)}</p>}
              {binding.error && <p role="status" className="connection-error">{binding.error}</p>}
              <div className="mail-actions">
                <button className="button button-primary" type="button" disabled={busy || !binding.enabled || binding.status === 'syncing'} onClick={() => void execute({ type: 'feishu.pull', id: binding.id })}><Icon name="refresh" />同步消息</button>
                <button className="button button-quiet" type="button" disabled={busy} onClick={() => setEditing(binding)}>编辑来源</button>
              </div>
            </section>
          ))}
        </div>
      )}
      {editing && <ConnectionSettings binding={editing === 'new' ? undefined : editing} projects={snapshot.projects} execute={execute} busy={busy} close={() => setEditing(null)} />}
    </>
  );
}

function ConnectionSettings({ binding, projects, busy, execute, close }: { binding?: FeishuBinding; projects: Project[]; busy: boolean; execute: Execute; close: () => void }) {
  const [profile, setProfile] = useState(binding?.profile ?? '');
  const [chatId, setChatId] = useState(binding?.chatId ?? '');
  const [projectId, setProjectId] = useState(binding?.projectId ?? projects[0]?.id ?? '');
  const [enabled, setEnabled] = useState(binding?.enabled ?? true);
  const [autoSuggest, setAutoSuggest] = useState(binding?.autoSuggest ?? false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !profile.trim() || !chatId.trim() || !projectId) return;
    if (await execute({ type: 'feishu.configure', id: binding?.id, projectId, profile: profile.trim(), chatId: chatId.trim(), enabled, autoSuggest })) close();
  }

  return (
    <Modal title={binding ? '编辑飞书来源' : '添加飞书来源'} close={close}>
      <form className="stack" onSubmit={submit}>
        <div className="field"><label htmlFor="binding-project">项目</label><select id="binding-project" value={projectId} onChange={(event) => setProjectId(event.target.value)} required>{projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}</select></div>
        <div className="field"><label htmlFor="binding-profile">飞书 CLI 配置名</label><input id="binding-profile" autoFocus value={profile} onChange={(event) => setProfile(event.target.value)} placeholder="已授权的 profile" required /></div>
        <div className="field"><label htmlFor="binding-chat">群组 ID</label><input id="binding-chat" value={chatId} onChange={(event) => setChatId(event.target.value)} placeholder="oc_…" required /></div>
        <label className="check-field"><input type="checkbox" checked={enabled} onChange={(event) => setEnabled(event.target.checked)} />启用来源</label>
        <label className="check-field"><input type="checkbox" checked={autoSuggest} onChange={(event) => setAutoSuggest(event.target.checked)} />根据新消息生成任务建议</label>
        <div className="modal-footer"><button className="button button-quiet" type="button" onClick={close}>取消</button><button className="button button-primary" type="submit" disabled={busy || !profile.trim() || !chatId.trim() || !projectId}>保存来源</button></div>
      </form>
    </Modal>
  );
}
