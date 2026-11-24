import type { LiveStream } from '@aglit-ai/types';
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ChevronDown, ChevronUp, Send } from 'lucide-react';
import { runtimeAPI } from '../../api/runtime-api';
import { useDocumentVisibility } from '../../hooks/useDocumentVisibility';
import { getLatestTerminalText, getLatestVisualPath, isTerminalStream } from '../../stores/liveStreamStore';
import { fetchTextWithSignedHeaders, resolveSessionAssetSrc, SecureImage } from '../shared/SecureMedia';
import { appendSessionAssetDeviceScope } from '../shared/secureMediaRouting';
import { SwipeDecision } from '../SwipeDecision';
import { LiquidGlass } from '../glass/LiquidGlass';
import { buildChatScreenPath } from '../OversightOpenScreen';
import { navigateWithinApp } from '../../utils/appNavigation';
import { ChatTimelinePane } from './ChatTimelinePane';

export type ChatScope = { deviceId: string; employeeId: string; sessionId: string };

/** Smoked glass for the pills over the screen. */
export const glassPillClass = 'border border-white/25 bg-black/45 text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.22)] backdrop-blur-xl backdrop-saturate-150';

type Screen =
  | { kind: 'terminal'; text: string; label: string }
  | { kind: 'image'; src: string; label: string }
  | { kind: 'none'; label: string };

const REFRESH_MS = 5_000;
const scoped = (path: string, scope: ChatScope) => {
  const value = appendSessionAssetDeviceScope(path, { deviceId: scope.deviceId, employeeId: scope.employeeId });
  return resolveSessionAssetSrc([value]) ?? value;
};
const streamTime = (stream: LiveStream) => stream.updatedAt ?? stream.timestamp ?? 0;

/** The chat's most recent screen: its newest stream snapshot, else the computer's cached desktop. */
async function readChatScreen(scope: ChatScope, signal: AbortSignal): Promise<Screen> {
  const response = await runtimeAPI.instance.getChat(scope.sessionId, scope.employeeId,
    { includeMessages: false, includeToolExecutions: false }, scope.deviceId,
    { signal, timeoutMs: 8_000, silentReconnect: true });
  const snapshots = Object.values(response.conversation?.liveStreamSnapshots ?? {})
    .filter(stream => stream && stream.sessionId === scope.sessionId)
    .sort((left, right) => streamTime(right) - streamTime(left));
  for (const stream of snapshots) {
    const label = stream.displayName || stream.appName || 'Screen';
    if (isTerminalStream(stream)) {
      const path = getLatestTerminalText(stream);
      if (!path) continue;
      const text = await fetchTextWithSignedHeaders(scoped(path, scope), signal).catch(() => '');
      if (text.trim()) return { kind: 'terminal', text: text.split('\n').slice(-60).join('\n'), label: 'Terminal' };
      continue;
    }
    const path = getLatestVisualPath(stream);
    if (path) return { kind: 'image', src: scoped(path, scope), label };
  }
  const desktop = '/session-assets/sessions/device-latest-frame/desktop/latest.png?' +
    new URLSearchParams({ deviceId: scope.deviceId, captureMode: 'cached' }).toString();
  return { kind: 'image', src: scoped(desktop, scope), label: 'Desktop' };
}

/** Runs before an action so two people do not act on the same card twice. */
export async function readChatActivity(scope: ChatScope, signal?: AbortSignal): Promise<string> {
  const response = await runtimeAPI.instance.getChat(scope.sessionId, scope.employeeId,
    { includeMessages: false, includeToolExecutions: false }, scope.deviceId,
    { signal, timeoutMs: 8_000, revalidateAuthorization: true });
  const chat = response.conversation;
  if (response.success === false || !chat || chat.id !== scope.sessionId) throw new Error('The chat could not be checked.');
  const value = chat.lastActivity;
  return value instanceof Date ? value.toISOString() : String(value ?? '');
}

/** A glass input with a send button, for a quick instruction to the employee. */
export function GlassComposer({ value, onChange, onSubmit, placeholder, disabled, busy, label }: {
  value: string; onChange: (value: string) => void; onSubmit: () => void;
  placeholder: string; disabled?: boolean; busy?: boolean; label: string;
}) {
  return <form data-swipe-ignore className="aglit-glass-inset flex items-center gap-2 rounded-full py-1 pl-4 pr-1"
    onSubmit={event => { event.preventDefault(); if (value.trim() && !disabled) onSubmit(); }}>
    <input value={value} disabled={disabled} aria-label={label} placeholder={placeholder} maxLength={4000}
      enterKeyHint="send" onChange={event => onChange(event.target.value)}
      className="min-w-0 flex-1 bg-transparent py-1.5 text-base text-[var(--aglit-color-text)] placeholder:text-[var(--aglit-color-secondary)] focus:outline-none sm:text-sm" />
    <button type="submit" aria-label="Send" disabled={disabled || !value.trim()}
      className="inline-flex size-9 shrink-0 items-center justify-center rounded-full bg-neutral-950 text-white disabled:opacity-30">
      {busy ? <span className="size-3.5 animate-spin rounded-full border-2 border-white/40 border-t-white" /> : <Send size={15} aria-hidden="true" />}
    </button>
  </form>;
}

/**
 * The employee's live screen with a glass card on top: the shared layout for every
 * Notifications card on web and in the phone app's WebView. Taking over hides the
 * card; the full interactive viewer (with its shared-control arbitration) is opened
 * by the caller.
 */
/** What the dialog puts around every card: the pager, the card's header and a passing notice. */
export type StageChrome = { top?: ReactNode; header?: ReactNode; notice?: ReactNode; onOpenScreen?: () => void };

