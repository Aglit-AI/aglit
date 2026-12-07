import {
  type ComponentProps,
  type KeyboardEvent,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';

import type { LiveStream } from '@aglit-ai/types';
import { Check, SquareTerminal } from 'lucide-react';

import { CollapsedStreamPreview } from './CollapsedStreamPreview';
import { terminalStreamLabel } from './groupTerminalLiveStreams';

type PreviewProps = ComponentProps<typeof CollapsedStreamPreview>;

export interface TerminalsGroupTileProps
  extends Omit<PreviewProps, 'streamId' | 'stream' | 'onExpand' | 'onOpenAudit' | 'displayName' | 'selected'> {
  /** The chat's terminals in thumbnail order; the first one is the newest. */
  streams: LiveStream[];
  /** The stream currently open in the large pane, if any. */
  selectedStreamId?: string | null;
  onSelect: (stream: LiveStream) => void;
  onOpenAudit?: (stream: LiveStream) => void;
}

const PICKER_WIDTH = 288;
const VIEWPORT_MARGIN = 8;

const formatAge = (stream: LiveStream, now: number): string | null => {
  const at = [stream.updatedAt, stream.timestamp, stream.createdAt].find(
    (value): value is number => typeof value === 'number' && Number.isFinite(value) && value > 0
  );
  if (!at) return null;
  const minutes = Math.max(0, Math.round((now - at) / 60000));
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  return hours < 24 ? `${hours} h ago` : `${Math.round(hours / 24)} d ago`;
};

/**
 * One strip tile for all of a chat's terminals. It shows the newest terminal with a
 * count badge; choosing it opens a list of the chat's terminals to pick from. The
 * list floats above the page so it works the same whether the strip is compact or
 * expanded, and with mouse, trackpad, touch and keyboard.
 */
export function TerminalsGroupTile({
  streams,
  selectedStreamId,
  onSelect,
  onOpenAudit,
  sessionId,
  ...previewProps
}: TerminalsGroupTileProps) {
  const latest = streams[0];
  const [open, setOpen] = useState(false);
  const [anchor, setAnchor] = useState<{ left: number; top?: number; bottom?: number; maxHeight: number } | null>(
    null
  );
  const tileRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const listId = useId();
  const selectedInGroup = streams.some(stream => stream.streamId === selectedStreamId);
  const pickerShown = open && anchor !== null;

  const place = useCallback(() => {
    const tile = tileRef.current;
    if (!tile) return;
    const rect = tile.getBoundingClientRect();
    const width = Math.min(PICKER_WIDTH, window.innerWidth - VIEWPORT_MARGIN * 2);
    const left = Math.min(Math.max(VIEWPORT_MARGIN, rect.left), window.innerWidth - width - VIEWPORT_MARGIN);
    // Prefer opening above the strip (it sits over the composer); fall back below
    // when the list fits there but not above. Never run past the viewport edge.
    const spaceAbove = rect.top - 6 - VIEWPORT_MARGIN;
    const spaceBelow = window.innerHeight - rect.bottom - 6 - VIEWPORT_MARGIN;
    const wanted = Math.min(420, window.innerHeight * 0.6, 48 + streams.length * 52);
    const above = spaceAbove >= wanted || spaceAbove >= spaceBelow;
    setAnchor(
      above
        ? { left, bottom: window.innerHeight - rect.top + 6, maxHeight: Math.max(120, spaceAbove) }
        : { left, top: rect.bottom + 6, maxHeight: Math.max(120, spaceBelow) }
    );
  }, [streams.length]);

  const close = useCallback((restoreFocus: boolean) => {
    setOpen(false);
    if (restoreFocus) tileRef.current?.querySelector<HTMLElement>('[role="button"]')?.focus();
  }, []);

  // The tray collapses when a tile is chosen, so measure after that layout settles.
  useLayoutEffect(() => {
    if (!open) return;
    place();
    const frame = window.requestAnimationFrame(place);
    return () => window.cancelAnimationFrame(frame);
  }, [open, place]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (target instanceof Node && (listRef.current?.contains(target) || tileRef.current?.contains(target))) return;
      close(false);
    };
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        close(true);
      }
    };
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown, true);
    };
  }, [open, place, close]);

  useEffect(() => {
    if (!pickerShown) return;
    const first =
      listRef.current?.querySelector<HTMLElement>('[aria-current="true"]') ??
      listRef.current?.querySelector<HTMLElement>('[role="menuitem"]');
    first?.focus({ preventScroll: true });
  }, [pickerShown]);

  const onListKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp' && event.key !== 'Home' && event.key !== 'End') return;
    const items = Array.from(listRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? []);
    if (items.length === 0) return;
    event.preventDefault();
    const index = items.indexOf(document.activeElement as HTMLElement);
    const next =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? items.length - 1
          : (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
    items[next]?.focus();
  };

  if (!latest) return null;
  const now = Date.now();

  return (
    <div
      ref={tileRef}
      className="relative flex-shrink-0"
      data-testid="terminals-group-tile"
      data-open={open || undefined}
      aria-haspopup="menu"
      aria-expanded={open}
      aria-controls={open ? listId : undefined}
    >
      <CollapsedStreamPreview
        {...previewProps}
        sessionId={sessionId}
        streamId={latest.streamId}
        stream={latest}
        displayName={`Terminals · ${streams.length}`}
        selected={selectedInGroup}
        onExpand={() => setOpen(value => !value)}
        onOpenAudit={onOpenAudit ? () => onOpenAudit(latest) : undefined}
      />
      <span
        aria-label={`${streams.length} terminals`}
        className="aglit-terminals-count pointer-events-none absolute right-1.5 top-1.5 z-20 inline-flex h-6 min-w-6 items-center justify-center gap-1 rounded-full bg-slate-950/85 px-2 text-xs font-semibold text-slate-50 shadow ring-1 ring-white/15"
      >
        <SquareTerminal className="h-3.5 w-3.5" aria-hidden="true" />
        {streams.length}
      </span>
      {open && anchor
        ? createPortal(
            <div
              ref={listRef}
              id={listId}
              role="menu"
              aria-label="Terminals in this chat"
              onKeyDown={onListKeyDown}
              data-testid="terminals-group-picker"
              className="fixed z-[1000] max-h-[min(60vh,420px)] overflow-y-auto overscroll-contain rounded-xl border border-white/10 bg-slate-900/95 p-1.5 text-slate-100 shadow-2xl backdrop-blur"
              style={{
                left: anchor.left,
                top: anchor.top,
                bottom: anchor.bottom,
                maxHeight: `min(60vh, 420px, ${Math.round(anchor.maxHeight)}px)`,
                width: Math.min(PICKER_WIDTH, window.innerWidth - VIEWPORT_MARGIN * 2),
              }}
            >
              <div className="px-2.5 pb-1 pt-1.5 text-xs font-medium uppercase tracking-wide text-slate-400">
                Terminals in this chat
              </div>
              {streams.map((stream, index) => {
                const current = stream.streamId === selectedStreamId;
                const age = formatAge(stream, now);
                return (
                  <button
                    key={stream.streamId}
                    type="button"
                    role="menuitem"
                    aria-current={current || undefined}
                    className="flex min-h-11 w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm hover:bg-white/10 focus:bg-white/10 focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
                    onClick={() => {
                      close(false);
                      onSelect(stream);
                    }}
                  >
                    <SquareTerminal className="h-4 w-4 flex-shrink-0 text-emerald-300" aria-hidden="true" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate">{terminalStreamLabel(stream)}</span>
                      <span className="block text-xs text-slate-400">
                        {index === 0 ? 'Newest' : null}
                        {index === 0 && age ? ' · ' : null}
                        {age}
                      </span>
                    </span>
                    {current ? <Check className="h-4 w-4 flex-shrink-0 text-sky-300" aria-label="Open now" /> : null}
                  </button>
                );
              })}
            </div>,
            document.body
          )
        : null}
    </div>
  );
}
