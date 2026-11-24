import type { LiveStream } from '@aglit-ai/types';
import { type ReactNode, useEffect, useRef, useState } from 'react';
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
export function GlassComposer({ value, onChange, onSubmit, placeholder, disabled, busy, label, emptySubmitLabel }: {
  value: string; onChange: (value: string) => void; onSubmit: () => void;
  placeholder: string; disabled?: boolean; busy?: boolean; label: string;
  /** When set, sending with an empty box is allowed and does this (e.g. Continue). */
  emptySubmitLabel?: string;
}) {
  const empty = !value.trim();
  return <form data-swipe-ignore className="aglit-glass-inset flex items-center gap-2 rounded-full py-1 pl-4 pr-1"
    onSubmit={event => { event.preventDefault(); if ((!empty || emptySubmitLabel) && !disabled) onSubmit(); }}>
    <input value={value} disabled={disabled} aria-label={label} placeholder={placeholder} maxLength={4000}
      enterKeyHint="send" onChange={event => onChange(event.target.value)}
      className="min-w-0 flex-1 bg-transparent py-1.5 text-base text-[var(--aglit-color-text)] placeholder:text-[var(--aglit-color-secondary)] focus:outline-none sm:text-sm" />
    <button type="submit" aria-label={empty && emptySubmitLabel ? emptySubmitLabel : 'Send'} title={empty && emptySubmitLabel ? emptySubmitLabel : undefined}
      disabled={disabled || (empty && !emptySubmitLabel)}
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

export function ChatScreenStage({ scope, top, card, notice, swipe, onOpenScreen, background, chatOnly, className = '' }: {
  scope: ChatScope;
  /** Show the chat behind the card instead of a screen (questions and replies are about the conversation). */
  chatOnly?: boolean;
  /** Shown behind the card instead of the chat's screen (e.g. the proof under review). */
  background?: (insets: { bottom: number }) => ReactNode;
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
    enabled: !background && !chatOnly,
    refetchInterval: visible ? REFRESH_MS : false,
    staleTime: REFRESH_MS, retry: false,
    placeholderData: previous => previous,
  });
  const data = screen.data;
  const screenHref = buildChatScreenPath(scope);
  // The terminal's last lines sit just above the card instead of behind it.
  const cardBox = useRef<HTMLDivElement>(null);
  const [cardHeight, setCardHeight] = useState(0);
  const [stageHeight, setStageHeight] = useState(0);
  useEffect(() => {
    const element = cardBox.current;
    if (!element || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      setCardHeight(element.offsetHeight);
      setStageHeight(element.parentElement?.clientHeight ?? 0);
    });
    observer.observe(element);
    if (element.parentElement) observer.observe(element.parentElement);
    return () => observer.disconnect();
  }, []);
  // The arrow above the card shows the chat's own timeline over the screen for a
  // quick audit; it is read the first time it is opened.
  const [showChat, setShowChat] = useState(false);
  const [chatOpened, setChatOpened] = useState(false);
  const toggleChat = () => { setChatOpened(true); setShowChat(value => !value); };
  // With no screen to show (none recorded, or it could not load), the chat itself is
  // the background instead of an empty dark panel.
  const [failedSrc, setFailedSrc] = useState<string>();
  const noScreen = chatOnly || !background && (data?.kind === 'none' || (data?.kind === 'image' && failedSrc === data.src) || (!data && screen.isError));
  // A tall card leaves no room for the arrow under the pager; the card is then most of the view anyway.
  const arrowFits = !stageHeight || cardHeight + 20 + 36 <= stageHeight - 56;
  const chatShown = (showChat && arrowFits) || noScreen;
  return <div className={`relative isolate h-[min(46rem,calc(100dvh-12.75rem))] min-h-[26rem] overflow-hidden rounded-2xl bg-[var(--aglit-color-surface)] ${className}`}>
    {background ? <div className="absolute inset-0">{background({ bottom: cardHeight + 64 })}</div>
    : <a href={screenHref} data-managed-chat-link aria-label="Open the live screen" title="Open the live screen"
      className="absolute inset-0 block cursor-pointer"
      onClick={event => {
        if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
        event.preventDefault();
        onOpenScreen?.();
        if (!navigateWithinApp(screenHref)) window.location.assign(screenHref);
      }}>
      {data?.kind === 'terminal' ? <pre style={{ paddingBottom: cardHeight + 20 }} className="h-full overflow-hidden whitespace-pre-wrap break-all bg-[#111214] px-4 pt-16 font-mono text-[11px] leading-5 text-neutral-300 [display:flex] [flex-direction:column] [justify-content:flex-end]">{data.text}</pre>
        : data?.kind === 'image' ? <SecureImage src={data.src} alt="" className="h-full w-full object-cover object-top" loading="eager"
          errorFallback={<ScreenFailed onFail={() => setFailedSrc(data.src)} />} />
          : <div className="h-full w-full" />}
    </a>}
    {(chatOpened || noScreen) && <section aria-label="Chat timeline" hidden={!chatShown} className="absolute inset-0 z-[5]">
      <ChatTimelinePane scope={scope} active topInset={56} bottomInset={cardHeight + 60} />
    </section>}
    <div className="pointer-events-none absolute inset-x-0 top-0 z-10 flex items-center justify-end gap-2 p-3">
      <div className="pointer-events-auto">{top}</div>
    </div>
    {notice && <div role="status" className={`pointer-events-none absolute left-1/2 top-16 z-10 max-w-[90%] -translate-x-1/2 rounded-full px-3 py-1.5 text-center text-xs font-medium ${glassPillClass}`}>{notice}</div>}
    {!noScreen && arrowFits && <button type="button" onClick={toggleChat} aria-expanded={showChat}
      aria-label={showChat ? 'Back to the screen' : 'Show the chat'} style={{ bottom: cardHeight + 20 }}
      className={`absolute left-1/2 z-10 inline-flex min-h-9 -translate-x-1/2 items-center rounded-full text-xs font-medium ${showChat ? 'size-9 justify-center' : 'gap-1 px-3.5'} ${glassPillClass}`}>
      {showChat ? <ChevronDown size={16} aria-hidden="true" /> : <><ChevronUp size={14} aria-hidden="true" /> Chat</>}
    </button>}
    <div ref={cardBox} className="absolute inset-x-3 bottom-3 z-10">
      {swipe ? <SwipeDecision {...swipe} disabled={swipe.disabled} className="rounded-[1.4rem]" surfaceClassName="" showHint={false}>
        <CardSurface>{card}</CardSurface>
      </SwipeDecision> : <CardSurface>{card}</CardSurface>}
    </div>
  </div>;
}

/** Reports a screenshot that could not load, so the stage shows the chat instead. */
function ScreenFailed({ onFail }: { onFail: () => void }) {
  useEffect(() => { onFail(); }, [onFail]);
  return null;
}

function CardSurface({ children }: { children: ReactNode }) {
  return <LiquidGlass className="aglit-card-enter max-h-[min(70vh,34rem)] space-y-3 overflow-y-auto overscroll-contain rounded-[1.4rem] p-4">
    {children}
  </LiquidGlass>;
}
