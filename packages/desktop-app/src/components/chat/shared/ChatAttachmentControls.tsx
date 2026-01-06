import { useTypedTranslation } from '@/i18n';

import type { ChangeEvent, ReactNode, RefObject } from 'react';
import { useEffect, useMemo, useRef, useState } from 'react';

import { Monitor, Paperclip, Upload, X } from 'lucide-react';

import { useToast } from '../../../hooks/useToast';
import { useAttachmentStore } from '../../../stores/attachmentStore';
import { AppPickerDialog, type CapturedScreenshot } from '../AppPickerDialog';
import {
  MAX_ATTACHMENT_BYTES,
  buildAttachmentFromFile,
  buildAttachmentFromScreenshot,
  formatFileSize,
} from './chatInputAttachmentUtils';

/** Attachment related props - callbacks only; summary is read from the store */
export interface AttachmentProps {
  fileInputRef: RefObject<HTMLInputElement | null>;
  onFileSelect: (event: ChangeEvent<HTMLInputElement>) => void;
  onAttachmentClick: () => void;
  onSelectAppClick?: () => void;
  onAttachmentRemove?: () => void;
}

interface ChatAttachmentControlsProps {
  sessionId: string;
  isInlineLayout: boolean;
  isSending: boolean;
  isStreaming: boolean;
  attachmentOverride?: AttachmentProps;
  renderTrailing?: ReactNode;
}

