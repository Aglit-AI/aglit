import { ChevronDown, Users } from 'lucide-react';
import { useId, useLayoutEffect, useRef, useState, type RefObject, type SyntheticEvent } from 'react';

type StreamViewerListProps = {
  count: number;
  control?: string | null;
  emails: string[];
  self?: string | null;
  owner?: string | null;
  compact: boolean;
  availableWidth?: number;
  onTakeControl?: () => void;
  surface: RefObject<HTMLDivElement | null>;
};

const colors = ['#7051c5', '#087f78', '#bf4b64', '#3365bd', '#a75a20', '#466c39'];

function ViewerInitial({ email }: { email: string }) {
  const hash = Array.from(email).reduce((n, c) => (n * 31 + c.charCodeAt(0)) >>> 0, 0);
  return (
    <span
      aria-hidden="true"
      className="inline-flex size-[22px] shrink-0 items-center justify-center rounded-full border border-[var(--aglit-color-media-surface)] text-[11px] font-bold leading-none text-white"
      style={{ backgroundColor: colors[hash % colors.length] }}
    >
      {Array.from(email)[0]?.toUpperCase()}
    </span>
  );
}

const keepLocal = (event: SyntheticEvent) => event.stopPropagation();

export function StreamViewerList({ count, control, emails, self, owner, compact, availableWidth, onTakeControl, surface }: StreamViewerListProps) {
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [placement, setPlacement] = useState({ above: false, width: 300, height: 240, shift: 0 });
  // A connection total can include reconnects and private receive-only peers.
  // Only a complete roster can be presented as an exact count of people.
  const shared = count > emails.length;
  const tiny = availableWidth !== undefined && availableWidth < (shared ? 124 : 96);
  const iconOnly = availableWidth !== undefined && availableWidth < 44;
  const label = shared ? 'Screen shared' : `${emails.length} viewing`;

  useLayoutEffect(() => {
    const container = surface.current;
    const group = root.current;
    const pill = group?.offsetParent;
    if (!open || !container || !group || !(pill instanceof HTMLElement)) return;

    // The inline phone layout can move the bottom banner to the top of the stream.
    // Measure in the stream's own coordinates, including when the surface is rotated.
    const position = () => {
      let top = 0;
      let left = pill.offsetWidth / 2;
      for (let el: HTMLElement | null = pill; el && el !== container; el = el.offsetParent as HTMLElement | null) {
        top += el.offsetTop;
        left += el.offsetLeft;
      }
      // A flex toolbar sits beside the video in the DOM. Offset parents
      // outside the stream are relative to the page, not the video.
      if (!container.contains(pill)) {
        const rect = container.getBoundingClientRect();
        const anchor = pill.getBoundingClientRect();
        if (!rect.width || !rect.height) return;
        top = (anchor.top - rect.top) * container.clientHeight / rect.height;
        left = (anchor.left + anchor.width / 2 - rect.left) * container.clientWidth / rect.width;
      }
      const below = container.clientHeight - top - pill.offsetHeight;
      const width = Math.max(0, Math.min(300, container.clientWidth - 16));
      setPlacement({
        above: top > below,
        width,
        shift: Math.max(8 + width / 2 - left, Math.min(0, container.clientWidth - 8 - width / 2 - left)),
        height: Math.min(240, Math.max(top, below) - 16),
      });
    };
    const dismiss = (event: PointerEvent) => {
      if (event.target instanceof Node && !group.contains(event.target)) setOpen(false);
    };
    position();
    const observer = new ResizeObserver(position);
    observer.observe(container);
    observer.observe(pill);
    document.addEventListener('pointerdown', dismiss, true);
    return () => {
      observer.disconnect();
      document.removeEventListener('pointerdown', dismiss, true);
    };
  }, [open, surface, availableWidth]);

  return (
    <div
      ref={root}
      data-stream-viewers=""
      className="pointer-events-auto flex shrink-0 cursor-default"
      onBlur={event => {
        if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
      }}
      onKeyDown={event => {
        event.stopPropagation();
        if (event.key === 'Escape' && open) {
          setOpen(false);
          trigger.current?.focus();
        }
      }}
      onClick={keepLocal}
      onDoubleClick={keepLocal}
      onContextMenu={keepLocal}
      onMouseDown={keepLocal}
      onMouseMove={keepLocal}
      onMouseUp={keepLocal}
      onPointerDownCapture={keepLocal}
      onPointerMoveCapture={keepLocal}
      onPointerUpCapture={keepLocal}
      onPointerCancelCapture={keepLocal}
      onWheelCapture={keepLocal}
      onTouchStartCapture={keepLocal}
      onTouchMoveCapture={keepLocal}
      onTouchEndCapture={keepLocal}
      onTouchCancelCapture={keepLocal}
    >
      <button
        ref={trigger}
        type="button"
        aria-label={shared ? 'Screen shared. Show viewers' : `${emails.length} people viewing this desktop`}
        title={label}
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        className="-my-1 inline-flex min-h-[30px] min-w-[32px] justify-center cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-full font-semibold tabular-nums hover:bg-white/10 focus-visible:ring-2 focus-visible:ring-white"
        onClick={event => {
          event.currentTarget.focus({ preventScroll: true });
          setOpen(value => !value);
        }}
      >
        {!tiny && emails.length > 0 ? (
          <span className="flex -space-x-1">
            {emails.slice(0, compact ? 2 : 3).map(email => (
              <ViewerInitial key={email} email={email} />
            ))}
          </span>
        ) : <Users aria-hidden="true" size={16} />}
        {!(tiny && shared) && !iconOnly && (
          <span role="status" aria-atomic="true">{compact ? (shared ? 'Shared' : emails.length) : label}</span>
        )}
        {!tiny && <ChevronDown size={13} aria-hidden="true" className={open ? 'rotate-180' : undefined} />}
      </button>
      {open ? (
        <ul
          id={id}
          aria-label="Viewing this desktop"
          tabIndex={0}
          style={{ width: placement.width, maxHeight: placement.height, marginLeft: placement.shift }}
          className={`absolute left-1/2 -translate-x-1/2 touch-pan-y overflow-y-auto overscroll-contain rounded-xl border border-[var(--aglit-color-media-border)] bg-[var(--aglit-color-media-surface)] p-1 text-left shadow-xl ${placement.above ? 'bottom-full mb-2' : 'top-full mt-2'}`}
        >
          {onTakeControl && (
            <li>
              <button type="button" className="w-full rounded-lg bg-white/10 px-2 py-2 font-semibold hover:bg-white/20"
                onClick={() => { setOpen(false); onTakeControl(); }}>
                Take control
              </button>
            </li>
          )}
          {(control || shared) && (
            <li className="px-2 py-1.5 text-xs font-medium">
              {control || 'Screen sharing is active'}
            </li>
          )}
          {emails.map(email => (
            <li key={email} className="flex items-center gap-2 px-2 py-1.5">
              <ViewerInitial email={email} />
              <span className="min-w-0 flex-1 break-all">
                {email}{email.toLowerCase() === self?.toLowerCase() ? ' (you)' : ''}
              </span>
              {email.toLowerCase() === owner?.toLowerCase() ? (
                <span className="shrink-0 rounded-full bg-white/10 px-2 py-0.5 text-[11px]">In control</span>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
