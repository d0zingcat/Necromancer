import { StrictMode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { AppSnapshot, DeliveryDetails, Goal, HostCommand, HostEvent, Project } from '../shared/contracts';
import { InboxView, type CreateGoal } from './inbox';
import { BrandMark, ErrorContext, Icon, IconButton, Modal, type IconName } from './ui';
import { GoalView, HomeView, ProjectView, TaskInspector } from './workbench';
import './styles.css';

type View = { type: 'workbench' | 'inbox' } | { type: 'project'; projectId: string; goalId?: string };
type Theme = 'system' | 'light' | 'dark';

const emptySnapshot: AppSnapshot = {
  projects: [], goals: [], tasks: [], messages: [], approvals: [], bindings: [], sourceMessages: [], suggestions: [], cursor: 0,
};

function storedView(): View {
  try {
    const raw = localStorage.getItem('necromancer.view');
    if (raw) {
      const value: unknown = JSON.parse(raw);
      if (value && typeof value === 'object' && 'type' in value) {
        if (value.type === 'inbox') return { type: 'inbox' };
        if (value.type === 'project' && 'projectId' in value && typeof value.projectId === 'string') {
          return { type: 'project', projectId: value.projectId, goalId: 'goalId' in value && typeof value.goalId === 'string' ? value.goalId : undefined };
        }
      }
    }
  } catch {
    // A missing or stale preference falls back to the workbench.
  }
  return { type: 'workbench' };
}

function storedTheme(): Theme {
  const theme = localStorage.getItem('necromancer.theme');
  return theme === 'light' || theme === 'dark' ? theme : 'system';
}

function failureMessage(failure: unknown) {
  const message = failure instanceof Error ? failure.message : String(failure);
  return message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '');
}

