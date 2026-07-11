import { useTypedTranslation } from '@/i18n';

import type { ChangeEvent, ReactNode, RefObject } from 'react';
import { useEffect, useMemo, useRef, useState } from 'react';

import { WELL_KNOWN_APP_IDS } from '@aglit-ai/types';
import { Camera, Mic, Monitor, Paperclip, PencilLine, Upload, Video, X } from 'lucide-react';

import analyticsService from '../../../analytics';
import { useToast } from '../../../hooks/useToast';
import { normalizePendingAttachments, useAttachmentStore } from '../../../stores/attachmentStore';
import { useLiveStreamStore } from '../../../stores/liveStreamStore';
import { AppPickerDialog, type CapturedScreenshot } from '../AppPickerDialog';
import { AudioCaptureDialog, type CapturedAudioClip } from '../AudioCaptureDialog';
import { CameraCaptureDialog, type CapturedCameraPhoto } from '../CameraCaptureDialog';
import { type CapturedVideoClip, VideoCaptureDialog } from '../VideoCaptureDialog';
import {
  SKETCH_APP_ID,
  SKETCH_APP_NAME,
  SKETCH_WINDOW_NAME,
  createSketchCanvasId,
} from '../sketch/sketchConstants';
import {
  buildAttachmentFromAudioCapture,
  buildAttachmentFromCameraCapture,
  buildAttachmentFromFile,
  buildAttachmentFromScreenshot,
  buildAttachmentFromVideoCapture,
  formatFileSize,
  resolveAttachmentPreview,
} from './chatInputAttachmentUtils';

type MobileChatLaunchIntentPayload = {
  type?: unknown;
  sessionId?: unknown;
  createdAt?: unknown;
};

/** Attachment related props - callbacks only; summary is read from the store */
export interface AttachmentProps {
  fileInputRef: RefObject<HTMLInputElement | null>;
  onFileSelect: (event: ChangeEvent<HTMLInputElement>) => void;
  onAttachmentClick: () => void;
  onSelectAppClick?: () => void;
  onSelectCameraClick?: () => void;
  onSelectAudioClick?: () => void;
  onSelectVideoClick?: () => void;
  onSelectSketchClick?: () => void;
  onAttachmentRemove?: () => void;
}

interface ChatAttachmentControlsProps {
  sessionId: string;
  isInlineLayout: boolean;
  isSending: boolean;
  isStreaming: boolean;
  buttonVariant?: 'icon' | 'pill';
  buttonTone?: 'default' | 'light';
  buttonLabel?: string;
  iconButtonSizeClass?: string;
  attachmentOverride?: AttachmentProps;
  allowAppCapture?: boolean;
  allowCameraCapture?: boolean;
  allowAudioCapture?: boolean;
  allowVideoCapture?: boolean;
  allowSketchCapture?: boolean;
  onSelectSketchClick?: () => void;
  showAttachmentSummary?: boolean;
  renderTrailing?: ReactNode;
}

const resolveAttachmentSelectionType = (
  attachment: Partial<{ appId: string; mimeType: string }>
): 'file' | 'image' | 'camera' | 'audio' | 'video' | 'sketch' => {
  const appId = typeof attachment.appId === 'string' ? attachment.appId.trim().toLowerCase() : '';
  if (appId === SKETCH_APP_ID) return 'sketch';
  if (appId === 'camera') return 'camera';
  if (appId === 'microphone') return 'audio';
  if (appId === 'camera-video') return 'video';
  const mimeType =
    typeof attachment.mimeType === 'string' ? attachment.mimeType.trim().toLowerCase() : '';
  if (mimeType.startsWith('image/')) return 'image';
  if (mimeType.startsWith('audio/')) return 'audio';
  if (mimeType.startsWith('video/')) return 'video';
  return 'file';
};

