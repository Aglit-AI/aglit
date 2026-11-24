import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent, type PointerEvent, type ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';
import { HorizontalScrollbar } from '../../shared/HorizontalScrollbar';

const HOVER_OPEN_DELAY_MS = 260;
const HOVER_CLOSE_DELAY_MS = 220;
const LONG_PRESS_MS = 450;
const LONG_PRESS_SLOP_PX = 10;

/**
 * The chat's live screens as a row of compact real previews. A tap on a tile
 * opens that screen. Mouse hover (after a short pause), a long press on touch,
 * or a tap on the name expands the row in place into a glass tray of
 * full-size, titled tiles that scrolls sideways; Escape, a tap elsewhere, or choosing a tile collapses it. The
 * tiles never remount, so live previews stay connected and keep their own
 * hover actions.
 */
export function StreamPreviewTray({ label, live, children }: {
  label: string;
  live: boolean;
  children: ReactNode;
}) {
  const [hoverOpen, setHoverOpen] = useState(false);
  const [pinned, setPinned] = useState(false);
  const [stripWidth, setStripWidth] = useState<number | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const stripRef = useRef<HTMLDivElement>(null);
  const rowRef = useRef<HTMLDivElement>(null);
  const timer = useRef<number | null>(null);
  const open = hoverOpen || pinned;
  const longPress = useRef<{ timer: number; x: number; y: number } | null>(null);
  const suppressClick = useRef(false);

  const clearTimer = () => {
    if (timer.current !== null) {
      window.clearTimeout(timer.current);
      timer.current = null;
    }
  };
  const close = () => {
    clearTimer();
    setPinned(false);
    setHoverOpen(false);
  };
  useEffect(() => clearTimer, []);

  // The expanded tray floats; the strip keeps its compact width so the chat
  // underneath never shifts.
  useLayoutEffect(() => {
    if (!open) setStripWidth(null);
  }, [open]);
  const rememberStripWidth = () => {
    if (!open && stripRef.current) setStripWidth(stripRef.current.offsetWidth);
  };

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
    clearTimer();
    if (open) return;
    timer.current = window.setTimeout(() => {
      rememberStripWidth();
      setHoverOpen(true);
    }, HOVER_OPEN_DELAY_MS);
  };
  const onPointerLeave = (event: PointerEvent) => {
    if (event.pointerType !== 'mouse') return;
    clearTimer();
    timer.current = window.setTimeout(() => setHoverOpen(false), HOVER_CLOSE_DELAY_MS);
  };
  const cancelLongPress = () => {
    if (longPress.current) window.clearTimeout(longPress.current.timer);
    longPress.current = null;
  };
  useEffect(() => cancelLongPress, []);
  // Touch and pen: a long press expands instead of opening the tile under it.
  const onStripPointerDown = (event: PointerEvent) => {
    suppressClick.current = false;
    if (event.pointerType === 'mouse' || open) return;
    cancelLongPress();
    longPress.current = {
      x: event.clientX,
      y: event.clientY,
      timer: window.setTimeout(() => {
        longPress.current = null;
        suppressClick.current = true;
        rememberStripWidth();
        setPinned(true);
      }, LONG_PRESS_MS),
    };
  };
  const onStripPointerMove = (event: PointerEvent) => {
    const start = longPress.current;
    if (start && Math.hypot(event.clientX - start.x, event.clientY - start.y) > LONG_PRESS_SLOP_PX) cancelLongPress();
  };
  const onStripClickCapture = (event: MouseEvent) => {
    if (!suppressClick.current) return;
    suppressClick.current = false;
    event.preventDefault();
    event.stopPropagation();
  };
  // Choosing a tile opens that screen, so the expanded tray gets out of the way.
  const onRowClick = (event: MouseEvent<HTMLDivElement>) => {
    const target = event.target;
    if (!(target instanceof Element) || target.closest('.aglit-horizontal-scrollbar')) return;
    if (target.closest('[role="button"], button, a')) close();
  };

  return (
    <div ref={rootRef} className="aglit-stream-tray-root" data-open={open || undefined}
      onPointerEnter={onPointerEnter} onPointerLeave={onPointerLeave}>
      <div ref={stripRef} className="aglit-stream-strip" style={stripWidth ? { width: stripWidth } : undefined}
        onPointerDown={onStripPointerDown} onPointerMove={onStripPointerMove} onPointerUp={cancelLongPress}
        onPointerCancel={cancelLongPress} onClickCapture={onStripClickCapture}
        onContextMenu={event => { if (suppressClick.current || longPress.current) event.preventDefault(); }}>
        <div className="aglit-stream-tray-panel" role="group" aria-label="Live screens" onClick={onRowClick}>
          <div ref={rowRef} className="aglit-stream-tray-row">{children}</div>
          <HorizontalScrollbar target={rowRef} label="Scroll live screens" />
        </div>
      </div>
      <button
        type="button"
        className="aglit-stream-strip-label"
        aria-expanded={open}
        aria-label={`${label}. ${open ? 'Collapse' : 'Expand'} live screens`}
        onClick={() => {
          if (pinned) close();
          else { clearTimer(); rememberStripWidth(); setPinned(true); }
        }}
      >
        {live ? <span className="aglit-stream-pill-live" aria-hidden="true" /> : null}
        <span className="min-w-0 truncate">{label}</span>
        <ChevronDown size={14} aria-hidden="true" className="aglit-stream-pill-chevron" />
      </button>
    </div>
  );
}