function App() {
  const [snapshot, setSnapshot] = useState<AppSnapshot>(emptySnapshot);
  const [view, setView] = useState<View>(storedView);
  const [taskId, setTaskId] = useState<string | null>(null);
  const [theme, setTheme] = useState<Theme>(storedTheme);
  const [palette, setPalette] = useState(false);
  const [preferences, setPreferences] = useState(false);
  const [booting, setBooting] = useState(true);
  const [connected, setConnected] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const inFlight = useRef(false);
  const refreshNumber = useRef(0);
  const eventCursor = useRef(0);
  const mainScroll = useRef<HTMLElement>(null);

  const refresh = useCallback(async () => {
    const request = ++refreshNumber.current;
    try {
      if (!window.necromancer) throw new Error('工作台未连接到本地宿主。请通过 Necromancer 桌面应用打开。');
      const next = await window.necromancer.snapshot();
      if (request !== refreshNumber.current) return;
      setSnapshot((previous) => next.cursor >= previous.cursor ? next : previous);
      eventCursor.current = Math.max(eventCursor.current, next.cursor);
      setConnected(true);
    } catch (failure) {
      if (request !== refreshNumber.current) return;
      setError(failureMessage(failure));
      setConnected(false);
    } finally {
      if (request === refreshNumber.current) setBooting(false);
    }
  }, []);

  useEffect(() => {
    let timeout: ReturnType<typeof setTimeout> | undefined;
    let dirty = false;
    let replay = false;
    let mounted = true;
    function scheduleRefresh() {
      dirty = true;
      if (timeout || !mounted) return;
      timeout = setTimeout(async () => {
        dirty = false;
        if (replay) {
          replay = false;
          try {
            const events = await window.necromancer?.events(eventCursor.current);
            if (mounted && events) {
              for (const event of events) eventCursor.current = Math.max(eventCursor.current, event.seq);
            }
          } catch {
            // The snapshot remains authoritative when replay is temporarily unavailable.
          }
        }
        if (!mounted) return;
        await refresh();
        timeout = undefined;
        if (dirty) scheduleRefresh();
      }, 65);
    }
    function receive(event: HostEvent) {
      if (event.seq <= eventCursor.current) return;
      if (event.seq === eventCursor.current + 1) eventCursor.current = event.seq;
      else replay = true;
      scheduleRefresh();
    }
    function resume() {
      replay = true;
      scheduleRefresh();
    }
    const unsubscribe = window.necromancer?.onEvent(receive);
    window.addEventListener('focus', resume);
    void refresh();
    return () => {
      mounted = false;
      unsubscribe?.();
      window.removeEventListener('focus', resume);
      clearTimeout(timeout);
    };
  }, [refresh]);

  useLayoutEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem('necromancer.theme', theme);
  }, [theme]);

  useEffect(() => {
    if (connected) localStorage.setItem('necromancer.view', JSON.stringify(view));
    if (mainScroll.current) mainScroll.current.scrollTop = 0;
  }, [view, connected]);

  const project = view.type === 'project' ? snapshot.projects.find((item) => item.id === view.projectId) : undefined;
  const goal = view.type === 'project' && view.goalId ? snapshot.goals.find((item) => item.id === view.goalId && item.projectId === view.projectId) : undefined;
  const task = taskId ? snapshot.tasks.find((item) => item.id === taskId && item.goalId === goal?.id) : undefined;
  const locked = busy || !connected;
  const inboxCount = snapshot.suggestions.filter((item) => item.status === 'new').length + snapshot.sourceMessages.filter((item) => !item.goalId).length;

  const navigate = useCallback((target: View) => { setTaskId(null); setView(target); }, []);
  const openGoal = useCallback((item: Goal) => navigate({ type: 'project', projectId: item.projectId, goalId: item.id }), [navigate]);
  const openProject = useCallback((item: Project) => navigate({ type: 'project', projectId: item.id }), [navigate]);

  const run = useCallback(async <Result,>(command: HostCommand): Promise<{ value: Result } | null> => {
    if (inFlight.current || !window.necromancer) return null;
    inFlight.current = true;
    setBusy(true);
    setError('');
    try {
      const result = await window.necromancer.command(command);
      await refresh();
      return { value: result as Result };
    } catch (failure) {
      setError(failureMessage(failure));
      return null;
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }, [refresh]);

  const execute = useCallback(async (command: HostCommand) => (await run(command)) !== null, [run]);

  const addProject = useCallback(async () => {
    if (inFlight.current || !window.necromancer) return;
    setError('');
    try {
      const path = await window.necromancer.chooseRepository();
      if (!path) return;
      const result = await run<{ id: string }>({ type: 'project.add', path });
      if (result) navigate({ type: 'project', projectId: result.value.id });
    } catch (failure) {
      setError(failureMessage(failure));
    }
  }, [navigate, run]);

  const createGoal: CreateGoal = useCallback(async (projectId, prompt, sourceIds, suggestionId) => {
    const result = await run<{ id: string }>({ type: 'goal.create', projectId, prompt, sourceIds, suggestionId });
    if (!result) return false;
    navigate({ type: 'project', projectId, goalId: result.value.id });
    return true;
  }, [navigate, run]);

  const goalId = goal?.id;
  const readDelivery = useCallback(async () => {
    if (!goalId || !window.necromancer) throw new Error('当前工作不可用。');
    return await window.necromancer.command({ type: 'goal.delivery', goalId }) as DeliveryDetails;
  }, [goalId]);

  const newWork = useCallback(() => {
    const destination = project ?? snapshot.projects[0];
    if (!destination) { void addProject(); return; }
    openProject(destination);
    requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>('[aria-label="创建工作目标"]')?.focus());
  }, [project, snapshot.projects, addProject, openProject]);

  function openExternal(url: string) {
    setError('');
    void window.necromancer?.openExternal(url).catch((failure: unknown) => setError(failureMessage(failure)));
  }

  useEffect(() => {
    function keyboard(event: KeyboardEvent) {
      if (event.isComposing || event.repeat || document.querySelector('dialog[open]')) return;
      if (event.key === 'Escape' && taskId) {
        event.preventDefault();
        setTaskId(null);
        return;
      }
      if (!event.metaKey && !event.ctrlKey) return;
      const key = event.key.toLowerCase();
      if (key === 'k') {
        event.preventDefault();
        setError('');
        setPalette(true);
      }
      if (key === 'n' && !locked) {
        event.preventDefault();
        newWork();
      }
    }
    window.addEventListener('keydown', keyboard);
    return () => window.removeEventListener('keydown', keyboard);
  }, [taskId, newWork, locked]);

  const commands: PaletteCommand[] = useMemo(() => [
    { title: '工作台', icon: 'list', run: () => navigate({ type: 'workbench' }) },
    { title: '收件箱', icon: 'inbox', run: () => navigate({ type: 'inbox' }) },
    { title: '新建工作', icon: 'message', shortcut: '⌘N', disabled: locked, run: newWork },
    { title: '添加 Git 仓库', icon: 'plus', disabled: locked, run: () => { void addProject(); } },
    { title: '外观设置', icon: 'settings', run: () => setPreferences(true) },
    ...snapshot.projects.map((item): PaletteCommand => ({ title: item.name, keywords: item.path, icon: 'folder', run: () => openProject(item) })),
  ], [navigate, newWork, addProject, locked, snapshot.projects, openProject]);

  function openPalette() { setError(''); setPalette(true); }

  return (
    <ErrorContext.Provider value={error}>
      <div className="app-shell">
        <aside className="sidebar" aria-label="侧栏">
          <div className="sidebar-drag" aria-hidden="true" />
          <div className="brand"><BrandMark /><span className="brand-name">Necromancer</span></div>
          <div className="sidebar-main">
            <nav className="sidebar-section" aria-label="导航">
              <button type="button" className="nav-row" aria-current={view.type === 'workbench' ? 'page' : undefined} onClick={() => navigate({ type: 'workbench' })} title="工作台"><Icon name="list" /> <span>工作台</span></button>
              <button type="button" className="nav-row" aria-current={view.type === 'inbox' ? 'page' : undefined} onClick={() => navigate({ type: 'inbox' })} title="收件箱"><Icon name="inbox" /> <span>收件箱</span>{inboxCount > 0 && <span className="nav-meta">{inboxCount}</span>}</button>
            </nav>
            <section className="sidebar-section" aria-label="项目">
              <div className="sidebar-heading"><h2>项目</h2><IconButton icon="plus" label="添加 Git 仓库" disabled={locked} onClick={() => void addProject()} /></div>
              {snapshot.projects.map((item) => (
                <button type="button" className="nav-row" key={item.id} onClick={() => openProject(item)} aria-current={project?.id === item.id ? 'page' : undefined} title={item.name}>
                  <Icon name="folder" /><span>{item.name}</span>
                </button>
              ))}
            </section>
          </div>
          <div className="sidebar-foot">
            <button type="button" className="nav-row" onClick={openPalette} title="搜索与操作（⌘K）"><Icon name="search" /><span>搜索与操作</span><kbd className="shortcut">⌘K</kbd></button>
            <button type="button" className="nav-row" onClick={() => { setError(''); setPreferences(true); }} title="外观设置"><Icon name="settings" /><span>设置</span></button>
            <div className="status-footer"><span className="status-dot" data-online={connected} data-loading={booting} /><span>{booting ? '正在连接' : connected ? '本地宿主在线' : '本地宿主离线'}</span></div>
          </div>
        </aside>
        <div className="workspace">
          <header className="workspace-topbar">
            <nav className="breadcrumb" aria-label="路径">
              {project ? <><Icon name="folder" size={14} />{goal ? <button type="button" onClick={() => openProject(project)} title="返回项目">{project.name}</button> : <strong>{project.name}</strong>}</> : <><Icon name={view.type === 'inbox' ? 'inbox' : 'list'} size={14} /><strong>{view.type === 'inbox' ? '收件箱' : '工作台'}</strong></>}
              {goal && <><Icon name="chevron" size={12} /><strong>{goal.title}</strong></>}
            </nav>
            <div className="toolbar">
              {locked && !booting && !connected && <button className="button button-secondary" type="button" onClick={() => { setError(''); void refresh(); }}><Icon name="refresh" size={14} />重新连接</button>}
              {connected && snapshot.projects.length > 0 && <button className="button button-secondary" type="button" onClick={newWork} disabled={busy} title="新建工作（⌘N）"><Icon name="plus" size={14} />新建工作</button>}
              <IconButton icon="search" label="搜索与操作（⌘K）" onClick={openPalette} />
            </div>
          </header>
          <div className="workspace-body">
            <main ref={mainScroll} className="scroller">
              <div className="page">
                {error && <div className="workspace-message error" role="alert"><Icon name="warning" /><span>{error}</span><IconButton icon="close" label="关闭提示" onClick={() => setError('')} /></div>}
                {booting ? <p className="progress-note" role="status"><Icon name="refresh" />正在读取工作状态…</p> : view.type === 'inbox' ? (
                  <InboxView snapshot={snapshot} busy={locked} execute={execute} createGoal={createGoal} openExternal={openExternal} addProject={() => void addProject()} />
                ) : goal ? (
                  <GoalView key={goal.id} goal={goal} snapshot={snapshot} busy={locked} execute={execute} openTask={(item) => setTaskId(item.id)} selectedTaskId={taskId} readDelivery={readDelivery} openExternal={openExternal} />
                ) : project ? (
                  <ProjectView key={project.id} project={project} snapshot={snapshot} busy={locked} execute={execute} createGoal={(prompt) => createGoal(project.id, prompt)} openGoal={openGoal} />
                ) : (
                  <HomeView snapshot={snapshot} busy={locked} addProject={() => void addProject()} openGoal={openGoal} openProject={openProject} />
                )}
              </div>
            </main>
            {task && goal && <TaskInspector key={task.id} task={task} tasks={snapshot.tasks.filter((item) => item.goalId === task.goalId)} goalStatus={goal.status} messages={snapshot.messages} busy={locked} execute={execute} close={() => setTaskId(null)} openTask={(item) => setTaskId(item.id)} />}
          </div>
        </div>
      </div>
      {palette && <Palette commands={commands} close={() => setPalette(false)} />}
      {preferences && <Preferences theme={theme} setTheme={setTheme} close={() => setPreferences(false)} />}
    </ErrorContext.Provider>
  );
}