export type StageSwipe = {
  onApprove: () => void; onReject: () => void; disabled?: boolean; approveLabel?: string; rejectLabel?: string;
};

export function ChatScreenStage({ scope, top, card, notice, swipe, onOpenScreen, className = '' }: {
  scope: ChatScope;
  /** Tapping the screen behind the card opens the live stream full screen; this runs first (e.g. closes the dialog). */
  onOpenScreen?: () => void;
  /** Swipe the card right/left as a shortcut for its primary decision. */
  swipe?: StageSwipe;
  employeeName?: string;
  top?: ReactNode;
  card: ReactNode;
  notice?: ReactNode;
  className?: string;
}) {
  const visible = useDocumentVisibility();
  const screen = useQuery({
    queryKey: ['notification-chat-screen', scope.deviceId, scope.employeeId, scope.sessionId],
    queryFn: ({ signal }) => readChatScreen(scope, signal),
    refetchInterval: visible ? REFRESH_MS : false,
    staleTime: REFRESH_MS, retry: false,
    placeholderData: previous => previous,
  });
  const data = screen.data;
  const screenHref = buildChatScreenPath(scope);
  // The terminal's last lines sit just above the card instead of behind it.
  const cardBox = useRef<HTMLDivElement>(null);
  const [cardHeight, setCardHeight] = useState(0);
  useEffect(() => {
    const element = cardBox.current;
    if (!element || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => setCardHeight(element.offsetHeight));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  // Two panes that snap: the screen (shown first) and, above it, the chat's own
  // timeline for a quick audit. The timeline is read once the person scrolls up.
  const scroller = useRef<HTMLDivElement>(null);
  const [timelineSeen, setTimelineSeen] = useState(false);
  const [onTimeline, setOnTimeline] = useState(false);
  useLayoutEffect(() => {
    const element = scroller.current;
    if (element) element.scrollTop = element.scrollHeight;
  }, []);
  const onScroll = () => {
    const element = scroller.current;
    if (!element) return;
    setOnTimeline(element.scrollTop < element.clientHeight / 2);
    if (element.scrollTop < element.clientHeight - 8) setTimelineSeen(true);
  };
  const togglePane = () => {
    const element = scroller.current;
    if (!element) return;
    setTimelineSeen(true);
    element.scrollTo({ top: onTimeline ? element.scrollHeight : 0, behavior: 'smooth' });
  };
  return <div className={`relative isolate h-[min(46rem,calc(100dvh-10.5rem))] min-h-[32rem] overflow-hidden rounded-2xl bg-neutral-900 ${className}`}>
    <div ref={scroller} onScroll={onScroll}
      className="absolute inset-0 snap-y snap-mandatory overflow-y-auto overscroll-contain [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
    <section aria-label="Chat timeline" className="h-full snap-start">
      <ChatTimelinePane scope={scope} active={timelineSeen} topInset={56} bottomInset={cardHeight + 16} />
    </section>
    <a href={screenHref} data-managed-chat-link aria-label="Open the live screen" title="Open the live screen"
      className="relative block h-full snap-start cursor-pointer"
      onClick={event => {
        if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
        event.preventDefault();
        onOpenScreen?.();
        if (!navigateWithinApp(screenHref)) window.location.assign(screenHref);
      }}>
      {data?.kind === 'terminal' ? <pre style={{ paddingBottom: cardHeight + 20 }} className="h-full overflow-hidden whitespace-pre-wrap break-all bg-[#111214] px-4 pt-16 font-mono text-[11px] leading-5 text-neutral-300 [display:flex] [flex-direction:column] [justify-content:flex-end]">{data.text}</pre>
        : data?.kind === 'image' ? <SecureImage src={data.src} alt="" className="h-full w-full object-cover object-top" loading="eager"
          errorFallback={<div className="h-full w-full bg-gradient-to-b from-neutral-800 to-neutral-900" />} />
          : <div className="h-full w-full bg-gradient-to-b from-neutral-800 to-neutral-900" />}
    </a>
    </div>
    <div className="pointer-events-none absolute inset-x-0 top-0 h-24 bg-gradient-to-b from-black/35 to-transparent" />
    <div className="pointer-events-none absolute inset-x-0 top-0 z-10 flex items-center justify-end gap-2 p-3">
      <button type="button" onClick={togglePane} aria-label={onTimeline ? 'Show the screen' : 'Show the chat'}
        className={`pointer-events-auto mr-auto inline-flex min-h-9 items-center gap-1 rounded-full px-3 text-xs font-medium ${glassPillClass}`}>
        {onTimeline ? <><ChevronDown size={13} aria-hidden="true" /> Screen</> : <><ChevronUp size={13} aria-hidden="true" /> Chat</>}
      </button>
      <div className="pointer-events-auto">{top}</div>
    </div>
    {notice && <div role="status" className={`pointer-events-none absolute left-1/2 top-16 z-10 max-w-[90%] -translate-x-1/2 rounded-full px-3 py-1.5 text-center text-xs font-medium ${glassPillClass}`}>{notice}</div>}
    <div ref={cardBox} className="absolute inset-x-3 bottom-3 z-10">
      {swipe ? <SwipeDecision {...swipe} disabled={swipe.disabled} className="rounded-[1.4rem]" surfaceClassName="" showHint={false}>
        <CardSurface>{card}</CardSurface>
      </SwipeDecision> : <CardSurface>{card}</CardSurface>}
    </div>
  </div>;
}

function CardSurface({ children }: { children: ReactNode }) {
  return <LiquidGlass className="aglit-card-enter max-h-[min(70vh,34rem)] space-y-3 overflow-y-auto overscroll-contain rounded-[1.4rem] p-4">
    {children}
  </LiquidGlass>;
}
