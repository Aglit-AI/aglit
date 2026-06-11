import { useToast } from '@/hooks/useToast';
import { useAttachmentStore } from '@/stores/attachmentStore';

import React from 'react';
import { flushSync } from 'react-dom';

import type { HomePersonalizationTheme } from '@aglit-ai/types';
import { Send, Sparkles } from 'lucide-react';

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
  canSend: boolean;
  theme?: HomePersonalizationTheme;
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
  canSend,
  theme,
}: NewChatComposerProps) {
  const inputRef = React.useRef<HTMLDivElement | null>(null);
  const { error: showError } = useToast();
  const isDev = typeof process !== 'undefined' ? process.env.NODE_ENV !== 'production' : false;
  const [liveDraftValue, setLiveDraftValue] = React.useState(draft);
  const pendingAttachment = useAttachmentStore(
    state => state.attachments[attachmentSessionId] ?? null
  );
  const clearPendingAttachment = useAttachmentStore(state => state.clearPendingAttachment);
  const setPendingAttachment = useAttachmentStore(state => state.setPendingAttachment);
  const effectiveDraft = liveDraftValue.length > 0 ? liveDraftValue : draft;
  const hasTextDraft = effectiveDraft.trim().length > 0;
  const canSendNow = canSend || effectiveDraft.trim().length > 0 || Boolean(pendingAttachment);
  const hasActiveLaunch = launchingText || launchingVoice || initializingSession;
  const shouldShowSpeakAction = !hasTextDraft && !pendingAttachment && !hasActiveLaunch;
  const primaryDisabled = shouldShowSpeakAction
    ? launchingVoice || initializingSession
    : launchingText || !canSendNow;

  React.useEffect(() => {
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
    const hasSubmitPayload = normalizedDraft.trim().length > 0 || Boolean(pendingAttachment);
    return {
      hasSubmitPayload,
      normalizedDraft,
      liveDraft,
    };
  }, [effectiveDraft, pendingAttachment]);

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
        hasPendingAttachment: Boolean(pendingAttachment),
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
    pendingAttachment,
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
      hasPendingAttachment: Boolean(pendingAttachment),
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
    pendingAttachment,
  ]);

  const attachedInput = React.useMemo(() => {
    if (!pendingAttachment) {
      return null;
    }

    const rawName =
      typeof pendingAttachment.name === 'string' && pendingAttachment.name.trim().length > 0
        ? pendingAttachment.name.trim()
        : null;
    const name = rawName ?? pendingAttachment.file?.name ?? 'attachment';
    const size = pendingAttachment.size;
    const sizeLabel =
      typeof size === 'number' && Number.isFinite(size) && size > 0 ? formatFileSize(size) : null;
    const preview = resolveAttachmentPreview(pendingAttachment);

    return {
      name: sizeLabel ? `${name} (${sizeLabel})` : name,
      subtitle: pendingAttachment.windowName ?? pendingAttachment.appName ?? null,
      icon: preview.src,
      showPreviewIcon: preview.isImagePreview,
    };
  }, [pendingAttachment]);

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
      const imageFile = files.find(file => file.type.toLowerCase().startsWith('image/'));
      if (!imageFile) {
        return false;
      }
      const result = buildAttachmentFromFile(imageFile);
      if ('error' in result) {
        showError(result.error ?? 'Attachment error');
        clearPendingAttachment(attachmentSessionId);
        return true;
      }
      setPendingAttachment(attachmentSessionId, result.attachment);
      return true;
    },
    [attachmentSessionId, clearPendingAttachment, setPendingAttachment, showError]
  );

  const handleDroppedFiles = React.useCallback(
    (files: File[]) => {
      const file = files[0];
      if (!file) {
        return false;
      }
      const result = buildAttachmentFromFile(file);
      if ('error' in result) {
        showError(result.error ?? 'Attachment error');
        clearPendingAttachment(attachmentSessionId);
        return true;
      }
      setPendingAttachment(attachmentSessionId, result.attachment);
      return true;
    },
    [attachmentSessionId, clearPendingAttachment, setPendingAttachment, showError]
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
      className={`relative min-h-[76px] rounded-[26px] border px-3 py-3 shadow-[0_22px_62px_-34px_rgba(15,23,42,0.5),0_0_0_1px_rgba(255,255,255,0.82),inset_0_1px_0_rgba(255,255,255,0.95)] transition-colors focus-within:ring-2 ${containerClassName}`}
      style={containerStyle}
      onDragOver={handleComposerDragOver}
      onDrop={handleComposerDrop}
    >
      {attachedInput ? (
        <div className="px-2 pb-3">
          <NewChatAttachmentChip
            name={attachedInput.name}
            subtitle={attachedInput.subtitle}
            iconSrc={attachedInput.icon}
            showPreviewIcon={attachedInput.showPreviewIcon}
            onRemove={() => clearPendingAttachment(attachmentSessionId)}
          />
        </div>
      ) : null}

      <PastedContentInput
        value={effectiveDraft}
        onChange={handleDraftChange}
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
        className="min-h-[48px] w-full resize-none bg-transparent px-14 py-3 pr-[11.5rem] text-[15px] leading-6 text-neutral-950 outline-none transition-colors placeholder:text-neutral-500"
        style={inputStyle}
      />

      <div className="absolute bottom-1/2 left-4 flex translate-y-1/2 items-center">
        <span className="inline-flex h-9 w-9 items-center justify-center rounded-full bg-[#eef5fb] text-[#0f3554]">
          <Sparkles size={15} aria-hidden="true" />
        </span>
      </div>

      <div className="absolute bottom-1/2 right-4 flex translate-y-1/2 items-center gap-2">
        <div className="flex items-center gap-1.5">
          <ChatAttachmentControls
            sessionId={attachmentSessionId}
            isInlineLayout={false}
            isSending={launchingText || launchingVoice || initializingSession}
            isStreaming={false}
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
            size={32}
            label="Speak"
            isVoiceMode={launchingVoice}
          />
        ) : (
          <button
            type="button"
            onClick={submitWithLiveDraft}
            disabled={primaryDisabled}
            className={`inline-flex h-10 w-10 items-center justify-center rounded-full transition-all duration-200 ${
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
            <Send size={14} />
          </button>
        )}
      </div>
    </div>
  );
});
