import { readDocumentVisibility, useDocumentVisibility } from '../../../hooks/useDocumentVisibility';
import { isMobileLayoutViewport } from '../../../constants/responsiveLayout';
import { reportStartupTiming } from '../../../utils/startupTiming';
import { useToast } from '@/hooks/useToast';
import { normalizePendingAttachments, useAttachmentStore } from '@/stores/attachmentStore';

import React from 'react';
import { flushSync } from 'react-dom';

import { Send } from 'lucide-react';

import { PastedContentInput } from '../PastedContentInput';
import { NewChatComposerFrame } from './NewChatComposerFrame';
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
import { shouldShowComposerVoiceAction } from '../shared/chatInputPrimaryAction';

interface NewChatComposerProps {
  employeeId: string;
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
  modelPicker?: React.ReactNode;
}

export const NewChatComposer = React.memo(function NewChatComposer({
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
  modelPicker,
}: NewChatComposerProps) {
  useMobileChatViewport();
  React.useEffect(() => { reportStartupTiming('Mini computer composer mounted'); }, []);
  const inputRef = React.useRef<HTMLDivElement | null>(null);
  const isSubmitAwaitingDraftClearRef = React.useRef(false);
  const { error: showError } = useToast();
  const startVoice = () => {
    if (!voiceAvailable) {
      showError('Voice is unavailable for the selected account. Choose a connected account with voice support in Settings.');
      return;
    }
    if (launchingText || launchingVoice || initializingSession || connectionPending || activeSessionLaunch) return;
    inputRef.current?.blur();
    (window as Window & { ReactNativeWebView?: { postMessage?: (message: string) => void } })
      .ReactNativeWebView?.postMessage?.(JSON.stringify({ type: 'mobileNewChatKeyboardDismiss' }));
    // Create the real conversation first. Its Codex voice hook owns microphone,
    // transcription and playback on every platform; no separate legacy recorder.
    flushSync(() => onStartVoice(''));
  };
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
  const shouldShowSpeakAction = shouldShowComposerVoiceAction({
    voiceAvailable,
    hasTextDraft,
    hasPendingAttachments,
  });
  const primaryDisabled =
    connectionPending || (shouldShowSpeakAction
      ? launchingText || launchingVoice || initializingSession || activeSessionLaunch
      : launchingText || !canSendNow);

  // Covered WebViews can still report a visible DOM. Stop keyboard retries
  // and release input focus while the desktop or approval sheet owns it.
  const surfaceVisible = useDocumentVisibility();
  React.useLayoutEffect(() => {
    const input = inputRef.current;
    if (!input) return;
    const isMobile = () => isMobileLayoutViewport(window);
    if (!surfaceVisible || !autoFocus || launchingVoice) {
      if ((!surfaceVisible || isMobile()) && document.activeElement === input) input.blur();
      return;
    }

    const root = document.documentElement;
    const viewport = window.visualViewport;
    const viewportHeight = () => Math.min(window.innerHeight, viewport?.height ?? window.innerHeight);
    let fullHeight = viewportHeight();
    let keyboardWasVisible = root.dataset.aglitNewChatKeyboardVisible === 'true';
    let lastNativeKeyboardRequestAt = 0;
    let refocusing = false;
    // Set when the person closes the keyboard (Back or the hide-keyboard key) while
    // the editor keeps DOM focus. Keyboard-first must not fight that: wait until they
    // touch the editor or return to the app before requesting the keyboard again.
    let keyboardDismissedByUser = false;
    let retries: number[] = [];
    let overlayExitFrame: number | undefined;
    const isKeyboardVisible = () =>
      window.innerHeight - viewportHeight() > 160 || fullHeight - viewportHeight() > 160;
    const overlaySelector =
      '[data-dialog-root] :is([data-dialog-layout="compact-fullscreen"], [data-dialog-layout="mobile-sheet"])[aria-modal="true"], ' +
      '[data-employee-selector-mobile-header="true"]';
    const hasBlockingOverlay = () =>
      root.dataset.aglitMobileStreamFullscreen === 'true' ||
      Array.from(document.querySelectorAll(overlaySelector)).some(overlay => overlay.getClientRects().length > 0);

    const focusComposer = (retry = false) => {
      if (!input.isConnected || !readDocumentVisibility() || document.visibilityState === 'hidden' ||
          input.closest('[aria-hidden="true"], [inert]') || !input.getClientRects().length) return;
      const mobile = isMobile();
      const active = document.activeElement;
      if (mobile && hasBlockingOverlay()) {
        if (active === input) input.blur();
        return;
      }
      if (mobile && keyboardDismissedByUser) return;
      // A dialog, search field or remote stream can own text input.
      if (active instanceof HTMLElement && active !== input &&
          (active.isContentEditable || active.matches('input, textarea, select, iframe'))) return;

      const bridge = (
        window as Window & { ReactNativeWebView?: { postMessage?: (message: string) => void } }
      ).ReactNativeWebView;
      const requestKeyboard = mobile && bridge?.postMessage && !isKeyboardVisible() &&
        Date.now() - lastNativeKeyboardRequestAt >= 500;
      if (active === input && retry && requestKeyboard) {
        // The native keyboard can be hidden while the editor still has DOM focus.
        refocusing = true;
        input.blur();
        refocusing = false;
      }
      if (document.activeElement !== input) input.focus({ preventScroll: true });
      if (requestKeyboard && document.activeElement === input) {
        lastNativeKeyboardRequestAt = Date.now();
        bridge.postMessage?.(JSON.stringify({ type: 'mobileNewChatKeyboardRequest' }));
      }
    };

    const scheduleFocus = () => {
      if (!isMobile()) return;
      retries.forEach(retry => window.clearTimeout(retry));
      // Let focus transfers and native keyboard animations settle before retrying.
      retries = [80, 650, 1400].map(delay =>
        window.setTimeout(() => focusComposer(true), delay)
      );
    };
    const onFocusOut = () => {
      if (!refocusing && !keyboardDismissedByUser) scheduleFocus();
    };
    const onViewportResize = () => {
      fullHeight = Math.max(fullHeight, viewportHeight());
      const visible = isKeyboardVisible();
      if (keyboardWasVisible && !visible) {
        if (isMobile() && document.activeElement === input && !refocusing) {
          // The editor still has focus, so nothing in the page moved it: the person
          // closed the keyboard. Release focus so taps reach the rest of the page.
          keyboardDismissedByUser = true;
          retries.forEach(retry => window.clearTimeout(retry));
          retries = [];
          input.blur();
        } else if (!keyboardDismissedByUser) {
          scheduleFocus();
        }
      }
      keyboardWasVisible = visible;
    };
    const resumeKeyboardFirst = () => {
      keyboardDismissedByUser = false;
      scheduleFocus();
    };
    const onEditorTouch = () => {
      keyboardDismissedByUser = false;
    };
    let overlayOpen = isMobile() && hasBlockingOverlay();
    const observer = new MutationObserver(records => {
      if (!records.some(record => record.type === 'attributes' ||
        [...record.addedNodes, ...record.removedNodes].some(node =>
          node instanceof Element &&
          (node.matches(overlaySelector) || node.querySelector(overlaySelector))
        )
      )) return;
      const open = isMobile() && hasBlockingOverlay();
      if (open === overlayOpen) return;
      overlayOpen = open;
      if (open) {
        if (document.activeElement === input) input.blur();
      } else {
        // Start the keyboard on the first frame after the last dialog exits.
        overlayExitFrame = window.requestAnimationFrame(() => focusComposer());
        scheduleFocus();
      }
    });
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['data-dialog-layout', 'aria-modal'],
    });
    observer.observe(root, { attributes: true, attributeFilter: ['data-aglit-mobile-stream-fullscreen'] });
    document.addEventListener('focusout', onFocusOut);
    viewport?.addEventListener('resize', onViewportResize);
    window.addEventListener('resize', onViewportResize);
    window.addEventListener('pageshow', resumeKeyboardFirst);
    window.addEventListener('aglitMobileBridgeReady', scheduleFocus);
    document.addEventListener('visibilitychange', resumeKeyboardFirst);
    input.addEventListener('pointerdown', onEditorTouch);
    input.addEventListener('touchstart', onEditorTouch, { passive: true });
    focusComposer();
    scheduleFocus();

    return () => {
      observer.disconnect();
      if (overlayExitFrame !== undefined) window.cancelAnimationFrame(overlayExitFrame);
      retries.forEach(retry => window.clearTimeout(retry));
      document.removeEventListener('focusout', onFocusOut);
      viewport?.removeEventListener('resize', onViewportResize);
      window.removeEventListener('resize', onViewportResize);
      window.removeEventListener('pageshow', resumeKeyboardFirst);
      window.removeEventListener('aglitMobileBridgeReady', scheduleFocus);
      document.removeEventListener('visibilitychange', resumeKeyboardFirst);
      input.removeEventListener('pointerdown', onEditorTouch);
      input.removeEventListener('touchstart', onEditorTouch);
    };
  }, [autoFocus, launchingVoice, surfaceVisible]);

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
    // Measure the mounted composer's keyboard even while a context dialog
    // suspends autofocus. Opening Project/Sync must not clear its live insets.
    if (typeof window === 'undefined') return;
    const root = document.documentElement;
    if (
      !root.classList.contains('aglit-mobile-webview-embed') &&
      !('ReactNativeWebView' in window) &&
      !isMobileLayoutViewport(window)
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
      const desktopVideo = stage?.querySelector<HTMLVideoElement>(
        '[data-aglit-stream-type="desktop"] video'
      );
      const nativePlatform = root.dataset.aglitNativePlatform;
      const fitStreamPreview =
        (nativePlatform === 'ios' && keyboardVisible) ||
        (nativePlatform === 'android' && desktopVideo);
      if (dock && stage && fitStreamPreview) {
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
          '--aglit-new-chat-stream-preview-height',
          `${Math.round(stageHeight)}px`
        );
      } else {
        root.style.removeProperty('--aglit-new-chat-stream-preview-height');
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
    stage?.addEventListener('resize', updateKeyboardInset, true);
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
      stage?.removeEventListener('resize', updateKeyboardInset, true);
      streamObserver?.disconnect();
      stage?.style.removeProperty('--aglit-new-chat-loading-height');
      root.style.removeProperty('--aglit-new-chat-keyboard-inset');
      root.style.removeProperty('--aglit-new-chat-stream-preview-height');
      root.style.removeProperty('--aglit-new-chat-composer-offset');
      delete root.dataset.aglitNewChatKeyboardVisible;
    };
  }, []);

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
    if (normalizedDraft !== draft) {
      flushSync(() => {
        handleDraftChange(normalizedDraft);
      });
    }
    isSubmitAwaitingDraftClearRef.current = true;
    onSubmit(normalizedDraft);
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
    'border-[var(--aglit-new-chat-hairline)] bg-[var(--aglit-new-chat-surface)] text-[var(--aglit-new-chat-ink)]';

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
    <NewChatComposerFrame
      className={containerClassName}
      onDragOver={handleComposerDragOver}
      onDrop={handleComposerDrop}
    >
      {attachedInputs.length > 0 ? (
        <div className="col-span-full flex gap-2 overflow-x-auto px-2 pb-3">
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
        className={`aglit-new-chat-composer-input min-h-[52px] max-h-[8rem] w-full resize-none overflow-y-auto bg-transparent py-[13px] pl-4 ${modelPicker ? 'pr-[15.5rem]' : 'pr-[11.25rem]'} text-[15px] border-0 font-normal leading-[1.5] tracking-normal text-[var(--aglit-new-chat-ink)] outline-none ring-0`}
      />

      <div className="aglit-new-chat-composer-actions absolute bottom-3 right-3 flex shrink-0 items-center gap-2" data-has-model-picker={modelPicker ? 'true' : undefined}>
        {modelPicker}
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

        {shouldShowSpeakAction ? (
          <VoiceWaveButton
            onClick={startVoice}
            disabled={connectionPending || launchingText || launchingVoice || initializingSession || activeSessionLaunch}
            recordingState={launchingVoice ? 'connecting' : 'idle'}
            audioLevel={0}
            size={40}
            label="Speak"
            iconOnly
            className="aglit-new-chat-speak-action shrink-0"
            captureConfirmed={false}
          />
        ) : null}
        {!shouldShowSpeakAction ? (
          <button
            type="button"
            onClick={submitWithLiveDraft}
            disabled={primaryDisabled}
            className={`inline-flex h-10 w-10 min-h-10 min-w-10 shrink-0 items-center justify-center overflow-visible rounded-full transition-colors duration-150 ${
              primaryDisabled
                ? 'cursor-not-allowed bg-neutral-500/15 text-neutral-400'
                : 'bg-neutral-900 text-white dark:bg-[#ececec] dark:text-[#171717]'
            }`}
                        aria-label="Send message"
          >
            <Send className="shrink-0" size={14} />
          </button>
        ) : null}
      </div>
    </NewChatComposerFrame>
  );
});