export function ChatAttachmentControls({
  sessionId,
  isInlineLayout,
  isSending,
  isStreaming,
  buttonVariant = 'icon',
  buttonTone = 'default',
  buttonLabel,
  iconButtonSizeClass: iconButtonSizeClassOverride,
  attachmentOverride,
  allowAppCapture = true,
  allowCameraCapture = true,
  allowAudioCapture = true,
  allowVideoCapture = true,
  allowSketchCapture = true,
  onSelectSketchClick,
  showAttachmentSummary = true,
  renderTrailing,
}: ChatAttachmentControlsProps) {
  const { t } = useTypedTranslation();
  const { error: showError, info: showInfo } = useToast();
  const [attachmentMenuOpen, setAttachmentMenuOpen] = useState(false);
  const [appPickerOpen, setAppPickerOpen] = useState(false);
  const [cameraCaptureOpen, setCameraCaptureOpen] = useState(false);
  const [audioCaptureOpen, setAudioCaptureOpen] = useState(false);
  const [videoCaptureOpen, setVideoCaptureOpen] = useState(false);
  const attachmentMenuRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const lastHandledAttachmentIntentRef = useRef<string | null>(null);

  const pendingAttachments = useAttachmentStore(state =>
    normalizePendingAttachments(state.attachments[sessionId])
  );
  const pendingAttachment = pendingAttachments[0] ?? null;
  const setPendingAttachment = useAttachmentStore(state => state.setPendingAttachment);
  const addPendingAttachments = useAttachmentStore(state => state.addPendingAttachments);
  const clearPendingAttachment = useAttachmentStore(state => state.clearPendingAttachment);
  const trackAttachmentEvent = (eventName: string, params?: Record<string, unknown>) => {
    analyticsService.trackEvent(eventName, {
      session_id: sessionId,
      ...params,
    });
  };
  const trackInputTypeUsed = (
    inputType: 'file' | 'image' | 'camera' | 'audio' | 'video' | 'sketch',
    source: string
  ) => {
    trackAttachmentEvent('chat_input_type_used', {
      input_type: inputType,
      source,
    });
  };
  const openLocalAttachmentLiveStream = (
    attachment: {
      name?: string;
      mimeType?: string;
      previewUrl?: string | null;
      appIcon?: string | null;
    },
    inputType: 'camera' | 'audio' | 'video',
    appName: string
  ) => {
    const normalizedSessionId = sessionId.trim();
    if (!normalizedSessionId) {
      return;
    }
    const previewPath =
      typeof attachment.previewUrl === 'string' && attachment.previewUrl.trim().length > 0
        ? attachment.previewUrl
        : null;
    if (!previewPath) {
      return;
    }

    const now = Date.now();
    const streamId = `${inputType}-attachment-${now.toString(36)}`;
    const displayName =
      typeof attachment.name === 'string' && attachment.name.trim().length > 0
        ? attachment.name.trim()
        : `${inputType}-capture`;
    const mimeType =
      typeof attachment.mimeType === 'string' && attachment.mimeType.trim().length > 0
        ? attachment.mimeType.trim()
        : inputType === 'audio'
          ? 'audio/webm'
          : inputType === 'video'
            ? 'video/webm'
            : 'image/png';

    useLiveStreamStore.getState().updateStream(normalizedSessionId, {
      streamId,
      appId: WELL_KNOWN_APP_IDS.FILE,
      appName,
      appIcon: attachment.appIcon ?? null,
      windowId: displayName,
      windowName: displayName,
      sessionId: normalizedSessionId,
      agentId: 'local',
      timestamp: now,
      createdAt: now,
      updatedAt: now,
      status: 'running',
      frames: [
        {
          type: 'file',
          operation: 'create',
          summary: `${appName} capture attached`,
          after: previewPath,
          timestamp: now,
          metadata: {
            mimeType,
            filePath: previewPath,
            source: 'chat_attachment_capture',
            inputType,
          },
        },
      ],
      annotations: [],
    });

    window.dispatchEvent(
      new CustomEvent(`aglit-session-event-${normalizedSessionId}`, {
        detail: { type: 'live_stream_expand', streamId },
      })
    );
  };

  const attachedInput = useMemo(() => {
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
      name,
      sizeLabel,
      icon: preview.src,
      showPreviewIcon: preview.isImagePreview,
      subtitle: pendingAttachment.windowName ?? pendingAttachment.appName ?? null,
    };
  }, [pendingAttachment]);
  const hasAttachment = pendingAttachments.length > 0;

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
    const attachments = [];
    let failedCount = 0;
    for (const file of Array.from(files)) {
      const result = buildAttachmentFromFile(file);
      if ('error' in result) {
        failedCount += 1;
        continue;
      }
      attachments.push(result.attachment);
    }
    if (attachments.length === 0) {
      trackAttachmentEvent('chat_attachment_failed', {
        source: 'file_upload',
        failed_count: failedCount,
      });
      showError(failedCount > 1 ? 'Could not attach those files.' : 'Attachment error');
      event.target.value = '';
      clearPendingAttachment(sessionId);
      return;
    }
    addPendingAttachments(sessionId, attachments);
    const attachmentType = attachments.some(attachment =>
      attachment.mimeType.toLowerCase().startsWith('image/')
    )
      ? 'image'
      : resolveAttachmentSelectionType(attachments[0]!);
    trackAttachmentEvent('chat_attachment_selected', {
      source: 'file_upload',
      attachment_type: attachmentType,
      attachment_count: attachments.length,
    });
    trackInputTypeUsed(attachmentType, 'file_upload');
    event.target.value = '';
  };

  const handleAttachmentCapturedInternal = (screenshot: CapturedScreenshot) => {
    const result = buildAttachmentFromScreenshot(screenshot);
    if ('error' in result) {
      trackAttachmentEvent('chat_attachment_failed', {
        source: 'app_capture',
      });
      showError(result.error ?? 'Attachment error');
      return;
    }
    setPendingAttachment(sessionId, result.attachment);
    const attachmentType = resolveAttachmentSelectionType(result.attachment);
    trackAttachmentEvent('chat_attachment_selected', {
      source: 'app_capture',
      attachment_type: attachmentType,
    });
    trackInputTypeUsed(attachmentType, 'app_capture');
    setAppPickerOpen(false);
  };

  const handleCameraCapturedInternal = (photo: CapturedCameraPhoto) => {
    const result = buildAttachmentFromCameraCapture(photo);
    if ('error' in result) {
      trackAttachmentEvent('chat_camera_capture_failed', {
        source: 'attachment_menu',
      });
      showError(result.error ?? 'Attachment error');
      return;
    }
    setPendingAttachment(sessionId, result.attachment);
    const attachmentType = resolveAttachmentSelectionType(result.attachment);
    trackAttachmentEvent('chat_attachment_selected', {
      source: 'camera_capture',
      attachment_type: attachmentType,
    });
    trackInputTypeUsed(attachmentType, 'camera_capture');
    trackAttachmentEvent('chat_camera_capture_completed');
    openLocalAttachmentLiveStream(result.attachment, 'camera', 'Camera');
    setCameraCaptureOpen(false);
  };

  const handleAudioCapturedInternal = (clip: CapturedAudioClip) => {
    const result = buildAttachmentFromAudioCapture(clip);
    if ('error' in result) {
      trackAttachmentEvent('chat_attachment_failed', {
        source: 'audio_capture',
      });
      showError(result.error ?? 'Attachment error');
      return;
    }
    setPendingAttachment(sessionId, result.attachment);
    const attachmentType = resolveAttachmentSelectionType(result.attachment);
    trackAttachmentEvent('chat_attachment_selected', {
      source: 'audio_capture',
      attachment_type: attachmentType,
    });
    trackInputTypeUsed(attachmentType, 'audio_capture');
    openLocalAttachmentLiveStream(result.attachment, 'audio', 'Microphone');
    setAudioCaptureOpen(false);
  };

  const handleVideoCapturedInternal = (clip: CapturedVideoClip) => {
    const result = buildAttachmentFromVideoCapture(clip);
    if ('error' in result) {
      trackAttachmentEvent('chat_attachment_failed', {
        source: 'video_capture',
      });
      showError(result.error ?? 'Attachment error');
      return;
    }
    setPendingAttachment(sessionId, result.attachment);
    const attachmentType = resolveAttachmentSelectionType(result.attachment);
    trackAttachmentEvent('chat_attachment_selected', {
      source: 'video_capture',
      attachment_type: attachmentType,
    });
    trackInputTypeUsed(attachmentType, 'video_capture');
    openLocalAttachmentLiveStream(result.attachment, 'video', 'Video');
    setVideoCaptureOpen(false);
  };

  const defaultAttachment: AttachmentProps = useMemo(
    () => ({
      fileInputRef,
      onFileSelect: handleFileSelectInternal,
      onAttachmentClick: () => fileInputRef.current?.click(),
      onSelectAppClick: () => setAppPickerOpen(true),
      onSelectCameraClick: () => setCameraCaptureOpen(true),
      onSelectAudioClick: () => setAudioCaptureOpen(true),
      onSelectVideoClick: () => setVideoCaptureOpen(true),
      onAttachmentRemove: () => clearPendingAttachment(sessionId),
    }),
    [clearPendingAttachment, sessionId]
  );

  const resolvedAttachment = attachmentOverride ?? defaultAttachment;
  const hasAppCaptureOption =
    allowAppCapture && Boolean(resolvedAttachment?.onSelectAppClick ?? true);
  const hasCameraCaptureOption =
    allowCameraCapture && Boolean(resolvedAttachment?.onSelectCameraClick ?? true);
  const hasAudioCaptureOption =
    allowAudioCapture && Boolean(resolvedAttachment?.onSelectAudioClick ?? true);
  const hasVideoCaptureOption =
    allowVideoCapture && Boolean(resolvedAttachment?.onSelectVideoClick ?? true);
  const hasSketchCaptureOption =
    allowSketchCapture && Boolean(resolvedAttachment?.onSelectSketchClick ?? true);
  const hasAttachmentMenuOptions =
    hasAppCaptureOption ||
    hasCameraCaptureOption ||
    hasAudioCaptureOption ||
    hasVideoCaptureOption ||
    hasSketchCaptureOption;
  const isPillVariant = buttonVariant === 'pill';
  const isLightTone = buttonTone === 'light';
  const iconButtonSizeClass = iconButtonSizeClassOverride ?? (isInlineLayout ? 'h-8 w-8' : 'h-9 w-9');
  const attachmentButtonClasses = isPillVariant
    ? `relative inline-flex h-10 items-center gap-2 rounded-full border px-3 text-sm font-medium transition-all disabled:opacity-50 disabled:cursor-not-allowed ${
        hasAttachment || attachmentMenuOpen
          ? 'border-slate-400/80 bg-slate-100 text-slate-800 shadow-[0_10px_24px_rgba(15,23,42,0.10)] hover:bg-slate-200 dark:border-white/20 dark:bg-slate-800/80 dark:text-slate-100 dark:hover:bg-slate-700'
          : 'border-slate-300/80 bg-white/90 text-slate-700 hover:bg-slate-100 dark:border-white/10 dark:bg-slate-900/80 dark:text-slate-200 dark:hover:bg-slate-800'
      }`
    : `relative inline-flex ${iconButtonSizeClass} items-center justify-center rounded-full border transition-all disabled:opacity-50 disabled:cursor-not-allowed ${
        hasAttachment || attachmentMenuOpen
          ? isLightTone
            ? 'border-slate-300/90 bg-slate-100 text-slate-700 shadow-[0_10px_24px_rgba(15,23,42,0.10)] hover:bg-slate-200 dark:border-white/20 dark:bg-slate-800/80 dark:text-slate-100 dark:hover:bg-slate-700'
            : 'border-slate-500/70 bg-slate-700/70 text-slate-100 shadow-[0_10px_24px_rgba(0,0,0,0.22)] hover:bg-slate-700 hover:text-white'
          : isLightTone
            ? 'border-slate-300/80 bg-white text-slate-700 hover:bg-slate-100 dark:border-white/10 dark:bg-slate-900/80 dark:text-slate-200 dark:hover:bg-slate-800'
            : 'border-slate-600/60 bg-slate-800/60 text-slate-200 hover:bg-slate-700/80 hover:text-white'
      }`;

  const handleAttachmentButtonClick = () => {
    if (hasAttachmentMenuOptions) {
      setAttachmentMenuOpen(prev => {
        const next = !prev;
        trackAttachmentEvent('chat_attachment_menu_toggled', {
          is_open: next ? 1 : 0,
        });
        return next;
      });
      return;
    }
    if (resolvedAttachment?.onAttachmentClick) {
      trackAttachmentEvent('chat_attachment_picker_selected', { picker: 'file_upload' });
      resolvedAttachment.onAttachmentClick();
      return;
    }
    trackAttachmentEvent('chat_attachment_picker_selected', { picker: 'file_upload' });
    fileInputRef.current?.click();
  };

  const handleUploadFileClick = () => {
    setAttachmentMenuOpen(false);
    trackAttachmentEvent('chat_attachment_picker_selected', { picker: 'file_upload' });
    if (resolvedAttachment?.onAttachmentClick) {
      resolvedAttachment.onAttachmentClick();
    } else {
      fileInputRef.current?.click();
    }
  };

  const handleSelectAppClick = () => {
    setAttachmentMenuOpen(false);
    trackAttachmentEvent('chat_attachment_picker_selected', { picker: 'app_capture' });
    if (resolvedAttachment?.onSelectAppClick) {
      resolvedAttachment.onSelectAppClick();
    } else {
      setAppPickerOpen(true);
    }
  };

  const handleSelectCameraClick = () => {
    setAttachmentMenuOpen(false);
    trackAttachmentEvent('chat_camera_capture_requested', { source: 'attachment_menu' });
    if (resolvedAttachment?.onSelectCameraClick) {
      resolvedAttachment.onSelectCameraClick();
    } else {
      setCameraCaptureOpen(true);
    }
  };

  const handleSelectAudioClick = () => {
    setAttachmentMenuOpen(false);
    trackAttachmentEvent('chat_attachment_picker_selected', { picker: 'audio_capture' });
    if (resolvedAttachment?.onSelectAudioClick) {
      resolvedAttachment.onSelectAudioClick();
    } else {
      setAudioCaptureOpen(true);
    }
  };

  const handleSelectVideoClick = () => {
    setAttachmentMenuOpen(false);
    trackAttachmentEvent('chat_attachment_picker_selected', { picker: 'video_capture' });
    if (resolvedAttachment?.onSelectVideoClick) {
      resolvedAttachment.onSelectVideoClick();
    } else {
      setVideoCaptureOpen(true);
    }
  };

  const handleSelectSketchClick = () => {
    setAttachmentMenuOpen(false);
    trackAttachmentEvent('chat_sketch_opened', { source: 'attachment_menu' });
    if (onSelectSketchClick) {
      onSelectSketchClick();
      return;
    }
    if (resolvedAttachment?.onSelectSketchClick) {
      resolvedAttachment.onSelectSketchClick();
      return;
    }

    const normalizedSessionId = sessionId.trim();
    if (!normalizedSessionId) {
      showError('A chat session is required to open Sketch.');
      return;
    }

    const canvasId = createSketchCanvasId();
    const streamId = canvasId;
    const now = Date.now();
    const displayCanvasSuffix = canvasId.slice(-8);

    useLiveStreamStore.getState().updateStream(normalizedSessionId, {
      streamId,
      appId: SKETCH_APP_ID,
      appName: SKETCH_APP_NAME,
      windowId: streamId,
      windowName: `${SKETCH_WINDOW_NAME} (${displayCanvasSuffix})`,
      sessionId: normalizedSessionId,
      agentId: 'local',
      timestamp: now,
      createdAt: now,
      updatedAt: now,
      status: 'running',
      frames: [],
      annotations: [],
    });

    window.dispatchEvent(
      new CustomEvent(`aglit-session-event-${normalizedSessionId}`, {
        detail: { type: 'live_stream_expand', streamId },
      })
    );
    trackInputTypeUsed('sketch', 'attachment_menu');
    showInfo('Sketch opened. Draw, then click "Attach Sketch" in the stream header.');
  };

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }

    const maybeOpenAttachmentMenu = (payload: MobileChatLaunchIntentPayload | null | undefined) => {
      if (!payload || payload.type !== 'attachments' || payload.sessionId !== sessionId) {
        return;
      }
      const createdAt = typeof payload.createdAt === 'number' ? payload.createdAt : Date.now();
      if (Date.now() - createdAt > 120_000) {
        return;
      }
      const intentKey = `${sessionId}:attachments:${createdAt}`;
      if (lastHandledAttachmentIntentRef.current === intentKey) {
        return;
      }
      lastHandledAttachmentIntentRef.current = intentKey;
      requestAnimationFrame(() => {
        if (hasAttachmentMenuOptions) {
          setAttachmentMenuOpen(true);
        } else if (resolvedAttachment?.onAttachmentClick) {
          resolvedAttachment.onAttachmentClick();
        }
      });
      try {
        delete (window as any).__AGLIT_MOBILE_CHAT_LAUNCH_INTENT__;
      } catch {
        (window as any).__AGLIT_MOBILE_CHAT_LAUNCH_INTENT__ = null;
      }
    };

    maybeOpenAttachmentMenu((window as any).__AGLIT_MOBILE_CHAT_LAUNCH_INTENT__);

    const handleLaunchIntent = (event: Event) => {
      maybeOpenAttachmentMenu((event as CustomEvent<MobileChatLaunchIntentPayload>).detail);
    };
    window.addEventListener('aglitMobileChatLaunchIntent', handleLaunchIntent);
    return () => {
      window.removeEventListener('aglitMobileChatLaunchIntent', handleLaunchIntent);
    };
  }, [hasAttachmentMenuOptions, resolvedAttachment, sessionId]);

  return (
    <>
      <div className="flex items-center gap-1">
        <div
          ref={attachmentMenuRef}
          className="relative"
          data-chat-attachment-controls="true"
        >
          <button
            onClick={handleAttachmentButtonClick}
            disabled={isSending || isStreaming}
            className={attachmentButtonClasses}
            type="button"
            data-chat-attachment-trigger="true"
            aria-label={t('chat.attachContent')}
            title={t('chat.attachContent')}
          >
            <Paperclip size={14} />
            {isPillVariant ? <span>{buttonLabel ?? t('chat.attachContent')}</span> : null}
            {hasAttachment ? (
              <span className="absolute -right-1 -top-1 inline-flex h-2 w-2 rounded-full bg-slate-400 shadow-[0_0_10px_rgba(148,163,184,0.45)]" />
            ) : null}
          </button>

          {attachmentMenuOpen && hasAttachmentMenuOptions && (
            <div className="absolute bottom-full left-0 mb-2 w-48 rounded-lg border border-slate-600/60 bg-slate-800/95 shadow-[0_0_20px_rgba(0,0,0,0.4)] backdrop-blur-sm overflow-hidden z-50">
              <button
                type="button"
                onClick={handleUploadFileClick}
                className="flex w-full items-center gap-3 px-4 py-2.5 text-sm text-slate-200 transition-colors hover:bg-slate-700/80 hover:text-white"
              >
                <Upload size={16} className="text-slate-300" />
                {t('chat.uploadFile')}
              </button>
              {hasAppCaptureOption ? (
                <button
                  type="button"
                  onClick={handleSelectAppClick}
                  className="flex w-full items-center gap-3 px-4 py-2.5 text-sm text-slate-200 transition-colors hover:bg-slate-700/80 hover:text-white"
                >
                  <Monitor size={16} className="text-slate-300" />
                  {t('chat.captureApp')}
                </button>
              ) : null}
              {hasCameraCaptureOption ? (
                <button
                  type="button"
                  onClick={handleSelectCameraClick}
                  className="flex w-full items-center gap-3 px-4 py-2.5 text-sm text-slate-200 transition-colors hover:bg-slate-700/80 hover:text-white"
                >
                  <Camera size={16} className="text-slate-300" />
                  {t('chat.captureCamera')}
                </button>
              ) : null}
              {hasAudioCaptureOption ? (
                <button
                  type="button"
                  onClick={handleSelectAudioClick}
                  className="flex w-full items-center gap-3 px-4 py-2.5 text-sm text-slate-200 transition-colors hover:bg-slate-700/80 hover:text-white"
                >
                  <Mic size={16} className="text-slate-300" />
                  {t('chat.captureAudio')}
                </button>
              ) : null}
              {hasVideoCaptureOption ? (
                <button
                  type="button"
                  onClick={handleSelectVideoClick}
                  className="flex w-full items-center gap-3 px-4 py-2.5 text-sm text-slate-200 transition-colors hover:bg-slate-700/80 hover:text-white"
                >
                  <Video size={16} className="text-slate-300" />
                  {t('chat.captureVideo')}
                </button>
              ) : null}
              {hasSketchCaptureOption ? (
                <button
                  type="button"
                  onClick={handleSelectSketchClick}
                  className="flex w-full items-center gap-3 px-4 py-2.5 text-sm text-slate-200 transition-colors hover:bg-slate-700/80 hover:text-white"
                >
                  <PencilLine size={16} className="text-slate-300" />
                  {t('chat.sketchPad')}
                </button>
              ) : null}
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
        multiple
      />

      {showAttachmentSummary && hasAttachment && attachedInput ? (
        <div
          className={`flex items-center gap-2 rounded-lg border border-slate-500/40 bg-slate-800/60 text-xs text-slate-100 ${isInlineLayout ? 'px-2 py-1' : 'px-3 py-2'}`}
        >
          {attachedInput.icon && attachedInput.showPreviewIcon ? (
            <img
              src={attachedInput.icon}
              alt=""
              className="h-12 w-16 flex-shrink-0 rounded-md border border-slate-500/40 bg-slate-950 object-cover"
            />
          ) : attachedInput.icon ? (
            <img
              src={attachedInput.icon}
              alt=""
              className="h-6 w-6 flex-shrink-0 rounded-lg border border-slate-500/40 object-contain"
            />
          ) : (
            <Paperclip size={14} className="flex-shrink-0 text-slate-300" />
          )}
          <div className="flex-1 min-w-0">
            <span className="block truncate">{attachedInput.name}</span>
            {attachedInput.subtitle ? (
              <span className="block truncate text-[11px] text-slate-300/70">
                {attachedInput.subtitle}
              </span>
            ) : null}
          </div>
          {attachedInput.sizeLabel ? (
            <span className="text-[11px] text-slate-300/80">{attachedInput.sizeLabel}</span>
          ) : null}
          {resolvedAttachment.onAttachmentRemove ? (
            <button
              onClick={resolvedAttachment.onAttachmentRemove}
              onClickCapture={() => {
                trackAttachmentEvent('chat_attachment_removed');
              }}
              type="button"
              className="rounded-full p-1 text-slate-300/80 transition-colors hover:bg-slate-700/80 hover:text-white"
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
      />
      <CameraCaptureDialog
        isOpen={cameraCaptureOpen}
        onClose={() => setCameraCaptureOpen(false)}
        onPhotoCaptured={handleCameraCapturedInternal}
      />
      <AudioCaptureDialog
        isOpen={audioCaptureOpen}
        onClose={() => setAudioCaptureOpen(false)}
        onAudioCaptured={handleAudioCapturedInternal}
      />
      <VideoCaptureDialog
        isOpen={videoCaptureOpen}
        onClose={() => setVideoCaptureOpen(false)}
        onVideoCaptured={handleVideoCapturedInternal}
      />
    </>
  );
}
