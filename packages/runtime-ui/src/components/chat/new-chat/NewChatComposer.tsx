import { useRealtimeVoiceTranscription } from '@/hooks/useRealtimeVoiceTranscription';
import { reportStartupTiming } from '../../../utils/startupTiming';
import { useToast } from '@/hooks/useToast';
import { normalizePendingAttachments, useAttachmentStore } from '@/stores/attachmentStore';

import React from 'react';
import { flushSync } from 'react-dom';

import { Send } from 'lucide-react';

import { PastedContentInput } from '../PastedContentInput';
import { ChatAttachmentControls } from '../shared/ChatAttachmentControls';
import {
  buildAttachmentFromFile,
  dataTransferHasFiles,
  formatFileSize,
  getFilesFromFileList,
  resolveAttachmentPreview,
} from '../shared/chatInputAttachmentUtils';
import { useMobileChatViewport } from '../shared/useMobileChatViewport';
import { VoiceWaveButton } from '../voice/VoiceWaveButton';
import { NewChatAttachmentChip } from './NewChatAttachmentChip';
import { shouldShowNewChatSpeakAction } from './newChatComposerState';
import { isElectronDesktopContext } from '../../../config/app-execution-context';
import { isMobileNativeRuntimeView } from '../../../api/private-native-runtime';

interface NewChatComposerProps {
  agentId: string;
  agentDisplayName: string;
  placeholderText?: string;
  attachmentSessionId: string;
  attachmentStorageKey: string;
  draft: string;
  onDraftChange: (value: string) => void;
  onSubmit: (draftOverride?: string) => void;
  onStartVoice: (transcript: string) => void;
  launchingText: boolean;
  launchingVoice: boolean;
  initializingSession: boolean;
  connectionPending?: boolean;
  activeSessionLaunch?: boolean;
  canSend: boolean;
  voiceAvailable?: boolean;
  autoFocus?: boolean;
}

