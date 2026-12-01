import type { LiveStream } from '@aglit-ai/types';
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useQuery } from '@tanstack/react-query';
import { runtimeAPI, type SendMessageAttachmentInput } from '../../api/runtime-api';
import { useAttachmentStore } from '../../stores/attachmentStore';
import { useDocumentVisibility } from '../../hooks/useDocumentVisibility';
import { sessionEventsManager } from '../../hooks/internal/sessionEventsManager';
import { getLatestTerminalText, getLatestVisualPath, isTerminalStream } from '../../stores/liveStreamStore';
import { fetchTextWithSignedHeaders, resolveSessionAssetSrc, SecureImage } from '../shared/SecureMedia';
import { appendSessionAssetDeviceScope } from '../shared/secureMediaRouting';
import { SwipeDecision } from '../SwipeDecision';
import { NotificationCardShell } from './NotificationCardShell';
import { buildChatScreenPath } from '../OversightOpenScreen';
import { navigateWithinApp } from '../../utils/appNavigation';

export type ChatScope = { deviceId: string; employeeId: string; sessionId: string };

/** Smoked glass for the pills over the screen. */
export const glassPillClass = 'border border-[var(--aglit-color-border)] bg-[rgb(var(--aglit-color-surface-rgb)/0.85)] text-[var(--aglit-color-text)] backdrop-blur-xl backdrop-saturate-150';

type Screen =
  | { kind: 'terminal'; streamId: string; text: string; label: string }
  | { kind: 'image'; streamId: string; src: string; label: string }
  | { kind: 'none'; label: string };

const scoped = (path: string, scope: ChatScope) => {
  const value = appendSessionAssetDeviceScope(path, { deviceId: scope.deviceId, employeeId: scope.employeeId });
  return resolveSessionAssetSrc([value]) ?? value;
};
const streamTime = (stream: LiveStream) => stream.updatedAt ?? stream.timestamp ?? 0;

function getPreviewAssets(snapshots: Record<string, LiveStream> | undefined, sessionId: string) {
  return Object.entries(snapshots ?? {})
    .filter(([, stream]) => stream && stream.sessionId === sessionId)
    .sort(([, left], [, right]) => streamTime(right) - streamTime(left))
    .flatMap(([streamId, stream]) => {
      const terminal = isTerminalStream(stream);
      const path = terminal ? getLatestTerminalText(stream) : getLatestVisualPath(stream);
      return path ? [{ streamId, path, terminal, label: stream.displayName || stream.appName || 'Screen' }] : [];
    });
}

async function readPreview(assets: ReturnType<typeof getPreviewAssets>, scope: ChatScope, signal: AbortSignal): Promise<Screen> {
  for (const asset of assets) {
    const src = scoped(asset.path, scope);
    if (asset.terminal) {
      const text = await fetchTextWithSignedHeaders(src, signal).catch(() => '');
      if (signal.aborted) break;
      if (text.trim()) return {
        kind: 'terminal', streamId: asset.streamId, text: text.split('\n').slice(-60).join('\n'), label: 'Terminal',
      };
      continue;
    }
    return { kind: 'image', streamId: asset.streamId, src, label: asset.label };
  }
  // No tool preview for this chat: the stage shows the chat's own timeline instead
  // of the computer's desktop, which is usually unrelated to the card.
  return { kind: 'none', label: 'Chat' };
}

function useNotificationChatScreen(scope: ChatScope, enabled: boolean) {
  const { deviceId, employeeId, sessionId } = scope;
  const subscribe = useCallback((onChange: () => void) => {
    if (!enabled) return () => {};
    const unsubscribe = sessionEventsManager.subscribe(changedId => {
      if (changedId === sessionId) onChange();
    });
    const release = sessionEventsManager.retainSession(sessionId, employeeId, { deviceId });
    return () => {
      unsubscribe();
      release();
    };
  }, [deviceId, employeeId, enabled, sessionId]);
  const getSnapshot = useCallback(() => enabled
    ? sessionEventsManager.getScopedLiveStreamSnapshot(sessionId, employeeId, deviceId)
    : undefined, [deviceId, employeeId, enabled, sessionId]);
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, () => undefined);
  const streams = snapshot?.streams;
  const connectionId = snapshot?.connectionId;
  const assets = useMemo(() => getPreviewAssets(streams, sessionId), [sessionId, streams]);
  const scopeKey = JSON.stringify([deviceId, employeeId, sessionId]);
  const screen = useQuery({
    queryKey: ['notification-chat-screen', scopeKey, connectionId, assets],
    queryFn: ({ signal }) => readPreview(assets, scope, signal),
    enabled: enabled && assets.length > 0,
    staleTime: Infinity,
    gcTime: 30_000,
    retry: false,
    placeholderData: (previous, query) => query?.queryKey[1] === scopeKey &&
      query.queryKey[2] === connectionId && previous &&
      previous.kind !== 'none' && assets.some(asset => asset.streamId === previous.streamId) ? previous : undefined,
  });
  return assets.length > 0 ? screen.data : undefined;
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
  showUnsafeWarning: false, layout: 'default', voiceAvailable: false, voiceModeActiveOverride: false,
  showEnqueueButtonOverride: false,
} as const;

