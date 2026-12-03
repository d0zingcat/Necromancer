import { createContext, useContext, useEffect, useRef, type ReactNode } from 'react';

const paths = {
  archive: 'M3 8h18V4H3z M5 8v12h14V8 M10 12h4',
  arrowDown: 'M12 4v16m-6-6 6 6 6-6',
  arrowLeft: 'M20 12H4m6 6-6-6 6-6',
  arrowRight: 'M4 12h16m-6-6 6 6-6 6',
  arrowUp: 'M12 20V4m-6 6 6-6 6 6',
  branch: 'M6 5a2 2 0 1 0 .01 0zM6 17a2 2 0 1 0 .01 0zM18 5a2 2 0 1 0 .01 0zM6 9v8m12-8a5 5 0 0 1-5 5H6',
  check: 'm5 12 4 4L19 6',
  chevron: 'm9 6 6 6-6 6',
  chevronDown: 'm6 9 6 6 6-6',
  circle: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z',
  close: 'm6 6 12 12M18 6 6 18',
  code: 'm8 6-6 6 6 6m8-12 6 6-6 6m-2-15-4 18',
  file: 'M6 3h8l4 4v14H6z M14 3v5h4 M9 13h6m-6 4h6',
  folder: 'M3 7h6l2 2h10v10H3z M3 7V5h6l2 2h8v2',
  inbox: 'M4 4h16l2 11v5H2v-5L4 4zm-2 11h6l2 2h4l2-2h6',
  link: 'M9 15l6-6m-4-3 2-2a4 4 0 0 1 6 6l-2 2m-4 6-2 2a4 4 0 0 1-6-6l2-2',
  list: 'M9 6h12M9 12h12M9 18h12 M3 6h1m-1 6h1m-1 6h1',
  message: 'M4 4h16v12H9l-5 4z M8 9h8m-8 3h6',
  more: 'M5 12h.01m7 0h.01m7 0h.01',
  moon: 'M21 14A9 9 0 0 1 10 3a9 9 0 1 0 11 11z',
  plus: 'M12 5v14M5 12h14',
  refresh: 'M20 11a8 8 0 1 0-2 6m2-12v6h-6',
  search: 'M10 17a7 7 0 1 0 0-14 7 7 0 0 0 0 14zm5-2 6 6',
  settings: 'M12 15.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7z M10 3h4l.6 2.5 2 .9 2.2-1.3 2.1 3.6-1.8 1.7.1 2.2 1.7 1.8-2.1 3.5-2.4-.9-1.8 1-.6 2h-4l-.6-2-1.8-1-2.4.9-2.1-3.5 1.7-1.8.1-2.2-1.8-1.7 2.1-3.6 2.2 1.3 2-.9z',
  shield: 'M12 22s7-3 7-10V5l-7-3-7 3v7c0 7 7 10 7 10z M9 12l2 2 4-4',
  spark: 'm12 2 2.4 7.6L22 12l-7.6 2.4L12 22l-2.4-7.6L2 12l7.6-2.4z',
  sun: 'M12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.4 1.4m11.2 11.2L19 19M5 19l1.4-1.4M17.6 6.4 19 5',
  terminal: 'M3 4h18v16H3z M6 9l3 3-3 3m6 0h6',
  users: 'M9 12a3 3 0 1 0 0-6 3 3 0 0 0 0 6zm-6 7v-1a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4v1m1-13a3 3 0 0 1 0 6m1 2a4 4 0 0 1 4 4v1',
  warning: 'M12 3 2 21h20L12 3zm0 6v5m0 3h.01',
} as const;

export type IconName = keyof typeof paths;

export function Icon({ name, size = 16 }: { name: IconName; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={name === 'more' ? 3 : 1.65} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={paths[name]} />
    </svg>
  );
}

export function IconButton({ icon, label, onClick, disabled }: {
  icon: IconName;
  label: string;
  onClick: () => void;
  disabled?: boolean;
}) {
  return (
    <button type="button" className="icon-button" title={label} aria-label={label} onClick={onClick} disabled={disabled}>
      <Icon name={icon} />
    </button>
  );
}

export function BrandMark() {
  return <span className="brand-mark" aria-hidden="true"><Icon name="spark" size={19} /></span>;
}

export function EmptyState({ icon, title, children, action }: { icon: IconName; title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <section className="empty-state">
      <span className="empty-icon"><Icon name={icon} size={23} /></span>
      <h2>{title}</h2>
      {children && <p>{children}</p>}
      {action}
    </section>
  );
}

export const ErrorContext = createContext('');

export function Modal({ title, children, close, className = '' }: {
  title: string;
  children: ReactNode;
  close: () => void;
  className?: string;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const error = useContext(ErrorContext);

  useEffect(() => {
    const node = dialog.current;
    node?.showModal();
    return () => node?.close();
  }, []);

  return (
    <dialog
      ref={dialog}
      aria-labelledby="dialog-title"
      className={`modal ${className}`}
      onCancel={(event) => { event.preventDefault(); close(); }}
      onClick={(event) => { if (event.target === event.currentTarget) close(); }}
    >
      <div className="modal-surface">
        <header className="modal-header">
          <h2 id="dialog-title">{title}</h2>
          <IconButton icon="close" label="关闭" onClick={close} />
        </header>
        {error && <div className="workspace-message error" role="alert"><Icon name="warning" /><span>{error}</span></div>}
        {children}
      </div>
    </dialog>
  );
}

export function formatDate(value: string | number | null | undefined) {
  if (value == null) return '';
  const date = new Date(value);

  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(date);
}
