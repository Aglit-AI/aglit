import { useToast } from '@/hooks/useToast';
import { normalizePendingAttachments, useAttachmentStore } from '@/stores/attachmentStore';

import React from 'react';
import { flushSync } from 'react-dom';

import type { HomePersonalizationTheme } from '@aglit-ai/types';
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
import { VoiceWaveButton } from '../voice/VoiceWaveButton';
import { NewChatAttachmentChip } from './NewChatAttachmentChip';
import { shouldShowNewChatSpeakAction } from './newChatComposerState';

interface NewChatComposerProps {
  agentDisplayName: string;
  placeholderText?: string;
  attachmentSessionId: string;
  draft: string;
  onDraftChange: (value: string) => void;
  onSubmit: (draftOverride?: string) => void;
  onStartVoice: () => void;
  onOpenSketch: () => void;
  launchingText: boolean;
  launchingVoice: boolean;
  initializingSession: boolean;
  activeSessionLaunch?: boolean;
  canSend: boolean;
  theme?: HomePersonalizationTheme;
  autoFocus?: boolean;
}

export const NewChatComposer = React.memo(function NewChatComposer({
  agentDisplayName,
  placeholderText,
  attachmentSessionId,
  draft,
  onDraftChange,
  onSubmit,
  onStartVoice,
  onOpenSketch,
  launchingText,
  launchingVoice,
  initializingSession,
  activeSessionLaunch = false,
  canSend,
  theme,
  autoFocus = false,
}: NewChatComposerProps) {
  const inputRef = React.useRef<HTMLDivElement | null>(null);
  const isSubmitAwaitingDraftClearRef = React.useRef(false);
  const { error: showError } = useToast();
  const isDev = typeof process !== 'undefined' ? process.env.NODE_ENV !== 'production' : false;
  const [liveDraftValue, setLiveDraftValue] = React.useState(draft);
  const pendingAttachments = useAttachmentStore(state =>
    normalizePendingAttachments(state.attachments[attachmentSessionId])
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
  const shouldShowSpeakAction = shouldShowNewChatSpeakAction({
    hasTextDraft,
    hasPendingAttachments,
  });
  const primaryDisabled = shouldShowSpeakAction
    ? launchingText || launchingVoice || initializingSession || activeSessionLaunch
    : launchingText || !canSendNow;

  React.useEffect(() => {
    if (!autoFocus || typeof window === 'undefined') {
      return;
    }
    const frameId = window.requestAnimationFrame(() => {
      const activeElement = document.activeElement as HTMLElement | null;
      if (
        activeElement &&
        activeElement !== document.body &&
        (activeElement.isContentEditable ||
          ['INPUT', 'TEXTAREA', 'SELECT'].includes(activeElement.tagName))
      ) {
        return;
      }
      inputRef.current?.focus({ preventScroll: true });
    });
    return () => {
      window.cancelAnimationFrame(frameId);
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
    if (!hasSubmitPayload || launchingText) {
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

  const containerClassName = React.useMemo(() => {
    switch (theme?.accentPreset) {
      case 'ocean-mint':
        return 'border-neutral-300 bg-white focus-within:border-teal-300 focus-within:ring-teal-300/25';
      case 'sunrise':
        return 'border-neutral-300 bg-white focus-within:border-orange-300 focus-within:ring-orange-300/25';
      case 'blue-sky':
      default:
        return 'border-neutral-300 bg-white focus-within:border-neutral-500 focus-within:ring-neutral-900/10';
    }
  }, [theme?.accentPreset]);

  const containerStyle = React.useMemo<React.CSSProperties | undefined>(() => {
    if (!theme) {
      return undefined;
    }
    return {
      background: '#ffffff',
      ...(theme.composerBorderColor
        ? { borderColor: theme.composerBorderColor }
        : theme.borderColor
          ? { borderColor: theme.borderColor }
          : {}),
      ...(theme.bodyFontFamily ? { fontFamily: theme.bodyFontFamily } : {}),
    };
  }, [theme]);

  const inputStyle = React.useMemo<React.CSSProperties | undefined>(() => {
    if (!theme) {
      return undefined;
    }
    return {
      ...(theme.bodyFontFamily ? { fontFamily: theme.bodyFontFamily } : {}),
      ...(theme.titleColor ? { color: theme.titleColor } : {}),
      ...(theme.subtitleColor ? { caretColor: theme.subtitleColor } : {}),
    };
  }, [theme]);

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
        clearPendingAttachment(attachmentSessionId);
        return true;
      }
      addPendingAttachments(attachmentSessionId, attachments);
      return true;
    },
    [addPendingAttachments, attachmentSessionId, clearPendingAttachment, showError]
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
        clearPendingAttachment(attachmentSessionId);
        return true;
      }
      addPendingAttachments(attachmentSessionId, attachments);
      return true;
    },
    [addPendingAttachments, attachmentSessionId, clearPendingAttachment, showError]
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

  const sendButtonStyle = React.useMemo<React.CSSProperties | undefined>(() => {
    if (!theme) {
      return undefined;
    }
    const gradient =
      Array.isArray(theme.buttonGradient) && theme.buttonGradient.length >= 2
        ? `linear-gradient(135deg, ${theme.buttonGradient.join(', ')})`
        : undefined;
    return {
      ...(gradient ? { backgroundImage: gradient } : {}),
      ...(theme.borderColor ? { boxShadow: `0 0 28px ${theme.borderColor}` } : {}),
    };
  }, [theme]);

  return (
    <div
      className={`aglit-new-chat-composer relative min-h-[68px] rounded-[26px] border px-3 py-2 shadow-[0_22px_62px_-34px_rgba(15,23,42,0.5),0_0_0_1px_rgba(255,255,255,0.82),inset_0_1px_0_rgba(255,255,255,0.95)] transition-colors focus-within:ring-2 ${containerClassName}`}
      style={containerStyle}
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
              onRemove={() => removePendingAttachment(attachmentSessionId, index)}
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
        style={inputStyle}
      />

      <div className="aglit-new-chat-composer-actions absolute bottom-3 right-3 flex items-center gap-2">
        <div className="flex items-center gap-1.5">
          <ChatAttachmentControls
            sessionId={attachmentSessionId}
            isInlineLayout={false}
            isSending={launchingText || launchingVoice || initializingSession}
            isStreaming={false}
            iconButtonSizeClass="h-10 w-10"
            showAttachmentSummary={false}
            onSelectSketchClick={onOpenSketch}
          />
        </div>

        {shouldShowSpeakAction ? (
          <VoiceWaveButton
            onClick={onStartVoice}
            disabled={primaryDisabled}
            recordingState={launchingVoice ? 'connecting' : 'idle'}
            audioLevel={0}
            size={40}
            label="Speak"
            className="aglit-new-chat-speak-action shrink-0"
            isVoiceMode={launchingVoice}
          />
        ) : (
          <button
            type="button"
            onClick={submitWithLiveDraft}
            disabled={primaryDisabled}
            className={`inline-flex h-10 w-10 min-h-10 min-w-10 shrink-0 items-center justify-center overflow-visible rounded-full transition-all duration-200 ${
              primaryDisabled
                ? 'cursor-not-allowed border border-neutral-200 bg-neutral-100 text-neutral-400 opacity-70'
                : 'bg-neutral-950 text-white shadow-[0_12px_28px_-14px_rgba(0,0,0,0.78)] ring-2 ring-neutral-950/10'
            }`}
            style={{
              ...(primaryDisabled ? undefined : sendButtonStyle),
              ...((primaryDisabled
                ? undefined
                : {
                    boxShadow:
                      '0 18px 32px -18px rgba(0,0,0,0.82), inset 0 1px 0 rgba(255,255,255,0.18)',
                    borderColor: 'rgba(0,0,0,0.08)',
                    ['--tw-ring-color' as any]: 'rgba(0,0,0,0.12)',
                  }) ?? {}),
            }}
            aria-label="Send message"
          >
            <Send className="shrink-0" size={14} />
          </button>
        )}
      </div>
    </div>
  );
});
