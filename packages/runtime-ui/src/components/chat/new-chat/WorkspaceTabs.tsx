import { Globe, Monitor, Smartphone, Plus, X } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';

export type Display = { mobile?: boolean; host?: string; id: string; label: string; open: () => void };

export function WorkspaceTabs({ desktops, projects, active, children }: {
  desktops: Display[];
  projects: Display[];
  active: string;
  children: ReactNode;
}) {
  const [setup, setSetup] = useState(false);
  const selected = useRef<HTMLButtonElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    selected.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [active, desktops.length, projects.length]);
  // Leave typing, remote keyboard input and open dialogs alone.
  useEffect(() => {
    if (setup) return;
    const jump = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat || !event.altKey || event.ctrlKey || event.metaKey ||
          event.shiftKey || !/^Digit[1-9]$/.test(event.code) ||
          document.querySelector('dialog[open], [role="dialog"]:not([aria-hidden="true"])') ||
          (event.target instanceof Element && event.target.closest('input, textarea, select, [contenteditable="true"], [role="application"]'))) return;
      const next = [...desktops, ...projects][Number(event.code.slice(-1)) - 1];
      if (!next) return;
      event.preventDefault();
      if (next.id !== active) next.open();
    };
    window.addEventListener('keydown', jump);
    return () => window.removeEventListener('keydown', jump);
  }, [active, desktops, projects, setup]);
  const close = () => {
    setSetup(false);
    trigger.current?.focus();
  };
  return <div className="aglit-display-tabs relative shrink-0">
    <nav aria-label="Workspace displays" className="flex items-center gap-1 overflow-x-auto overscroll-x-contain px-2 py-1.5">
      {[desktops, projects].map((items, group) => {
        return items.map(({ id, label, open, mobile, host }, index) => {
          const Icon = group ? Globe : mobile ? Smartphone : Monitor;
          const title = host ? `${label} · ${host}` : label;
          const slot = index + 1 + (group ? desktops.length : 0);
          return (
          <button key={id} type="button" ref={active === id ? selected : undefined}
            aria-label={`${label} ${group ? 'webview' : mobile ? `on ${host}` : 'desktop'}`} aria-pressed={active === id}
            title={slot <= 9 ? `${title} · Alt/Option + ${slot}` : title}
            aria-keyshortcuts={slot <= 9 ? `Alt+${slot}` : undefined}
            onClick={() => { setSetup(false); if (active !== id) open(); }}
            className={`inline-flex h-9 shrink-0 items-center gap-2 rounded-lg px-3 text-[13px] font-medium transition-colors ${
              group && !index && desktops.length
                ? 'relative ml-3 before:absolute before:-left-2 before:h-[18px] before:w-px before:bg-[var(--aglit-new-chat-hairline-strong)]'
                : ''
            }`}>
            <Icon size={15} aria-hidden="true" /><span className="max-w-44 truncate">{label}</span>
          </button>
          );
        });
      })}
      <button type="button" ref={trigger} aria-label="Add project webview" title="Add project webview"
        aria-expanded={setup} onClick={() => setSetup(!setup)}
        className="grid size-9 shrink-0 place-items-center rounded-lg text-[var(--aglit-muted-ink)] hover:bg-[var(--aglit-new-chat-stage)]">
        <Plus size={17} />
      </button>
    </nav>
    {setup && <>
      <div className="fixed inset-0 z-[125] bg-black/20" onClick={close} />
      <section role="dialog" aria-label="Add project webview" onKeyDown={event => {
        if (event.key === 'Escape' && !event.defaultPrevented) close();
      }} className="absolute left-2 top-full z-[126] max-h-[70dvh] w-[min(28rem,calc(100vw-2rem))] overflow-auto rounded-2xl border border-[var(--aglit-new-chat-hairline)] bg-[var(--aglit-new-chat-surface)] text-[var(--aglit-new-chat-ink)] p-4 text-sm shadow-xl">
        <div className="flex items-center justify-between">
          <h2 className="font-semibold">Add a project webview</h2>
          <button autoFocus type="button" className="grid size-8 place-items-center" aria-label="Close" onClick={close}><X size={16} /></button>
        </div>
        <p className="my-3">Create <code>.aglit/surface.json</code> in your project. Replace the title and URL with yours.</p>
        <pre className="overflow-auto rounded-lg bg-[var(--aglit-new-chat-stage)] p-3 text-xs">{JSON.stringify({ title: 'My app', url: 'https://example.com' }, null, 2)}</pre>
        <p className="my-3">Use an embeddable HTTPS page or a local server such as <code>http://localhost:5173</code>. Reopen the project to load the tab.</p>
        {children}
      </section>
    </>}
  </div>;
}