type PaletteCommand = { title: string; icon: IconName; keywords?: string; shortcut?: string; disabled?: boolean; run: () => void };

function Palette({ commands, close }: { commands: PaletteCommand[]; close: () => void }) {
  const [query, setQuery] = useState('');
  const [position, setPosition] = useState(0);
  const normalized = query.trim().toLocaleLowerCase();
  const visible = commands.filter((command) => !command.disabled && `${command.title} ${command.keywords ?? ''}`.toLocaleLowerCase().includes(normalized));
  const active = Math.max(0, Math.min(position, visible.length - 1));

  function select(command: PaletteCommand) { close(); command.run(); }

  return (
    <Modal title="搜索与操作" close={close} className="palette-modal">
      <div className="palette-search">
        <Icon name="search" />
        <input type="search" aria-label="搜索项目或操作" placeholder="搜索项目或操作…" autoFocus value={query} onChange={(event) => { setQuery(event.target.value); setPosition(0); }} onKeyDown={(event) => {
          if (event.nativeEvent.isComposing || visible.length === 0) return;
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            const next = event.key === 'ArrowDown' ? Math.min(active + 1, visible.length - 1) : Math.max(active - 1, 0);
            setPosition(next);
            document.getElementById(`palette-command-${next}`)?.scrollIntoView({ block: 'nearest' });
          }
          if (event.key === 'Enter') { event.preventDefault(); select(visible[active]); }
        }} />
      </div>
      <ul className="palette-list">
        {visible.map((command, index) => <li key={`${index}-${command.title}`}><button id={`palette-command-${index}`} className="palette-item" data-highlighted={index === active} type="button" onClick={() => select(command)}><Icon name={command.icon} /><span>{command.title}</span>{command.shortcut && <kbd className="shortcut">{command.shortcut}</kbd>}</button></li>)}
        {visible.length === 0 && <li className="palette-empty">没有匹配的项目或操作。</li>}
      </ul>
    </Modal>
  );
}

function Preferences({ theme, setTheme, close }: { theme: Theme; setTheme: (theme: Theme) => void; close: () => void }) {
  const choices: Array<{ id: Theme; title: string; icon: IconName }> = [
    { id: 'system', title: '跟随系统', icon: 'settings' },
    { id: 'light', title: '浅色', icon: 'sun' },
    { id: 'dark', title: '深色', icon: 'moon' },
  ];

  return (
    <Modal title="外观设置" close={close}>
      <div className="theme-options" role="group" aria-label="主题">
        {choices.map((choice) => <button type="button" className="theme-option" aria-pressed={theme === choice.id} key={choice.id} onClick={() => setTheme(choice.id)}><Icon name={choice.icon} /><span>{choice.title}</span>{theme === choice.id && <Icon name="check" />}</button>)}
      </div>
    </Modal>
  );
}

const container = document.getElementById('root');
if (container) createRoot(container).render(<StrictMode><App /></StrictMode>);
