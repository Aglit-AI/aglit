import { useEffect, useRef, useState, type MouseEvent, type PointerEvent, type ReactNode } from 'react';
import { ChevronDown, FileText, Globe, Monitor, SquareTerminal } from 'lucide-react';
import { HorizontalScrollbar } from '../../shared/HorizontalScrollbar';

export type StreamPreviewTrayKind = 'desktop' | 'browser' | 'terminal' | 'file';

const KIND_ICONS = { desktop: Monitor, browser: Globe, terminal: SquareTerminal, file: FileText } as const;
const HOVER_CLOSE_DELAY_MS = 220;

/**
 * The chat's live screens as one small stacked pill. Mouse hover opens a tray
 * with the full preview tiles; a tap or click pins it open until a tile is
 * chosen, Escape is pressed, or the user taps elsewhere. The tiles stay
 * mounted while the tray is closed so live previews never reconnect.
 */
export function StreamPreviewTray({ kinds, label, live, children }: {
  kinds: StreamPreviewTrayKind[];
  label: string;
  live: boolean;
  children: ReactNode;
}) {
  const [hoverOpen, setHoverOpen] = useState(false);
  const [pinned, setPinned] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const rowRef = useRef<HTMLDivElement>(null);
  const closeTimer = useRef<number | null>(null);
  const open = hoverOpen || pinned;

  const cancelClose = () => {
    if (closeTimer.current !== null) {
      window.clearTimeout(closeTimer.current);
      closeTimer.current = null;
    }
  };
  const close = () => {
    cancelClose();
    setPinned(false);
    setHoverOpen(false);
  };
  useEffect(() => cancelClose, []);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: globalThis.PointerEvent) => {
      if (event.target instanceof Node && rootRef.current?.contains(event.target)) return;
      close();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close();
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const onPointerEnter = (event: PointerEvent) => {
    if (event.pointerType !== 'mouse') return;
    cancelClose();
    setHoverOpen(true);
  };
  const onPointerLeave = (event: PointerEvent) => {
    if (event.pointerType !== 'mouse') return;
    cancelClose();
    closeTimer.current = window.setTimeout(() => setHoverOpen(false), HOVER_CLOSE_DELAY_MS);
  };
  // Choosing a tile opens that screen, so the tray gets out of the way.
  const onTrayClick = (event: MouseEvent<HTMLDivElement>) => {
    const target = event.target;
    if (!(target instanceof Element) || target.closest('.aglit-horizontal-scrollbar')) return;
    if (target.closest('[role="button"], button, a')) close();
  };

  const stacked = kinds.slice(0, 3);
  return (
    <div ref={rootRef} className="aglit-stream-tray-root" data-open={open || undefined}
      onPointerEnter={onPointerEnter} onPointerLeave={onPointerLeave}>
      <button
        type="button"
        className="aglit-stream-pill"
        aria-expanded={open}
        aria-label={`${label}. Show live screens`}
        onClick={() => {
          if (pinned) close();
          else { cancelClose(); setPinned(true); }
        }}
      >
        <span className="flex items-center" aria-hidden="true">
          {stacked.map((kind, index) => {
            const Icon = KIND_ICONS[kind];
            return <span key={`${kind}-${index}`} className="aglit-stream-pill-chip"><Icon size={12} strokeWidth={2} /></span>;
          })}
        </span>
        {live ? <span className="aglit-stream-pill-live" aria-hidden="true" /> : null}
        <span className="min-w-0 truncate">{label}</span>
        <ChevronDown size={14} aria-hidden="true" className="aglit-stream-pill-chevron" />
      </button>
      <div className="aglit-stream-tray" role="region" aria-label="Live screens"
        aria-hidden={!open || undefined} inert={!open || undefined} onClick={onTrayClick}>
        <div className="aglit-stream-tray-panel">
          <div ref={rowRef} className="aglit-stream-tray-row">{children}</div>
          <HorizontalScrollbar target={rowRef} label="Scroll live screens" />
        </div>
      </div>
    </div>
  );
}