export const NewChatComposer = React.memo(function NewChatComposer({
  agentId,
  agentDisplayName,
  placeholderText,
  attachmentSessionId,
  attachmentStorageKey,
  draft,
  onDraftChange,
  onSubmit,
  onStartVoice,
  launchingText,
  launchingVoice,
  initializingSession,
  connectionPending = false,
  activeSessionLaunch = false,
  canSend,
  voiceAvailable = false,
  autoFocus = false,
}: NewChatComposerProps) {
  useMobileChatViewport();
  React.useEffect(() => { reportStartupTiming('Mini computer composer mounted'); }, []);
  const inputRef = React.useRef<HTMLDivElement | null>(null);
  const isSubmitAwaitingDraftClearRef = React.useRef(false);
  const { error: showError } = useToast();
  const [listening, setListening] = React.useState(false);
  const [startupPending, setStartupPending] = React.useState(false);
  const startupPendingRef = React.useRef(false);
  const captureGenerationRef = React.useRef(0);
  const acceptingTranscriptRef = React.useRef(false);
  const recorder: ReturnType<typeof useRealtimeVoiceTranscription> = useRealtimeVoiceTranscription({
    agentId,
    agentName: agentDisplayName,
    onTranscription: text => {
      const transcript = text.trim();
      // A recognizer can finalize silence as punctuation (for example "-").
      // Keep listening until it recognizes speech before creating a chat.
      if (!acceptingTranscriptRef.current || !/[\p{L}\p{N}]/u.test(transcript)) return;
      // Claim the first final transcript before dispatch. Repeated finals and late
      // callbacks after cancel cannot create a second chat or send another turn.
      acceptingTranscriptRef.current = false;
      captureGenerationRef.current += 1;
      recorder.cancelRecording();
      setListening(false);
      onStartVoice(transcript);
    },
  });
  const recorderRef = React.useRef(recorder);
  recorderRef.current = recorder;
  const cancelListening = React.useCallback(() => {
    acceptingTranscriptRef.current = false;
    captureGenerationRef.current += 1;
    recorder.cancelRecording();
    setListening(false);
  }, [recorder.cancelRecording]);
  const toggleListening = async () => {
    if (!voiceAvailable) return;
    if (isMobileNativeRuntimeView()) {
      if (launchingVoice || initializingSession || connectionPending) return;
      inputRef.current?.blur();
      // Native voice starts in its real chat; the first utterance must not be
      // transcribed in a separate conversation and submitted a second time.
      onStartVoice('');
      return;
    }
    if (acceptingTranscriptRef.current) {
      cancelListening();
      return;
    }
    if (startupPendingRef.current) return;
    const generation = ++captureGenerationRef.current;
    acceptingTranscriptRef.current = true;
    startupPendingRef.current = true;
    setStartupPending(true);
    setListening(true);
    inputRef.current?.blur();
    (
      window as Window & { ReactNativeWebView?: { postMessage?: (message: string) => void } }
    ).ReactNativeWebView?.postMessage?.(JSON.stringify({ type: 'mobileNewChatKeyboardDismiss' }));
    try {
      await recorder.startRecording();
    } catch {
      // The recorder reports startup failures through its error state below.
      // Keep expected mic failures out of the WebView's global crash recovery.
    } finally {
      // Permission and connection may resolve after cancellation or unmount.
      // Do not allow a new startup until the cancelled startup releases its mic.
      if (generation !== captureGenerationRef.current) {
        recorder.cancelRecording();
      }
      startupPendingRef.current = false;
      setStartupPending(false);
    }
  };
  React.useEffect(() => {
    if (!voiceAvailable) cancelListening();
  }, [voiceAvailable, cancelListening]);
  React.useEffect(() => {
    if (!recorder.error) return;
    cancelListening();
    showError(recorder.error);
  }, [recorder.error, cancelListening, showError]);
  React.useEffect(() => {
    setListening(false);
    return () => {
      acceptingTranscriptRef.current = false;
      captureGenerationRef.current += 1;
      recorderRef.current.cancelRecording();
    };
  }, [agentId]);
  const isDev = typeof process !== 'undefined' ? process.env.NODE_ENV !== 'production' : false;
  const [liveDraftValue, setLiveDraftValue] = React.useState(draft);
  const pendingAttachments = useAttachmentStore(state =>
    normalizePendingAttachments(state.attachments[attachmentStorageKey])
  );
  const clearPendingAttachment = useAttachmentStore(state => state.clearPendingAttachment);
  const addPendingAttachments = useAttachmentStore(state => state.addPendingAttachments);
  const removePendingAttachment = useAttachmentStore(state => state.removePendingAttachment);
  // The local value is initialized from and synchronized with the parent draft.
  // Do not fall back to a briefly stale non-empty prop while the user deletes the
  // final character; that transition made the mobile send/speak action flicker.
  const effectiveDraft = liveDraftValue;
  const hasTextDraft = effectiveDraft.trim().length > 0;
  const hasPendingAttachments = pendingAttachments.length > 0;
  const canSendNow = canSend || effectiveDraft.trim().length > 0 || hasPendingAttachments;
  const shouldShowSpeakAction = voiceAvailable && shouldShowNewChatSpeakAction({
    hasTextDraft,
    hasPendingAttachments,
  });
  const primaryDisabled =
    connectionPending ||
    (listening
      ? false
      : shouldShowSpeakAction
        ? startupPending ||
          launchingText ||
          launchingVoice ||
          initializingSession ||
          activeSessionLaunch
        : launchingText || !canSendNow);

  React.useLayoutEffect(() => {
    if (!autoFocus || typeof window === 'undefined') return;
    const root = document.documentElement;
    const isMobileWebView = () =>
      root.classList.contains('aglit-mobile-webview-embed') || 'ReactNativeWebView' in window;
    const initialViewportHeight = Math.max(window.innerHeight, window.visualViewport?.height ?? 0);
    let refocusing = false;
    let keyboardDismissed = false;
    let keyboardWasVisible = false;
    let lastNativeKeyboardRequestAt = 0;
    const isKeyboardVisible = () =>
      root.dataset.aglitNewChatKeyboardVisible === 'true' ||
      initialViewportHeight - window.innerHeight > 160 ||
      initialViewportHeight - (window.visualViewport?.height ?? window.innerHeight) > 160;
    const requestNativeKeyboard = () => {
      const platform =
        root.dataset.aglitNativePlatform ||
        (window as Window & { __AGLIT_MOBILE_PLATFORM__?: string }).__AGLIT_MOBILE_PLATFORM__;
      if (!['ios', 'android'].includes(platform ?? '') || isKeyboardVisible()) return;
      if (Date.now() - lastNativeKeyboardRequestAt < 500) return;
      const bridge = (
        window as Window & { ReactNativeWebView?: { postMessage?: (message: string) => void } }
      ).ReactNativeWebView;
      if (!bridge?.postMessage) return;
      lastNativeKeyboardRequestAt = Date.now();
      bridge.postMessage(JSON.stringify({ type: 'mobileNewChatKeyboardRequest' }));
    };
    const focusComposer = (retry = false) => {
      if (acceptingTranscriptRef.current || keyboardDismissed) return;
      const input = inputRef.current;
      if (!input || document.visibilityState === 'hidden') return;
      if (input.closest('[aria-hidden="true"], [inert]')) return;
      if (isMobileWebView()) {
        const bounds = input.getBoundingClientRect();
        if (!bounds.width || !bounds.height) return;
        const topElement = document.elementFromPoint(
          bounds.left + bounds.width / 2,
          bounds.top + bounds.height / 2
        );
        if (topElement && !topElement.closest('.aglit-new-chat-composer')) return;
      }
      const activeElement = document.activeElement as HTMLElement | null;
      if (
        !isMobileWebView() &&
        activeElement &&
        activeElement !== input &&
        activeElement !== document.body &&
        (activeElement.isContentEditable ||
          ['INPUT', 'TEXTAREA', 'SELECT'].includes(activeElement.tagName))
      )
        return;
      if (activeElement === input) {
        if (!retry || isKeyboardVisible()) {
          requestNativeKeyboard();
          return;
        }
        // A WebView can retain DOM focus after its native keyboard closes.
        // Blur first so a new focus request opens the keyboard again.
        refocusing = true;
        input.blur();
        refocusing = false;
      }
      input.focus({ preventScroll: true });
      requestNativeKeyboard();
    };
    focusComposer();
    if (!isMobileWebView()) return;
    // The chat surface stays mounted behind Tasks and full-page dialogs. Recheck
    // after it becomes visible and after the native WebView finishes layout.
    const retries = [120, 650, 1400].map(delay =>
      window.setTimeout(() => focusComposer(true), delay)
    );
    // The authenticated WebView can finish its layout after these first retries.
    // Keep trying briefly so iOS can request native focus once the input is visible.
    const retryInterval = window.setInterval(() => {
      if (isKeyboardVisible()) {
        window.clearInterval(retryInterval);
        return;
      }
      focusComposer(true);
    }, 850);
    const retryTimeout = window.setTimeout(() => window.clearInterval(retryInterval), 20_000);
    let resumeRetry: number | undefined;
    let interactionRetry: number | undefined;
    const scheduleFocus = () => {
      window.clearTimeout(interactionRetry);
      interactionRetry = window.setTimeout(() => {
        const activeElement = document.activeElement as HTMLElement | null;
        if (activeElement?.getAttribute('aria-label') === 'Remote stream keyboard input') return;
        focusComposer(true);
      }, 80);
    };
    // Native Done/Back can blur the editor, or leave DOM focus in place while
    // expanding the visual viewport. Both are dismissal, not a failed autofocus.
    const onInputBlur = () => {
      if (!refocusing) keyboardDismissed = true;
    };
    const onViewportResize = () => {
      // Read current geometry, not the previous resize's dataset flag.
      const visible =
        initialViewportHeight - window.innerHeight > 160 ||
        initialViewportHeight - (window.visualViewport?.height ?? window.innerHeight) > 160;
      if (keyboardWasVisible && !visible) keyboardDismissed = true;
      keyboardWasVisible = visible;
    };
    const onComposerPointerDown = () => {
      keyboardDismissed = false;
      scheduleFocus();
    };
    const onPageShow = () => {
      window.clearTimeout(resumeRetry);
      resumeRetry = window.setTimeout(() => focusComposer(true), 100);
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') onPageShow();
    };
    inputRef.current?.addEventListener('blur', onInputBlur);
    inputRef.current?.addEventListener('pointerdown', onComposerPointerDown);
    window.visualViewport?.addEventListener('resize', onViewportResize);
    window.addEventListener('resize', onViewportResize);
    window.addEventListener('pageshow', onPageShow);
    window.addEventListener('aglitMobileBridgeReady', onPageShow);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      retries.forEach(retry => window.clearTimeout(retry));
      window.clearInterval(retryInterval);
      window.clearTimeout(retryTimeout);
      window.clearTimeout(resumeRetry);
      window.clearTimeout(interactionRetry);
      inputRef.current?.removeEventListener('blur', onInputBlur);
      inputRef.current?.removeEventListener('pointerdown', onComposerPointerDown);
      window.visualViewport?.removeEventListener('resize', onViewportResize);
      window.removeEventListener('resize', onViewportResize);
      window.removeEventListener('pageshow', onPageShow);
      window.removeEventListener('aglitMobileBridgeReady', onPageShow);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [autoFocus]);

  React.useEffect(() => {
    if (typeof window === 'undefined') return;
    if (!document.documentElement.classList.contains('aglit-mobile-webview-embed') && !('ReactNativeWebView' in window)) return;
    const isBackgroundTapTarget = (target: EventTarget | null) => {
      if (!(target instanceof Element)) return false;
      return !target.closest(
        'button, a, input, textarea, select, [contenteditable], [tabindex], [role="button"], [role="link"], [role="checkbox"], [role="radio"], [role="slider"], [role="switch"], [role="tab"], [role="menuitem"], [role="dialog"], [role="menu"], canvas, video, iframe, [data-remote-stream-surface]'
      );
    };
    const keepKeyboardForBackgroundTap = (event: Event) => {
      if (document.activeElement !== inputRef.current || !event.cancelable) return;
      if (isBackgroundTapTarget(event.target)) event.preventDefault();
    };
    let touchOrigin: { x: number; y: number } | null = null;
    const onBackgroundTouchStart = (event: TouchEvent) => {
      const touch = event.touches.length === 1 ? event.touches[0] : null;
      touchOrigin = touch && document.activeElement === inputRef.current && isBackgroundTapTarget(event.target)
        ? { x: touch.clientX, y: touch.clientY }
        : null;
    };
    const onBackgroundTouchEnd = (event: TouchEvent) => {
      const origin = touchOrigin;
      touchOrigin = null;
      const touch = event.changedTouches[0];
      if (!origin || !touch || Math.hypot(touch.clientX - origin.x, touch.clientY - origin.y) > 8) return;
      // WKWebView can apply its focus-changing compatibility mouse event after
      // pointerdown. Cancel only stationary background taps, never a scroll.
      keepKeyboardForBackgroundTap(event);
    };
    document.addEventListener('pointerdown', keepKeyboardForBackgroundTap, true);
    document.addEventListener('mousedown', keepKeyboardForBackgroundTap, true);
    document.addEventListener('touchstart', onBackgroundTouchStart, { capture: true, passive: true });
    document.addEventListener('touchend', onBackgroundTouchEnd, { capture: true, passive: false });
    return () => {
      document.removeEventListener('pointerdown', keepKeyboardForBackgroundTap, true);
      document.removeEventListener('mousedown', keepKeyboardForBackgroundTap, true);
      document.removeEventListener('touchstart', onBackgroundTouchStart, true);
      document.removeEventListener('touchend', onBackgroundTouchEnd, true);
    };
  }, []);

  React.useEffect(() => {
    if (!autoFocus || typeof window === 'undefined') return;
    const root = document.documentElement;
    if (
      !root.classList.contains('aglit-mobile-webview-embed') &&
      !('ReactNativeWebView' in window) &&
      window.innerWidth > 960
    )
      return;
    const viewport = window.visualViewport;
    if (!viewport) return;
    const baselineHeight = Math.max(window.innerHeight, viewport.height, window.screen.height);
    const updateKeyboardInset = () => {
      const inset = Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop);
      const viewportHeight = Math.min(window.innerHeight, viewport.height + viewport.offsetTop);
      const isComposerFocused =
        inputRef.current === document.activeElement ||
        Boolean(inputRef.current?.contains(document.activeElement));
      // Some WKWebView versions shrink both layout and visual viewports, making
      // their difference zero even while the keyboard is open.
      const keyboardVisible =
        isComposerFocused &&
        (inset > Math.max(180, window.innerHeight * 0.24) || baselineHeight - viewportHeight > 160);
      root.style.setProperty(
        '--aglit-new-chat-keyboard-inset',
        `${Math.round(keyboardVisible ? inset : 0)}px`
      );
      root.dataset.aglitNewChatKeyboardVisible = keyboardVisible ? 'true' : 'false';
      const dock = inputRef.current?.closest('.aglit-new-chat-composer-dock');
      const stage = dock
        ?.closest('.aglit-new-chat-desktop-frame')
        ?.querySelector<HTMLElement>('.aglit-new-chat-stream-stage');
      if (root.dataset.aglitNativePlatform === 'ios' && keyboardVisible && dock && stage) {
        const desktopVideo = stage.querySelector<HTMLVideoElement>(
          '[data-aglit-stream-type="desktop"] video'
        );
        const video = desktopVideo?.videoWidth ? desktopVideo : stage.querySelector('video');
        const aspectRatio =
          video?.videoWidth && video.videoHeight
            ? Math.max(0.75, Math.min(3, video.videoWidth / video.videoHeight))
            : 1.6;
        const stageBounds = stage.getBoundingClientRect();
        const roomAboveComposer =
          viewport.height +
          viewport.offsetTop -
          stageBounds.top -
          dock.getBoundingClientRect().height -
          16;
        const stageHeight = Math.max(
          0,
          Math.min(stageBounds.width / aspectRatio, roomAboveComposer)
        );
        root.style.setProperty(
          '--aglit-new-chat-stream-keyboard-height',
          `${Math.round(stageHeight)}px`
        );
      } else {
        root.style.removeProperty('--aglit-new-chat-stream-keyboard-height');
      }
      if (
        root.dataset.aglitNativePlatform === 'ios' &&
        root.dataset.aglitMobileChatViewport !== 'true' &&
        keyboardVisible &&
        dock
      ) {
        const previousOffset =
          Number.parseFloat(root.style.getPropertyValue('--aglit-new-chat-composer-offset')) || 0;
        const unshiftedBottom = dock.getBoundingClientRect().bottom - previousOffset;
        const nextOffset = Math.max(
          -window.screen.height,
          Math.min(window.screen.height, viewport.height + viewport.offsetTop - 4 - unshiftedBottom)
        );
        root.style.setProperty('--aglit-new-chat-composer-offset', `${Math.round(nextOffset)}px`);
      } else {
        root.style.removeProperty('--aglit-new-chat-composer-offset');
      }
      // Measure after aligning the dock with the visual viewport. Loading shares
      // the stream stage, but must fit above the composer even without a video.
      if (dock && stage) {
        const loadingHeight = Math.max(
          0,
          Math.min(dock.getBoundingClientRect().top, viewport.height + viewport.offsetTop) -
            stage.getBoundingClientRect().top -
            12
        );
        stage.style.setProperty('--aglit-new-chat-loading-height', `${Math.floor(loadingHeight)}px`);
      }
    };
    // Native focus can settle after the last viewport resize. Refresh on the
    // next frame so keyboard padding follows the final focused element.
    let focusUpdateFrame = 0;
    const scheduleKeyboardInset = () => {
      window.cancelAnimationFrame(focusUpdateFrame);
      focusUpdateFrame = window.requestAnimationFrame(updateKeyboardInset);
    };
    updateKeyboardInset();
    viewport.addEventListener('resize', updateKeyboardInset);
    viewport.addEventListener('scroll', updateKeyboardInset);
    window.addEventListener('resize', updateKeyboardInset);
    window.addEventListener('aglitMobileBridgeReady', scheduleKeyboardInset);
    document.addEventListener('focusin', scheduleKeyboardInset);
    document.addEventListener('focusout', scheduleKeyboardInset);
    const dock = inputRef.current?.closest('.aglit-new-chat-composer-dock');
    const stage = dock
      ?.closest('.aglit-new-chat-desktop-frame')
      ?.querySelector<HTMLElement>('.aglit-new-chat-stream-stage');
    const resizeObserver = dock ? new ResizeObserver(updateKeyboardInset) : null;
    if (dock && resizeObserver) resizeObserver.observe(dock);
    stage?.addEventListener('loadedmetadata', updateKeyboardInset, true);
    const streamObserver = stage ? new MutationObserver(updateKeyboardInset) : null;
    if (stage && streamObserver) streamObserver.observe(stage, { childList: true, subtree: true });
    return () => {
      viewport.removeEventListener('resize', updateKeyboardInset);
      viewport.removeEventListener('scroll', updateKeyboardInset);
      window.removeEventListener('resize', updateKeyboardInset);
      window.removeEventListener('aglitMobileBridgeReady', scheduleKeyboardInset);
      document.removeEventListener('focusin', scheduleKeyboardInset);
      document.removeEventListener('focusout', scheduleKeyboardInset);
      window.cancelAnimationFrame(focusUpdateFrame);
      resizeObserver?.disconnect();
      stage?.removeEventListener('loadedmetadata', updateKeyboardInset, true);
      streamObserver?.disconnect();
      stage?.style.removeProperty('--aglit-new-chat-loading-height');
      root.style.removeProperty('--aglit-new-chat-keyboard-inset');
      root.style.removeProperty('--aglit-new-chat-stream-keyboard-height');
      root.style.removeProperty('--aglit-new-chat-composer-offset');
      delete root.dataset.aglitNewChatKeyboardVisible;
    };
  }, [autoFocus]);

  React.useEffect(() => {
    if (draft.length === 0 && isSubmitAwaitingDraftClearRef.current) {
      isSubmitAwaitingDraftClearRef.current = false;
      if (inputRef.current?.textContent) {
        inputRef.current.textContent = '';
      }
    }
    setLiveDraftValue(draft);
  }, [draft]);

  const handleDraftChange = React.useCallback(
    (value: string) => {
      setLiveDraftValue(value);
      onDraftChange(value);
    },
    [onDraftChange]
  );

  const resolveSubmitPayload = React.useCallback(() => {
    const liveDraft = inputRef.current?.textContent ?? '';
    const normalizedDraft = liveDraft.trim().length > 0 ? liveDraft : effectiveDraft;
    const hasSubmitPayload = normalizedDraft.trim().length > 0 || hasPendingAttachments;
    return {
      hasSubmitPayload,
      normalizedDraft,
      liveDraft,
    };
  }, [effectiveDraft, hasPendingAttachments]);

  const submitWithLiveDraft = React.useCallback(() => {
    const { hasSubmitPayload, liveDraft, normalizedDraft } = resolveSubmitPayload();
    if (isDev) {
      console.log('[NewChatComposer] submitWithLiveDraft', {
        liveDraftLength: liveDraft.length,
        normalizedDraftLength: normalizedDraft.length,
        propDraftLength: draft.length,
        liveDraftStateLength: liveDraftValue.length,
        canSend,
        canSendNow,
        hasSubmitPayload,
        launchingText,
        launchingVoice,
        initializingSession,
        attachmentCount: pendingAttachments.length,
        liveDraftPreview: liveDraft.slice(0, 120),
      });
    }
    if (connectionPending || !hasSubmitPayload || launchingText) {
      return;
    }
    if (liveDraft !== draft) {
      flushSync(() => {
        handleDraftChange(liveDraft);
      });
    }
    isSubmitAwaitingDraftClearRef.current = true;
    if (inputRef.current) {
      inputRef.current.textContent = '';
    }
    setLiveDraftValue('');
    onSubmit(liveDraft);
  }, [
    canSendNow,
    canSend,
    connectionPending,
    draft,
    handleDraftChange,
    resolveSubmitPayload,
    initializingSession,
    isDev,
    liveDraftValue.length,
    launchingText,
    launchingVoice,
    onSubmit,
    pendingAttachments.length,
  ]);

  React.useEffect(() => {
    if (!isDev) {
      return;
    }
    if (!inputRef.current) {
      return;
    }
    const domDraft = inputRef.current.textContent ?? '';
    console.log('[NewChatComposer] render state', {
      propDraftLength: draft.length,
      liveDraftStateLength: liveDraftValue.length,
      domDraftLength: domDraft.length,
      canSend,
      canSendNow,
      launchingText,
      launchingVoice,
      initializingSession,
      attachmentCount: pendingAttachments.length,
    });
    if (domDraft.trim().length > 0 && !canSend) {
      console.warn('[NewChatComposer] dom draft present while canSend=false', {
        propDraftLength: draft.length,
        domDraftLength: domDraft.length,
        domDraftPreview: domDraft.slice(0, 120),
      });
    }
  }, [
    canSend,
    canSendNow,
    draft,
    initializingSession,
    isDev,
    liveDraftValue.length,
    launchingText,
    launchingVoice,
    pendingAttachments.length,
  ]);

  const attachedInputs = React.useMemo(
    () =>
      pendingAttachments.map(pendingAttachment => {
        const rawName =
          typeof pendingAttachment.name === 'string' && pendingAttachment.name.trim().length > 0
            ? pendingAttachment.name.trim()
            : null;
        const name = rawName ?? pendingAttachment.file?.name ?? 'attachment';
        const size = pendingAttachment.size;
        const sizeLabel =
          typeof size === 'number' && Number.isFinite(size) && size > 0
            ? formatFileSize(size)
            : null;
        const preview = resolveAttachmentPreview(pendingAttachment);

        return {
          name: sizeLabel ? `${name} (${sizeLabel})` : name,
          subtitle: pendingAttachment.windowName ?? pendingAttachment.appName ?? null,
          icon: preview.src,
          showPreviewIcon: preview.isImagePreview,
        };
      }),
    [pendingAttachments]
  );

  const containerClassName =
    'border-neutral-300 bg-white focus-within:border-neutral-500 focus-within:ring-neutral-900/10';

  const handlePasteFiles = React.useCallback(
    (files: File[]) => {
      const imageFiles = files.filter(file => file.type.toLowerCase().startsWith('image/'));
      if (imageFiles.length === 0) {
        return false;
      }
      const attachments = [];
      for (const file of imageFiles) {
        const result = buildAttachmentFromFile(file);
        if ('error' in result) {
          continue;
        }
        attachments.push(result.attachment);
      }
      if (attachments.length === 0) {
        showError('Attachment error');
        clearPendingAttachment(attachmentStorageKey);
        return true;
      }
      addPendingAttachments(attachmentStorageKey, attachments);
      return true;
    },
    [addPendingAttachments, attachmentStorageKey, clearPendingAttachment, showError]
  );

  const handleDroppedFiles = React.useCallback(
    (files: File[]) => {
      if (files.length === 0) {
        return false;
      }
      const attachments = [];
      for (const file of files) {
        const result = buildAttachmentFromFile(file);
        if ('error' in result) {
          continue;
        }
        attachments.push(result.attachment);
      }
      if (attachments.length === 0) {
        showError('Attachment error');
        clearPendingAttachment(attachmentStorageKey);
        return true;
      }
      addPendingAttachments(attachmentStorageKey, attachments);
      return true;
    },
    [addPendingAttachments, attachmentStorageKey, clearPendingAttachment, showError]
  );

  const handleComposerDragOver = React.useCallback((event: React.DragEvent<HTMLDivElement>) => {
    if (!dataTransferHasFiles(event.dataTransfer)) {
      return;
    }
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
  }, []);

  const handleComposerDrop = React.useCallback(
    (event: React.DragEvent<HTMLDivElement>) => {
      if (!dataTransferHasFiles(event.dataTransfer)) {
        return;
      }
      const files = getFilesFromFileList(event.dataTransfer.files);
      if (files.length === 0) {
        return;
      }
      event.preventDefault();
      void handleDroppedFiles(files);
    },
    [handleDroppedFiles]
  );

  return (
    <div
      className={`aglit-new-chat-composer relative min-h-[68px] rounded-[20px] border px-3 py-2 shadow-[0_22px_62px_-34px_rgba(15,23,42,0.5),0_0_0_1px_rgba(255,255,255,0.82),inset_0_1px_0_rgba(255,255,255,0.95)] transition-colors focus-within:ring-2 ${containerClassName}`}
      onDragOver={handleComposerDragOver}
      onDrop={handleComposerDrop}
    >
      {attachedInputs.length > 0 ? (
        <div className="flex gap-2 overflow-x-auto px-2 pb-3">
          {attachedInputs.map((input, index) => (
            <NewChatAttachmentChip
              key={`${input.name}-${index}`}
              name={input.name}
              subtitle={input.subtitle}
              iconSrc={input.icon}
              showPreviewIcon={input.showPreviewIcon}
              onRemove={() => removePendingAttachment(attachmentStorageKey, index)}
            />
          ))}
        </div>
      ) : null}

      <PastedContentInput
        value={effectiveDraft}
        onChange={handleDraftChange}
        ariaLabel="Message composer"
        onPasteFiles={handlePasteFiles}
        onDropFiles={handleDroppedFiles}
        inputRef={inputRef}
        onKeyDown={event => {
          if (event.key === 'Enter' && !event.shiftKey) {
            event.preventDefault();
            submitWithLiveDraft();
          }
        }}
        placeholder={
          placeholderText && placeholderText.trim().length > 0
            ? placeholderText
            : `Message ${agentDisplayName}`
        }
        placeholderMaxLines={2}
        className="aglit-new-chat-composer-input min-h-[52px] max-h-[8rem] w-full resize-none overflow-y-auto bg-transparent py-[13px] pl-4 pr-[11.25rem] text-[15px] leading-6 text-neutral-950 outline-none transition-colors placeholder:text-neutral-500"
      />

      <div className="aglit-new-chat-composer-actions absolute bottom-3 right-3 flex items-center gap-2">
        <div className="flex items-center gap-1.5">
          <ChatAttachmentControls
            sessionId={attachmentSessionId}
            attachmentStorageKey={attachmentStorageKey}
            isInlineLayout={false}
            isSending={launchingText || launchingVoice || initializingSession}
            isStreaming={false}
            iconButtonSizeClass="h-10 w-10"
            showAttachmentSummary={false}
          />
        </div>

        {(voiceAvailable && !isElectronDesktopContext()) || listening ? (
          <VoiceWaveButton
            onClick={() => {
              void toggleListening();
            }}
            disabled={
              !listening &&
              (connectionPending || startupPending || launchingText || launchingVoice || initializingSession || activeSessionLaunch)
            }
            recordingState={
              listening
                ? startupPending && recorder.recordingState === 'idle'
                  ? 'connecting'
                  : recorder.recordingState
                : launchingVoice
                  ? 'connecting'
                  : 'idle'
            }
            audioLevel={recorder.audioLevel}
            size={40}
            label={
              listening
                ? recorder.recordingState === 'recording'
                  ? 'Cancel listening'
                  : 'Cancel voice startup'
                : 'Speak'
            }
            iconOnly
            className="aglit-new-chat-speak-action shrink-0"
            captureConfirmed={listening && recorder.recordingState === 'recording'}
          />
        ) : null}
        {!shouldShowSpeakAction && !listening ? (
          <button
            type="button"
            onClick={submitWithLiveDraft}
            disabled={primaryDisabled}
            className={`inline-flex h-10 w-10 min-h-10 min-w-10 shrink-0 items-center justify-center overflow-visible rounded-full transition-all duration-200 ${
              primaryDisabled
                ? 'cursor-not-allowed border border-neutral-200 bg-neutral-100 text-neutral-400 opacity-70'
                : 'bg-neutral-950 text-white shadow-[0_12px_28px_-14px_rgba(0,0,0,0.78)] ring-2 ring-neutral-950/10'
            }`}
            style={
              primaryDisabled
                ? undefined
                : {
                    boxShadow:
                      '0 18px 32px -18px rgba(0,0,0,0.82), inset 0 1px 0 rgba(255,255,255,0.18)',
                    borderColor: 'rgba(0,0,0,0.08)',
                    ['--tw-ring-color' as any]: 'rgba(0,0,0,0.12)',
                  }
            }
            aria-label="Send message"
          >
            <Send className="shrink-0" size={14} />
          </button>
        ) : null}
      </div>
    </div>
  );
});
