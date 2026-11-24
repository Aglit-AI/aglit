import type { LiveStream } from '@aglit-ai/types';
import { type CSSProperties, type ReactNode, useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Send } from 'lucide-react';
import { runtimeAPI } from '../../api/runtime-api';
import { useDocumentVisibility } from '../../hooks/useDocumentVisibility';
import { getLatestTerminalText, getLatestVisualPath, isTerminalStream } from '../../stores/liveStreamStore';
import { fetchTextWithSignedHeaders, resolveSessionAssetSrc, SecureImage } from '../shared/SecureMedia';
import { appendSessionAssetDeviceScope } from '../shared/secureMediaRouting';
import { SwipeDecision } from '../SwipeDecision';

export type ChatScope = { deviceId: string; employeeId: string; sessionId: string };

/** Frosted surfaces over a live screen. Light glass keeps the app's existing controls readable. */
export const glassCardClass =
  'border border-white/70 bg-white/[0.86] text-neutral-950 shadow-[0_10px_40px_rgba(0,0,0,0.22)] backdrop-blur-2xl backdrop-saturate-150';
export const glassPillClass = 'border border-white/25 bg-black/45 text-white backdrop-blur-xl';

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
  return <form data-swipe-ignore className="flex items-center gap-2 rounded-full border border-neutral-200 bg-white/80 py-1 pl-4 pr-1"
    onSubmit={event => { event.preventDefault(); if (value.trim() && !disabled) onSubmit(); }}>
    <input value={value} disabled={disabled} aria-label={label} placeholder={placeholder} maxLength={4000}
      enterKeyHint="send" onChange={event => onChange(event.target.value)}
      className="min-w-0 flex-1 bg-transparent py-1.5 text-base text-neutral-950 placeholder:text-neutral-500 focus:outline-none sm:text-sm" />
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
export type StageChrome = { top?: ReactNode; header?: ReactNode; notice?: ReactNode };

export type StageSwipe = {
  onApprove: () => void; onReject: () => void; disabled?: boolean; approveLabel?: string; rejectLabel?: string;
};

export function ChatScreenStage({ scope, employeeName, top, card, notice, swipe, className = '' }: {
  scope: ChatScope;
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
  return <div className={`relative isolate h-[min(46rem,calc(100dvh-10.5rem))] min-h-[32rem] overflow-hidden rounded-2xl bg-neutral-900 ${className}`}>
    <div aria-hidden="true" className="absolute inset-0">
      {data?.kind === 'terminal' ? <pre style={{ paddingBottom: cardHeight + 20 }} className="h-full overflow-hidden whitespace-pre-wrap break-all bg-[#111214] px-4 pt-16 font-mono text-[11px] leading-5 text-neutral-300 [display:flex] [flex-direction:column] [justify-content:flex-end]">{data.text}</pre>
        : data?.kind === 'image' ? <SecureImage src={data.src} alt="" className="h-full w-full object-cover object-top" loading="eager" />
          : <div className="h-full w-full bg-gradient-to-b from-neutral-800 to-neutral-900" />}
    </div>
    <div className="pointer-events-none absolute inset-x-0 top-0 h-24 bg-gradient-to-b from-black/35 to-transparent" />
    <div className="absolute inset-x-0 top-0 z-10 flex items-center justify-between gap-2 p-3">
      <span className={`inline-flex min-w-0 items-center gap-1.5 rounded-full px-3 py-1.5 text-[11px] font-medium ${glassPillClass}`}>
        <span className={`size-1.5 shrink-0 rounded-full ${screen.isError ? 'bg-neutral-400' : 'animate-pulse bg-red-500'}`} />
        <span className="truncate">{[employeeName, data?.label].filter(Boolean).join(' · ') || 'Screen'}</span>
      </span>
      {top}
    </div>
    {notice && <div role="status" className={`absolute left-1/2 top-16 z-10 max-w-[90%] -translate-x-1/2 rounded-full px-3 py-1.5 text-center text-xs font-medium ${glassPillClass}`}>{notice}</div>}
    <div ref={cardBox} className="absolute inset-x-3 bottom-3 z-10">
      {swipe ? <SwipeDecision {...swipe} disabled={swipe.disabled} className="rounded-[1.4rem]" surfaceClassName="" showHint={false}>
        <CardSurface>{card}</CardSurface>
      </SwipeDecision> : <CardSurface>{card}</CardSurface>}
    </div>
  </div>;
}

// The glass card stays light over any screen, so the app's controls inside it keep
// their light-theme colours even when the rest of the app is dark.
const LIGHT_TOKENS = {
  colorScheme: 'light',
  '--aglit-color-surface': '#ffffff', '--aglit-color-surface-rgb': '255 255 255',
  '--aglit-color-raised': '#f5f5f5', '--aglit-color-raised-rgb': '245 245 245',
  '--aglit-color-text': '#171717', '--aglit-color-text-rgb': '23 23 23',
  '--aglit-color-secondary': '#525252', '--aglit-color-border': '#d4d4d4',
  '--aglit-color-primary': '#171717', '--aglit-color-on-primary': '#ffffff',
  '--aglit-color-link': '#075985', '--aglit-color-focus': '#171717',
  '--aglit-color-success': '#166534', '--aglit-color-success-surface': '#dcfce7', '--aglit-color-on-success': '#ffffff',
  '--aglit-color-warning': '#854d0e', '--aglit-color-danger': '#991b1b', '--aglit-color-info': '#075985',
  '--aglit-color-accent': '#2563eb', '--aglit-color-on-accent': '#ffffff',
  '--aglit-color-accent-surface': '#e8f0fd', '--aglit-color-accent-border': '#bdcfee',
  '--aglit-color-code': '#f5f5f5', '--aglit-color-on-code': '#29292e',
} as CSSProperties;

function CardSurface({ children }: { children: ReactNode }) {
  return <section style={LIGHT_TOKENS} className={`max-h-[min(70vh,34rem)] space-y-3 overflow-y-auto overscroll-contain rounded-[1.4rem] p-4 ${glassCardClass}`}>
    {children}
  </section>;
}
