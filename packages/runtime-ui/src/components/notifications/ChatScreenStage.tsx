import type { LiveStream } from '@aglit-ai/types';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ChevronDown, ChevronUp } from 'lucide-react';
import { runtimeAPI, type SendMessageAttachmentInput } from '../../api/runtime-api';
import { useAttachmentStore } from '../../stores/attachmentStore';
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

/** The chat's most recent tool preview: its newest stream snapshot, else none. */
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
  // No tool preview for this chat: the stage shows the chat's own timeline instead
  // of the computer's desktop, which is usually unrelated to the card.
  return { kind: 'none', label: 'Chat' };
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

/** Props every Notifications card gives the shared chat input: files and camera, no queue, voice or screen capture. */
export const notificationComposerProps = {
  showUnsafeWarning: false, layout: 'inline', voiceAvailable: false, voiceModeActiveOverride: false,
  showEnqueueButtonOverride: false, awaitingSuggestedReply: true,
  allowAppCapture: false, allowAudioCapture: false, allowVideoCapture: false, allowSketchCapture: false,
} as const;

/** The chat input's attached files, ready to send; `clear` removes them once sent. */
export async function readComposerAttachments(key: string) {
  const store = useAttachmentStore.getState();
  const pending = store.getPendingAttachments(key);
  const attachments: SendMessageAttachmentInput[] = await Promise.all(pending.map(async item => ({
    name: item.name || item.file.name || 'attachment',
    mimeType: item.mimeType || item.file.type || 'application/octet-stream',
    size: item.size ?? item.file.size,
    base64: await store.readAttachmentAsBase64(item.file),
  })));
  return { attachments, clear: () => store.consumePendingAttachments(key, pending) };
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
  const cardBox = useRef<HTMLDivElement>(null);
  // The arrow above the card shows the chat's own timeline over the screen for a
  // quick audit; it is read the first time it is opened.
  const [showChat, setShowChat] = useState(false);
  const [chatOpened, setChatOpened] = useState(false);
  const toggleChat = () => { setChatOpened(true); setShowChat(value => !value); };
  // Scrolling up over the screen (wheel, trackpad or a downward swipe) opens the
  // chat at its latest message, where scrolling continues up through it.
  const touchY = useRef<number | null>(null);
  const openChat = () => { setChatOpened(true); setShowChat(true); };
  // With no screen to show (none recorded, or it could not load), the chat itself is
  // the background instead of an empty dark panel.
  const [failedSrc, setFailedSrc] = useState<string>();
  const noScreen = chatOnly || !background && (data?.kind === 'none' || (data?.kind === 'image' && failedSrc === data.src) || (!data && screen.isError));
  const chatShown = showChat || noScreen;
  // With neither a screen nor a readable chat, the card stands alone.
  const [chatFailed, setChatFailed] = useState(false);
  const hidePreview = noScreen && chatFailed;
  // The preview is context for the card, so it stays quiet until the person
  // reaches for it (hover, scroll, touch or focus); the card reads first.
  const [engaged, setEngaged] = useState(false);
  const engage = () => setEngaged(true);
  return <div className={`flex flex-col gap-2 ${className}`}>
    <div className="relative flex min-h-9 items-center justify-end gap-2">
      {notice && <div role="status" className="mr-auto min-w-0 truncate text-xs font-medium text-[var(--aglit-color-secondary)]">{notice}</div>}
      {top}
    </div>
    {/* The screen, chat or proof, contained above the card. */}
    {!hidePreview && <div onPointerDown={engage} onWheel={engage} onTouchStart={engage} onFocus={engage}
      className={`relative isolate h-[clamp(7rem,24dvh,14rem)] overflow-hidden rounded-2xl border border-[var(--aglit-line-soft)] bg-[var(--aglit-color-raised)] transition-[opacity,filter] duration-200 ${engaged || showChat ? '' : 'opacity-50 saturate-50 hover:opacity-100 hover:saturate-100'}`}>
      {background ? <div className="absolute inset-0">{background({ bottom: 12 })}</div>
      : <a href={screenHref} data-managed-chat-link aria-label="Open the live screen" title="Open the live screen"
        className="absolute inset-0 block cursor-pointer"
        onWheel={event => { if (event.deltaY < -2) openChat(); }}
        onTouchStart={event => { touchY.current = event.touches[0]?.clientY ?? null; }}
        onTouchMove={event => {
          const y = event.touches[0]?.clientY;
          if (y !== undefined && touchY.current !== null && y - touchY.current > 24) { touchY.current = null; openChat(); }
        }}
        onClick={event => {
          if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
          event.preventDefault();
          onOpenScreen?.();
          if (!navigateWithinApp(screenHref)) window.location.assign(screenHref);
        }}>
        {data?.kind === 'terminal' ? <pre className="h-full overflow-hidden whitespace-pre-wrap break-all bg-[#111214] px-3 pb-12 pt-3 font-mono text-[11px] leading-5 text-neutral-300 [display:flex] [flex-direction:column] [justify-content:flex-end]">{data.text}</pre>
          : data?.kind === 'image' ? <SecureImage src={data.src} alt="" className="h-full w-full object-cover object-top" loading="eager"
            errorFallback={<ScreenFailed onFail={() => setFailedSrc(data.src)} />} />
            : <div className="h-full w-full" />}
      </a>}
      {(chatOpened || noScreen) && <section aria-label="Chat timeline" hidden={!chatShown} className="absolute inset-0 z-[5]">
        <ChatTimelinePane scope={scope} active topInset={4} bottomInset={noScreen ? 4 : 48} onUnavailable={() => setChatFailed(true)} />
      </section>}
      {!noScreen && <button type="button" onClick={toggleChat} aria-expanded={showChat}
        aria-label={showChat ? 'Back to the screen' : 'Show the chat'}
        className={`absolute bottom-2 left-1/2 z-10 inline-flex min-h-8 -translate-x-1/2 items-center rounded-full text-xs font-medium ${showChat ? 'size-8 justify-center' : 'gap-1 px-3'} ${glassPillClass}`}>
        {showChat ? <ChevronDown size={15} aria-hidden="true" /> : <><ChevronUp size={13} aria-hidden="true" /> Chat</>}
      </button>}
    </div>}
    <div ref={cardBox}>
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
