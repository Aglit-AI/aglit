import { useAttachmentStore } from '@/stores/attachmentStore';

import React from 'react';
import { flushSync } from 'react-dom';

import type { HomePersonalizationTheme } from '@aglit-ai/types';
import { Send } from 'lucide-react';

import { PastedContentInput } from '../PastedContentInput';
import { ChatAttachmentControls } from '../shared/ChatAttachmentControls';
import { formatFileSize } from '../shared/chatInputAttachmentUtils';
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
  const submitWithLiveDraft = React.useCallback(() => {
    const liveDraft = inputRef.current?.textContent ?? '';
    if (liveDraft !== draft) {
      flushSync(() => {
        onDraftChange(liveDraft);
      });
    }
    onSubmit(liveDraft);
  }, [draft, onDraftChange, onSubmit]);
  const pendingAttachment = useAttachmentStore(
    state => state.attachments[attachmentSessionId] ?? null
  );
  const clearPendingAttachment = useAttachmentStore(state => state.clearPendingAttachment);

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

    return {
      name: sizeLabel ? `${name} (${sizeLabel})` : name,
      subtitle: pendingAttachment.windowName ?? pendingAttachment.appName ?? null,
      icon: pendingAttachment.appIcon ?? null,
    };
  }, [pendingAttachment]);

  const containerClassName = React.useMemo(() => {
    switch (theme?.accentPreset) {
      case 'ocean-mint':
        return 'border-cyan-400/50 bg-cyan-950/20 focus-within:border-teal-300/70 focus-within:ring-teal-400/25';
      case 'sunrise':
        return 'border-orange-300/40 bg-rose-950/18 focus-within:border-orange-200/70 focus-within:ring-rose-300/25';
      case 'blue-sky':
      default:
        return 'border-slate-500/50 bg-slate-700/40 focus-within:border-sky-400/70 focus-within:ring-sky-500/30';
    }
  }, [theme?.accentPreset]);

  const containerStyle = React.useMemo<React.CSSProperties | undefined>(() => {
    if (!theme) {
      return undefined;
    }
    return {
      ...(theme.composerBackground ? { background: theme.composerBackground } : {}),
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
      className={`relative min-h-[142px] rounded-[28px] border px-3 py-3 transition-colors focus-within:ring-2 ${containerClassName}`}
      style={containerStyle}
    >
      {attachedInput ? (
        <div className="px-2 pb-2">
          <NewChatAttachmentChip
            name={attachedInput.name}
            subtitle={attachedInput.subtitle}
            iconSrc={attachedInput.icon}
            onRemove={() => clearPendingAttachment(attachmentSessionId)}
          />
        </div>
      ) : null}

      <PastedContentInput
        value={draft}
        onChange={onDraftChange}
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
        className="h-[92px] w-full resize-none bg-transparent px-3 pb-14 pt-3 text-[15px] leading-6 text-slate-50 outline-none transition-colors placeholder:text-slate-200/80"
        style={inputStyle}
      />

      <div className="absolute inset-x-3 bottom-3 flex items-end justify-between gap-3 px-1">
        <div className="flex flex-col items-start gap-1">
          <div className="flex items-center gap-2">
            <ChatAttachmentControls
              sessionId={attachmentSessionId}
              isInlineLayout={false}
              isSending={launchingText || launchingVoice || initializingSession}
              isStreaming={false}
              showAttachmentSummary={false}
              onSelectSketchClick={onOpenSketch}
            />

            <VoiceWaveButton
              onClick={onStartVoice}
              disabled={launchingVoice || initializingSession}
              recordingState={launchingVoice ? 'connecting' : 'idle'}
              audioLevel={0}
              size={32}
              isVoiceMode={false}
            />
          </div>
        </div>

        <button
          type="button"
          onClick={submitWithLiveDraft}
          disabled={!canSend || launchingText || initializingSession}
          className={`aglit-accent-primary-button inline-flex h-8 w-8 items-center justify-center rounded-full text-white transition-all duration-200 ${
            !canSend || launchingText || initializingSession
              ? 'cursor-not-allowed'
              : 'ring-2 ring-offset-2 ring-offset-slate-950 animate-pulse-glow'
          }`}
          style={{
            ...sendButtonStyle,
            ...((!canSend || launchingText || initializingSession
              ? undefined
              : {
                  boxShadow:
                    '0 0 28px rgb(var(--aglit-theme-primary-rgb, 56 189 248) / 0.55), 0 0 52px -18px rgb(var(--aglit-theme-secondary-rgb, 59 130 246) / 0.7)',
                  borderColor: 'rgb(var(--aglit-theme-primary-rgb, 56 189 248) / 0.44)',
                  ['--tw-ring-color' as any]:
                    'rgb(var(--aglit-theme-primary-rgb, 56 189 248) / 0.6)',
                }) ?? {}),
          }}
          aria-label="Send message"
        >
          <Send size={14} />
        </button>
      </div>
    </div>
  );
});