export function ChatAttachmentControls({
  sessionId,
  isInlineLayout,
  isSending,
  isStreaming,
  attachmentOverride,
  renderTrailing,
}: ChatAttachmentControlsProps) {
  const { t } = useTypedTranslation();
  const { error: showError } = useToast();
  const [attachmentMenuOpen, setAttachmentMenuOpen] = useState(false);
  const [appPickerOpen, setAppPickerOpen] = useState(false);
  const attachmentMenuRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const getAttachmentSummary = useAttachmentStore(state => state.getAttachmentSummary);
  const setPendingAttachment = useAttachmentStore(state => state.setPendingAttachment);
  const clearPendingAttachment = useAttachmentStore(state => state.clearPendingAttachment);

  const attachedInput = useMemo(
    () => getAttachmentSummary(sessionId),
    [getAttachmentSummary, sessionId]
  );
  const hasAttachment = Boolean(attachedInput);

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (attachmentMenuRef.current && !attachmentMenuRef.current.contains(event.target as Node)) {
        setAttachmentMenuOpen(false);
      }
    };

    if (attachmentMenuOpen) {
      document.addEventListener('mousedown', handleClickOutside);
    }
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, [attachmentMenuOpen]);

  const handleFileSelectInternal = (event: ChangeEvent<HTMLInputElement>) => {
    const files = event.target.files;
    if (!files || files.length === 0) {
      return;
    }
    const file = files[0];
    const result = buildAttachmentFromFile(file);
    if ('error' in result) {
      showError(result.error ?? 'Attachment error');
      event.target.value = '';
      clearPendingAttachment(sessionId);
      return;
    }
    setPendingAttachment(sessionId, result.attachment);
    event.target.value = '';
  };

  const handleAttachmentCapturedInternal = (screenshot: CapturedScreenshot) => {
    const result = buildAttachmentFromScreenshot(screenshot);
    if ('error' in result) {
      showError(result.error ?? 'Attachment error');
      return;
    }
    setPendingAttachment(sessionId, result.attachment);
    setAppPickerOpen(false);
  };

  const defaultAttachment: AttachmentProps = useMemo(
    () => ({
      fileInputRef,
      onFileSelect: handleFileSelectInternal,
      onAttachmentClick: () => fileInputRef.current?.click(),
      onSelectAppClick: () => setAppPickerOpen(true),
      onAttachmentRemove: () => clearPendingAttachment(sessionId),
    }),
    [clearPendingAttachment, sessionId]
  );

  const resolvedAttachment = attachmentOverride ?? defaultAttachment;

  const handleAttachmentButtonClick = () => {
    const hasAppCapture = Boolean(resolvedAttachment?.onSelectAppClick ?? true);
    if (hasAppCapture) {
      setAttachmentMenuOpen(prev => !prev);
      return;
    }
    if (resolvedAttachment?.onAttachmentClick) {
      resolvedAttachment.onAttachmentClick();
      return;
    }
    fileInputRef.current?.click();
  };

  const handleUploadFileClick = () => {
    setAttachmentMenuOpen(false);
    if (resolvedAttachment?.onAttachmentClick) {
      resolvedAttachment.onAttachmentClick();
    } else {
      fileInputRef.current?.click();
    }
  };

  const handleSelectAppClick = () => {
    setAttachmentMenuOpen(false);
    if (resolvedAttachment?.onSelectAppClick) {
      resolvedAttachment.onSelectAppClick();
    } else {
      setAppPickerOpen(true);
    }
  };

  return (
    <>
      <div className="flex items-center gap-1">
        <div ref={attachmentMenuRef} className="relative">
          <button
            onClick={handleAttachmentButtonClick}
            disabled={isSending || isStreaming}
            className={`relative inline-flex h-8 w-8 items-center justify-center rounded-full border transition-all disabled:opacity-50 disabled:cursor-not-allowed ${
              hasAttachment || attachmentMenuOpen
                ? 'border-sky-400/70 bg-sky-500/20 text-sky-100 shadow-[0_0_14px_rgba(56,189,248,0.35)] hover:bg-sky-500/30 hover:text-white'
                : 'border-slate-600/60 bg-slate-800/60 text-slate-200 hover:bg-slate-700/80 hover:text-white'
            }`}
            type="button"
            aria-label={t('chat.attachContent')}
            title={t('chat.attachContent')}
          >
            <Paperclip size={14} />
            {hasAttachment ? (
              <span className="absolute -right-1 -top-1 inline-flex h-2 w-2 rounded-full bg-sky-400 shadow-[0_0_10px_rgba(56,189,248,0.55)]" />
            ) : null}
          </button>

          {attachmentMenuOpen && resolvedAttachment.onSelectAppClick && (
            <div className="absolute bottom-full left-0 mb-2 w-48 rounded-lg border border-slate-600/60 bg-slate-800/95 shadow-[0_0_20px_rgba(0,0,0,0.4)] backdrop-blur-sm overflow-hidden z-50">
              <button
                type="button"
                onClick={handleUploadFileClick}
                className="flex w-full items-center gap-3 px-4 py-2.5 text-sm text-slate-200 transition-colors hover:bg-slate-700/80 hover:text-white"
              >
                <Upload size={16} className="text-sky-300" />
                {t('chat.uploadFile')}
              </button>
              <button
                type="button"
                onClick={handleSelectAppClick}
                className="flex w-full items-center gap-3 px-4 py-2.5 text-sm text-slate-200 transition-colors hover:bg-slate-700/80 hover:text-white"
              >
                <Monitor size={16} className="text-sky-300" />
                {t('chat.captureApp')}
              </button>
            </div>
          )}
        </div>

        {renderTrailing}
      </div>

      <input
        ref={resolvedAttachment.fileInputRef}
        type="file"
        onChange={resolvedAttachment.onFileSelect}
        className="hidden"
        accept="*/*"
      />

      {hasAttachment && attachedInput ? (
        <div
          className={`flex items-center gap-2 rounded-lg border border-sky-400/40 bg-sky-500/10 text-xs text-sky-100 ${isInlineLayout ? 'px-2 py-1' : 'px-3 py-2'}`}
        >
          {attachedInput.icon ? (
            <img
              src={attachedInput.icon}
              alt=""
              className="h-6 w-6 flex-shrink-0 rounded-lg object-contain border border-sky-400/40"
            />
          ) : (
            <Paperclip size={14} className="flex-shrink-0 text-sky-200" />
          )}
          <div className="flex-1 min-w-0">
            <span className="block truncate">{attachedInput.name}</span>
            {attachedInput.subtitle ? (
              <span className="block truncate text-[11px] text-sky-200/70">
                {attachedInput.subtitle}
              </span>
            ) : null}
          </div>
          {attachedInput.sizeLabel ? (
            <span className="text-[11px] text-sky-200/80">{attachedInput.sizeLabel}</span>
          ) : null}
          {resolvedAttachment.onAttachmentRemove ? (
            <button
              onClick={resolvedAttachment.onAttachmentRemove}
              type="button"
              className="rounded-full p-1 text-sky-200/80 transition-colors hover:bg-sky-500/20 hover:text-white"
              aria-label={t('chat.removeAttachment')}
              title={t('chat.removeAttachment')}
            >
              <X size={12} />
            </button>
          ) : null}
        </div>
      ) : null}

      <AppPickerDialog
        isOpen={appPickerOpen}
        onClose={() => setAppPickerOpen(false)}
        onScreenshotCaptured={handleAttachmentCapturedInternal}
        helperText={t('chat.captureSizeLimit', { size: formatFileSize(MAX_ATTACHMENT_BYTES) })}
      />
    </>
  );
}
