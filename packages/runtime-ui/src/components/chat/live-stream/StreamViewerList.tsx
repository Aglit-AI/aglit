import { ChevronDown } from 'lucide-react';
import { useId, useLayoutEffect, useRef, useState, type RefObject, type SyntheticEvent } from 'react';

type StreamViewerListProps = {
  count: number;
  emails: string[];
  self?: string | null;
  owner?: string | null;
  compact: boolean;
  surface: RefObject<HTMLDivElement | null>;
};

const colors = ['#7051c5', '#087f78', '#bf4b64', '#3365bd', '#a75a20', '#466c39'];

function ViewerInitial({ email }: { email?: string }) {
  const hash = Array.from(email ?? '').reduce((n, c) => (n * 31 + c.charCodeAt(0)) >>> 0, 0);
  return (
    <span
      aria-hidden="true"
      className="inline-flex size-[22px] shrink-0 items-center justify-center rounded-full border border-[var(--aglit-color-media-surface)] text-[11px] font-bold leading-none text-white"
      style={{ backgroundColor: email ? colors[hash % colors.length] : '#526175' }}
    >
      {email ? Array.from(email)[0].toUpperCase() : '?'}
    </span>
  );
}

const keepLocal = (event: SyntheticEvent) => event.stopPropagation();

export function StreamViewerList({ count, emails, self, owner, compact, surface }: StreamViewerListProps) {
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [placement, setPlacement] = useState({ above: false, width: 300, height: 240 });
  const unknown = Math.max(0, count - emails.length);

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
      const below = container.clientHeight - top - pill.offsetHeight;
      setPlacement({
        above: top > below,
        width: Math.min(300, 2 * Math.min(left, container.clientWidth - left) - 16),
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
  }, [open, surface]);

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
        aria-label={`${count} people viewing this desktop`}
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        className="-my-1 inline-flex min-h-[30px] cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-full font-semibold tabular-nums hover:bg-white/10 focus-visible:ring-2 focus-visible:ring-white"
        onClick={event => {
          event.currentTarget.focus({ preventScroll: true });
          setOpen(value => !value);
        }}
      >
        <span className="flex -space-x-1">
          {Array.from({ length: Math.min(count, compact ? 2 : 3) }, (_, i) => (
            <ViewerInitial key={emails[i] ?? i} email={emails[i]} />
          ))}
        </span>
        <span role="status" aria-atomic="true">{count}{compact ? '' : ' viewing'}</span>
        <ChevronDown size={13} aria-hidden="true" className={open ? 'rotate-180' : undefined} />
      </button>
      {open ? (
        <ul
          id={id}
          aria-label="Viewing this desktop"
          tabIndex={0}
          style={{ width: placement.width, maxHeight: placement.height }}
          className={`absolute left-1/2 -translate-x-1/2 touch-pan-y overflow-y-auto overscroll-contain rounded-xl border border-[var(--aglit-color-media-border)] bg-[var(--aglit-color-media-surface)] p-1 text-left shadow-xl ${placement.above ? 'bottom-full mb-2' : 'top-full mt-2'}`}
        >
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
          {unknown > 0 ? (
            <li className="flex items-center gap-2 px-2 py-1.5">
              <ViewerInitial />
              {unknown === 1 ? 'Unidentified viewer' : `${unknown} unidentified viewers`}
            </li>
          ) : null}
        </ul>
      ) : null}
    </div>
  );
}
