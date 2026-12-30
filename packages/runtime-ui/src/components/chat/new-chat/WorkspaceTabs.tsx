import { Globe, Monitor, Smartphone, Plus } from 'lucide-react';
import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { useMobilePreviewFrame } from '../live-stream/nativeDesktopPreviewFrame';
import { EmployeeStreamThumbnail } from '../../aglit/EmployeeStreamThumbnail';
import { HorizontalScrollbar } from '../../shared/HorizontalScrollbar';
import type { WorkspacePromptKey } from './workspacePrompts';

const AddWorkspaceDisplay = lazy(() => import('./AddWorkspaceDisplay'));

export type Display = {
  id: string;
  label: string;
  previewSrc?: string | null;
  website?: string;
  mobile?: { hostId: string; deviceId: string };
  host?: string;
  open: () => void;
};

function MobileIcon({ hostId, deviceId }: NonNullable<Display['mobile']>) {
  const preview = useMobilePreviewFrame(hostId, deviceId);
  return preview ? (
    <img src={preview} alt="" draggable={false}
      className="h-5 w-[15px] shrink-0 rounded-[3px] object-cover ring-1 ring-black/10" />
  ) : <Smartphone size={15} className="shrink-0" aria-hidden="true" />;
}

function WebsiteIcon({ website }: { website: string }) {
  const [attempt, setAttempt] = useState(0);
  // Use only the approved site's origin. Never forward project paths or query strings.
  const url = new URL(website);
  const paths = /^world(?:[.](?:dev|staging))?[.]aglit[.]ai$/.test(url.hostname)
    ? ['/assets/world-favicon.png', '/favicon.ico']
    : ['/favicon.ico', '/favicon.png', '/favicon.svg'];
  if (url.protocol !== 'https:' || !paths[attempt]) {
    return <Globe size={15} className="shrink-0" aria-hidden="true" />;
  }
  const src = url.origin + paths[attempt];
  return (
    <img key={src} src={src} alt="" draggable={false} referrerPolicy="no-referrer"
      className="size-4 shrink-0 rounded-sm object-contain"
      onError={() => setAttempt(attempt + 1)} />
  );
}

export function WorkspaceTabs({ desktops, projects, active, onStartChat }: {
  onStartChat: (key: WorkspacePromptKey) => Promise<void>;
  desktops: Display[];
  projects: Display[];
  active: string;
}) {
  const [setup, setSetup] = useState(false);
  const row = useRef<HTMLElement>(null);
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
    <nav ref={row} aria-label="Workspace displays" className="overflow-x-auto overscroll-x-contain">
      {/* Reserve 16px of padding, the 32px add button and 112px plus a gap per tab. */}
      <div className="flex h-full items-center gap-1 px-2 pt-1"
        style={{ minWidth: 48 + 116 * (desktops.length + projects.length) }}>
        {[desktops, projects].map((items, group) => {
          return items.map(({ id, label, open, mobile, host, previewSrc, website }, index) => {
            const Icon = group ? Globe : Monitor;
            const shortLabel = mobile
              ? label.replace(/\s*\((?:iOS simulator|Android emulator)\)$/i, '')
                  .replace(/^(?:Aglit|[A-Z]+-\d+)\s+/, '').trim()
              : label;
            const title = host ? `${label} · ${host}` : label;
            const slot = index + 1 + (group ? desktops.length : 0);
            return (
              <button key={id} type="button" ref={active === id ? selected : undefined}
                aria-label={`${label} ${group ? 'webview' : mobile ? `on ${host}` : 'desktop'}`} aria-pressed={active === id}
                title={slot <= 9 ? `${title} · Alt/Option + ${slot}` : title}
                aria-keyshortcuts={slot <= 9 ? `Alt+${slot}` : undefined}
                onClick={() => { setSetup(false); if (active !== id) open(); }}
                className="relative inline-flex h-8 w-[152px] min-w-0 items-center gap-2 rounded-lg px-3 text-[13px] font-medium transition-colors">
                {mobile ? (
                  <MobileIcon {...mobile} />
                ) : website ? (
                  <WebsiteIcon key={website} website={website} />
                ) : previewSrc ? (
                  <EmployeeStreamThumbnail
                    src={previewSrc}
                    className="h-4 w-[22px] rounded-[3px]"
                  />
                ) : <Icon size={15} className="shrink-0" aria-hidden="true" />}
                <span className="truncate">{shortLabel || label}</span>
              </button>
            );
          });
        })}
        <button type="button" ref={trigger} aria-label="Add a view" title="Add a view" aria-haspopup="dialog"
          aria-expanded={setup} onClick={() => setSetup(!setup)}
          className="grid size-8 shrink-0 place-items-center rounded-full text-[var(--aglit-muted-ink)] hover:bg-[var(--aglit-new-chat-focus)]">
          <Plus size={17} />
        </button>
      </div>
    </nav>
    <HorizontalScrollbar target={row} label="Scroll workspace displays" />
    {setup && <Suspense fallback={<span role="status" className="sr-only">Loading setup…</span>}>
      <AddWorkspaceDisplay onStartChat={onStartChat} onClose={close} />
    </Suspense>}
  </div>;
}