const cardDrafts = new Map<string, string>();
/** A card's typed text, kept outside the card so a refresh that re-renders or reorders the queue never clears it. */
export function useCardDraft(key: string) {
  const [value, setValue] = useState(() => cardDrafts.get(key) ?? '');
  const set = useCallback((next: string) => {
    if (next) cardDrafts.set(key, next); else cardDrafts.delete(key);
    setValue(next);
  }, [key]);
  return [value, set] as const;
}
/** Drops a draft once what it said was delivered (a failed send keeps it for the card's return). */
export const clearCardDraft = (key: string) => { cardDrafts.delete(key); };

/** Wraps the input in the console chat's theme so it looks exactly like the chat's own input. */
export const notificationComposerClass = 'aglit-remote-chat-light-theme aglit-notification-composer !rounded-none !bg-transparent';

/** The employee's full message on a card, rendered like the chat; long ones scroll inside the card. */
export const notificationMessageClass =
  'break-words text-sm leading-6 text-[var(--aglit-color-text)]';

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
/** What the dialog puts around every card: anything above it and the card's header. */
export type StageChrome = { top?: ReactNode; header?: ReactNode; onOpenScreen?: () => void };

export type StageSwipe = {
  onApprove: () => void; onReject: () => void; disabled?: boolean; approveLabel?: string; rejectLabel?: string;
};

export function ChatScreenStage({ scope, top, card, swipe, onOpenScreen, background, cardOnly, className = '' }: {
  scope: ChatScope;
  /** No screen above the card: questions and replies are about the conversation. */
  cardOnly?: boolean;
  /** Shown behind the card instead of the chat's screen (e.g. the proof under review). */
  background?: (insets: { bottom: number }) => ReactNode;
  /** Tapping the screen behind the card opens the live stream full screen; this runs first (e.g. closes the dialog). */
  onOpenScreen?: () => void;
  /** Swipe the card right/left as a shortcut for its primary decision. */
  swipe?: StageSwipe;
  employeeName?: string;
  top?: ReactNode;
  /** A render function places the screen preview inside the card. */
  card: ReactNode | ((preview: ReactNode) => ReactNode);
  className?: string;
}) {
  const visible = useDocumentVisibility();
  const data = useNotificationChatScreen(scope, visible && !background && !cardOnly);
  const screenHref = buildChatScreenPath(scope);
  const cardBox = useRef<HTMLDivElement>(null);
  // Leave the preview out when no screen or proof is available.
  const [failedSrc, setFailedSrc] = useState<string>();
  const hidePreview = cardOnly || !background && (!data || data.kind === 'none' || (data.kind === 'image' && failedSrc === data.src));
  // The preview is context for the card, so it stays quiet until the person
  // reaches for it (hover, touch or focus); the card reads first.
  const [engaged, setEngaged] = useState(false);
  const engage = () => setEngaged(true);
  const inlinePreview = typeof card === 'function';
  const preview = !hidePreview && <div onPointerDown={engage} onTouchStart={engage} onFocus={engage}
      className={`relative isolate h-[clamp(7rem,24dvh,14rem)] overflow-hidden rounded-2xl border border-[var(--aglit-line-soft)] bg-[var(--aglit-color-raised)] transition-[opacity,filter] duration-200 ${inlinePreview ? 'mt-3' : ''} ${engaged ? '' : 'opacity-50 saturate-50 hover:opacity-100 hover:saturate-100'}`}>
      {background ? <div className="absolute inset-0">{background({ bottom: 12 })}</div>
      : <a href={screenHref} data-managed-chat-link aria-label="Open the live screen" title="Open the live screen"
        className="absolute inset-0 block cursor-pointer"
        onClick={event => {
          if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
          event.preventDefault();
          onOpenScreen?.();
          if (!navigateWithinApp(screenHref)) window.location.assign(screenHref);
        }}>
        {data?.kind === 'terminal' ? <pre className="h-full overflow-hidden whitespace-pre-wrap break-all bg-[#111214] px-3 py-3 font-mono text-[11px] leading-5 text-neutral-300 [display:flex] [flex-direction:column] [justify-content:flex-end]">{data.text}</pre>
          : data?.kind === 'image' ? <SecureImage src={data.src} alt="" className="h-full w-full object-cover object-top" loading="eager"
            errorFallback={<ScreenFailed onFail={() => setFailedSrc(data.src)} />} />
            : null}
      </a>}
    </div>;
  const cardContent = inlinePreview ? card(preview) : card;

  return <div className={`flex flex-col gap-2 ${className}`}>
    {top && <div className="relative flex min-h-9 items-center justify-end gap-2">{top}</div>}
    {!inlinePreview && preview}
    <div ref={cardBox}>
      {swipe ? <SwipeDecision {...swipe} disabled={swipe.disabled} className="rounded-[1.4rem]" surfaceClassName="" showHint={false}>
        <CardSurface>{cardContent}</CardSurface>
      </SwipeDecision> : <CardSurface>{cardContent}</CardSurface>}
    </div>
  </div>;
}

/** Reports a screenshot that could not load, so the card stands alone instead. */
function ScreenFailed({ onFail }: { onFail: () => void }) {
  useEffect(() => { onFail(); }, [onFail]);
  return null;
}

function CardSurface({ children }: { children: ReactNode }) {
  return <NotificationCardShell>
    {children}
  </NotificationCardShell>;
}
