import { useEffect, useId, useRef, type ButtonHTMLAttributes, type ReactNode, type SVGProps } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion, useDragControls, useReducedMotion } from 'framer-motion';
import { haptic } from './preferences';

const paths: Record<string, ReactNode> = {
  chart: <><rect x="3" y="3" width="18" height="18" rx="5"/><path d="M3 9h18M3 15h18M9 3v18M15 3v18"/></>,
  library: <><rect x="4" y="6" width="16" height="15" rx="4"/><path d="M8 3h8M8 11h8M8 15h5"/></>,
  sparkles: <><path d="m12 3 2.5 6.5L21 12l-6.5 2.5L12 21l-2.5-6.5L3 12l6.5-2.5Z"/><path d="m20 2 .6 1.4L22 4l-1.4.6L20 6l-.6-1.4L18 4l1.4-.6Z"/></>,
  settings: <><path d="m9.5 4 .6-2h3.8l.6 2 2 .9 1.9-.5 1.9 3.3-1.4 1.5.1 2.2 1.4 1.5-1.9 3.3-2-.5-1.9 1-.6 2h-3.8l-.6-2-2-1-1.9.5-1.9-3.3 1.4-1.5-.1-2.2-1.4-1.5 1.9-3.3 2 .5Z" transform="translate(0 1)"/><circle cx="12" cy="12" r="3"/></>,
  plus: <path d="M12 5v14M5 12h14"/>,
  'message-circle': <path d="M21 11.5a9 9 0 0 1-9.5 9 10 10 0 0 1-4-.9L3 21l1.4-4.2A9 9 0 1 1 21 11.5Z"/>,
  'chevron-right': <path d="m9 5 7 7-7 7"/>, 'chevron-left': <path d="m15 5-7 7 7 7"/>,
  close: <path d="m6 6 12 12M18 6 6 18"/>, xmark: <path d="m6 6 12 12M18 6 6 18"/>,
  check: <path d="m5 12 4.5 4.5L19 7"/>,
  calendar: <><rect x="3" y="5" width="18" height="16" rx="4"/><path d="M7 3v4M17 3v4M3 10h18M8 14h2M14 14h2M8 17h2"/></>,
  clock: <><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></>,
  location: <><path d="M19 10c0 5-7 11-7 11S5 15 5 10a7 7 0 1 1 14 0Z"/><circle cx="12" cy="10" r="2.5"/></>,
  person: <><circle cx="12" cy="7" r="4"/><path d="M4 21v-2a8 8 0 0 1 16 0v2"/></>,
  search: <><circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 4.5 4.5"/></>,
  trash: <><path d="M4 6h16M9 3h6M6 6l1 15h10l1-15M10 10v7M14 10v7"/></>,
  edit: <><path d="m4 16-1 5 5-1L20 8a2.8 2.8 0 0 0-4-4ZM14 6l4 4"/></>,
  more: <><circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/></>,
  send: <><path d="m12 4 8 16-8-3-8 3ZM12 4v13"/></>,
  stop: <rect x="6" y="6" width="12" height="12" rx="3"/>,
  shield: <><path d="m12 2 8 3v6c0 5-8 11-8 11S4 16 4 11V5Z"/><path d="m8 11 3 3 5-6"/></>,
  moon: <path d="M20.6 14.4A9 9 0 0 1 9.6 3.4a9 9 0 1 0 11 11Z"/>,
  sun: <><circle cx="12" cy="12" r="4"/><path d="M12 1v2M12 21v2M1 12h2M21 12h2M4 4l1.5 1.5M18.5 18.5 20 20M20 4l-1.5 1.5M5.5 18.5 4 20"/></>,
  copy: <><rect x="8" y="8" width="12" height="13" rx="3"/><path d="M15 8V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h3"/></>,
  info: <><circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7v.2"/></>,
  refresh: <><path d="M20 8a8 8 0 1 0 0 8M20 3v5h-5"/></>,
  key: <><circle cx="8" cy="9" r="5"/><path d="m12 13 8 8M16 17l3-3M18 19l3-3"/></>,
  link: <><path d="m10 14 4-4M8 16l-1 1a4 4 0 0 1-6-6l5-5a4 4 0 0 1 6 0M16 8l1-1a4 4 0 0 1 6 6l-5 5a4 4 0 0 1-6 0" transform="translate(0 -1)"/></>,
  server: <><rect x="3" y="3" width="18" height="7" rx="3"/><rect x="3" y="14" width="18" height="7" rx="3"/><path d="M7 6.5h.1M7 17.5h.1M12 6.5h5M12 17.5h5"/></>,
  cpu: <><rect x="6" y="6" width="12" height="12" rx="3"/><path d="M9 2v4M15 2v4M9 18v4M15 18v4M2 9h4M2 15h4M18 9h4M18 15h4"/><rect x="9" y="9" width="6" height="6" rx="1"/></>,
  'arrow-right': <path d="M4 12h16m-7-7 7 7-7 7"/>, 'arrow-down': <path d="M12 4v16m-7-7 7 7 7-7"/>,
  heart: <path d="M12 21 3.5 12A5.5 5.5 0 0 1 12 5a5.5 5.5 0 0 1 8.5 7Z"/>,
  briefcase: <><rect x="3" y="7" width="18" height="14" rx="3"/><path d="M8 7V4h8v3M3 12c6 4 12 4 18 0M12 12v4"/></>,
  wallet: <><path d="M20 7V4H6a3 3 0 0 0 0 6h15v10H6a3 3 0 0 1-3-3V7M21 12h-6v5h6"/><path d="M17 14.5h.1"/></>,
  activity: <path d="M2 12h5l3-8 4 16 3-8h5"/>,
  personality: <><circle cx="12" cy="12" r="9"/><path d="M8 9h.1M16 9h.1M8 14c2 3 6 3 8 0"/></>,
  book: <><path d="M12 5c-3-2-7-2-10 0v15c3-2 7-2 10 0 3-2 7-2 10 0V5c-3-2-7-2-10 0ZM12 5v15"/></>,
  star: <path d="m12 2 3 6.2 6.8 1-4.9 4.8 1.2 6.8-6.1-3.2-6.1 3.2L7.1 14 2.2 9.2l6.8-1Z"/>,
  eye: <><path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/></>,
  'eye-off': <><path d="M4 6 20 22M9 5a12 12 0 0 1 13 7c-1 2-3 4-5 5M12 19C6 19 2 12 2 12a18 18 0 0 1 4-5"/><path d="M10 10a3 3 0 0 0 4 4"/></>,
};
export function Icon({ name, size = 22, ...props }: SVGProps<SVGSVGElement> & { name: string; size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false" {...props}>{paths[name] || paths.sparkles}</svg>;
}
export function Button({ variant = 'primary', icon, className = '', children, type = 'button', onClick, ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'primary' | 'secondary' | 'plain' | 'danger'; icon?: string }) {
  return <button {...props} type={type} className={`ios-button ios-button-${variant} ${className}`} onClick={event => { haptic('selection'); onClick?.(event); }}>{icon && <Icon name={icon} size={20} />}{children}</button>;
}
export function IconButton({ label, icon, className = '', type = 'button', onClick, ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { label: string; icon: string }) {
  return <button {...props} type={type} aria-label={label} title={label} className={`ios-icon-button ${className}`} onClick={event => { haptic('selection'); onClick?.(event); }}><Icon name={icon} /></button>;
}
export function Section({ title, footer, className = '', children }: { title?: ReactNode; footer?: ReactNode; className?: string; children: ReactNode }) {
  return <section className={`ios-section ${className}`}>{title && <h2 className="ios-section-title">{title}</h2>}<div className="ios-group">{children}</div>{footer && <div className="ios-section-footer">{footer}</div>}</section>;
}
export function Switch({ checked, onChange, label, disabled }: { checked: boolean; onChange: (value: boolean) => void; label: string; disabled?: boolean }) {
  return <button type="button" role="switch" aria-checked={checked} aria-label={label} disabled={disabled} className={`ios-switch ${checked ? 'is-on' : ''}`} onClick={() => { haptic('selection'); onChange(!checked); }}><span /></button>;
}
export function Segmented<T extends string>({ value, onChange, options, label = '切换选项' }: { value: T; onChange: (value: T) => void; options: { value: T; label: string; icon?: string }[]; label?: string }) {
  const id = useId();
  const reduced = useReducedMotion();
  return <div className="ios-segmented" role="tablist" aria-label={label} onKeyDown={event => {
    const current = options.findIndex(option => option.value === value);
    const index = event.key === 'ArrowRight' ? (current + 1) % options.length : event.key === 'ArrowLeft' ? (current - 1 + options.length) % options.length : event.key === 'Home' ? 0 : event.key === 'End' ? options.length - 1 : -1;
    if (index >= 0) { event.preventDefault(); onChange(options[index].value); (event.currentTarget.children[index] as HTMLElement)?.focus(); }
  }}>{options.map(option => <button key={option.value} type="button" role="tab" aria-selected={value === option.value} tabIndex={value === option.value ? 0 : -1} onClick={() => { haptic('selection'); onChange(option.value); }}>
    {value === option.value && <motion.span className="ios-segmented-highlight" layoutId={`segment-${id}`} transition={reduced ? { duration: 0 } : { type: 'spring', stiffness: 520, damping: 38 }} />}
    <span className="ios-segmented-label">{option.icon && <Icon name={option.icon} size={17} />}{option.label}</span>
  </button>)}</div>;
}
export function Spinner({ label = '正在处理' }: { label?: string }) { return <span className="ios-spinner-wrap" role="status"><span className="ios-spinner" aria-hidden="true"/><span className="ios-sr-only">{label}</span></span>; }
export function InlineMessage({ tone = 'info', children }: { tone?: 'error' | 'success' | 'info'; children: ReactNode }) {
  return <div className={`ios-message ios-message-${tone}`} role={tone === 'error' ? 'alert' : 'status'}><Icon name={tone === 'success' ? 'check' : 'info'} size={18}/><div>{children}</div></div>;
}
export function EmptyState({ icon, title, description, action }: { icon: string; title: string; description: ReactNode; action?: ReactNode }) {
  return <div className="ios-empty"><div className="ios-empty-icon"><Icon name={icon} size={34}/></div><h2>{title}</h2><p>{description}</p>{action && <div className="ios-empty-action">{action}</div>}</div>;
}
let modalCount = 0;
let previousOverflow = '';
let previousInert = false;
export function BottomSheet({ open, onClose, title, description, children, footer, className = '', size = 'medium' }: { open: boolean; onClose: () => void; title: string; description?: string; children: ReactNode; footer?: ReactNode; className?: string; size?: 'medium' | 'large' }) {
  const id = useId();
  const panel = useRef<HTMLElement>(null);
  const close = useRef(onClose); close.current = onClose;
  const controls = useDragControls();
  const reduced = useReducedMotion();
  useEffect(() => {
    if (!open) return;
    const originalFocus = document.activeElement as HTMLElement | null;
    const root = document.getElementById('root');
    if (modalCount++ === 0) { previousOverflow = document.body.style.overflow; previousInert = root?.hasAttribute('inert') || false; document.body.style.overflow = 'hidden'; root?.setAttribute('inert', ''); }
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); close.current(); return; }
      if (event.key !== 'Tab' || !panel.current) return;
      const elements = Array.from(panel.current.querySelectorAll<HTMLElement>('button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),a[href],[tabindex="0"]')).filter(element => element.getClientRects().length);
      const first = elements[0], last = elements[elements.length - 1];
      if (!first) { event.preventDefault(); panel.current.focus(); }
      else if (event.shiftKey && (document.activeElement === first || !panel.current.contains(document.activeElement))) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && (document.activeElement === last || !panel.current.contains(document.activeElement))) { event.preventDefault(); first.focus(); }
    };
    document.addEventListener('keydown', key);
    const frame = requestAnimationFrame(() => (panel.current?.querySelector<HTMLElement>('[data-autofocus]') || panel.current?.querySelector<HTMLElement>('button'))?.focus());
    return () => {
      cancelAnimationFrame(frame); document.removeEventListener('keydown', key);
      if (--modalCount === 0) { document.body.style.overflow = previousOverflow; if (!previousInert) root?.removeAttribute('inert'); }
      if (originalFocus?.isConnected && modalCount === 0) originalFocus.focus({ preventScroll: true });
    };
  }, [open]);
  if (typeof document === 'undefined') return null;
  return createPortal(<AnimatePresence>{open && <div className="ios-sheet-layer">
    <motion.button type="button" aria-label="关闭弹层背景" tabIndex={-1} className="ios-sheet-backdrop" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: reduced ? 0 : .18 }} onClick={onClose}/>
    <motion.section ref={panel} role="dialog" aria-modal="true" aria-labelledby={`${id}-title`} aria-describedby={description ? `${id}-description` : undefined} tabIndex={-1}
      className={`ios-sheet ios-sheet-${size} ${className}`} drag="y" dragControls={controls} dragListener={false} dragConstraints={{ top: 0, bottom: 0 }} dragElastic={{ top: 0, bottom: .32 }}
      onDragEnd={(_event, info) => { if (info.offset.y > 110 || info.velocity.y > 700) onClose(); }}
      initial={reduced ? { opacity: 0 } : { y: '100%', scale: .97 }} animate={{ y: 0, scale: 1, opacity: 1 }} exit={reduced ? { opacity: 0 } : { y: '105%' }} transition={reduced ? { duration: 0 } : { type: 'spring', stiffness: 410, damping: 38 }}>
      <div className="ios-sheet-grab-area" aria-hidden="true" onPointerDown={event => controls.start(event)}><span /></div>
      <div className="ios-sheet-header"><div><h2 id={`${id}-title`}>{title}</h2>{description && <p id={`${id}-description`}>{description}</p>}</div><IconButton label="关闭" icon="close" data-ios-sheet-close onClick={onClose}/></div>
      <div className="ios-sheet-body">{children}</div>{footer && <div className="ios-sheet-footer">{footer}</div>}
    </motion.section>
  </div>}</AnimatePresence>, document.body);
}
