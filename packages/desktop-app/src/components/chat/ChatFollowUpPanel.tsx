import {
  type ChangeEvent,
  type KeyboardEvent,
  type RefObject,
  memo,
  useEffect,
  useRef,
  useState,
} from 'react';

import type { Provider, SessionQueuedMessage } from '@aglit-ai/types';
import { ListChecks, Loader2, Mic, Monitor, Paperclip, Send, Square, Upload, X } from 'lucide-react';

import { Dialog } from '../Dialog';
import { PastedContentInput } from './PastedContentInput';

interface ProviderOption {
  value: Provider;
  label: string;
}

type RecordingState = 'idle' | 'recording' | 'processing' | 'error';

interface ChatFollowUpPanelProps {
  providerOptions: ProviderOption[];
  currentProvider?: Provider;
  onProviderChange?: (provider: Provider) => void;
  isSending: boolean;
  isStreaming: boolean;
  showUnsafeWarning: boolean;
  followUpMessage: string;
  placeholder: string;
  onMessageChange: (value: string) => void;
  fileInputRef: RefObject<HTMLInputElement | null>;
  onFileSelect: (event: ChangeEvent<HTMLInputElement>) => void;
  onAttachmentClick: () => void;
  onSelectAppClick?: () => void;
  attachedInput?: {
    name: string;
    sizeLabel?: string | null;
    icon?: string | null;
    subtitle?: string | null;
  } | null;
  onAttachmentRemove?: () => void;
  onAbort?: () => void;
  onMicrophoneClick: () => void;
  recordingState: RecordingState;
  onSendClick: () => void;
  followUpDisabled: boolean;
  followUpHelperText?: string;
  layout?: 'default' | 'inline';
  suggestedFollowUps?: string[];
  onSuggestionClick?: (value: string) => void;
  onQueueClick?: () => void | Promise<void>;
  queueDisabled?: boolean;
  queueing?: boolean;
  queuedMessages?: SessionQueuedMessage[];
  queuedPendingCount?: number;
}

export const ChatFollowUpPanel = memo(function ChatFollowUpPanel({
  providerOptions,
  currentProvider,
  onProviderChange,
  isSending,
  isStreaming,
  showUnsafeWarning,
  followUpMessage,
  placeholder,
  onMessageChange,
  fileInputRef,
  onFileSelect,
  onAttachmentClick,
  onSelectAppClick,
  attachedInput,
  onAttachmentRemove,
  onAbort,
  onMicrophoneClick,
  recordingState,
  onSendClick,
  followUpDisabled,
  followUpHelperText,
  layout = 'default',
  suggestedFollowUps,
  onSuggestionClick,
  onQueueClick,
  queueDisabled,
  queueing = false,
  queuedMessages,
  queuedPendingCount = 0,
}: ChatFollowUpPanelProps) {
  const [queueDialogOpen, setQueueDialogOpen] = useState(false);
  const [attachmentMenuOpen, setAttachmentMenuOpen] = useState(false);
  const attachmentMenuRef = useRef<HTMLDivElement>(null);
  const hasAttachment = Boolean(attachedInput);

  // Close attachment menu when clicking outside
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

  const handleAttachmentButtonClick = () => {
    // If onSelectAppClick is available, show the menu; otherwise, directly open file picker
    if (onSelectAppClick) {
      setAttachmentMenuOpen(prev => !prev);
    } else {
      onAttachmentClick();
    }
  };

  const handleUploadFileClick = () => {
    setAttachmentMenuOpen(false);
    onAttachmentClick();
  };

  const handleSelectAppClick = () => {
    setAttachmentMenuOpen(false);
    onSelectAppClick?.();
  };

  const textareaBaseClasses =
    'w-full bg-slate-700/40 border border-slate-500/50 rounded-xl text-sm text-slate-50 placeholder-slate-200/80 focus:outline-none focus:border-sky-400/70 focus:ring-2 focus:ring-sky-500/30 resize-none shadow-inner transition-colors pointer-events-auto';
  const textareaSizeClasses =
    layout === 'inline'
      ? 'min-h-[6rem] sm:min-h-[7rem] px-3 sm:px-4 pt-3 pb-14'
      : 'h-16 sm:h-20 px-3 sm:px-4 pt-2.5 pb-10';

  const trimmedMessage = followUpMessage.trim();
  const hasSuggestedFollowUps = Array.isArray(suggestedFollowUps) && suggestedFollowUps.length > 0;
  const hasQueuedMessages = Array.isArray(queuedMessages) && queuedMessages.length > 0;
  const canQueueCurrentMessage = !queueing && queueDisabled !== true && trimmedMessage.length > 0;

  const queueCurrentMessage = () => {
    if (!onQueueClick || !canQueueCurrentMessage) {
      return;
    }
    try {
      const maybePromise = onQueueClick();
      if (maybePromise && typeof (maybePromise as Promise<void>).then === 'function') {
        void (maybePromise as Promise<void>).catch(() => {
          // Upstream surfaces error toast; nothing else to do.
        });
      }
    } catch {
      // Upstream surfaces error toast; nothing else to do.
    }
  };

  const handleQueueButton = () => {
    if (canQueueCurrentMessage) {
      queueCurrentMessage();
    } else {
      setQueueDialogOpen(true);
    }
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    // Enter without Shift sends the message
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      if (!followUpDisabled) {
        onSendClick();
      } else if (canQueueCurrentMessage) {
        queueCurrentMessage();
      }
    }
    // Shift+Enter allows new line (handled by PastedContentInput)
  };

  const formatTimestamp = (value: string) => {
    try {
      const date = new Date(value);
      if (Number.isNaN(date.getTime())) {
        return '';
      }
      return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    } catch {
      return '';
    }
  };

  const renderSuggestionChips = () => {
    if (!hasSuggestedFollowUps || !onSuggestionClick) {
      return null;
    }
    return (
      <div className="flex flex-col gap-2">
        <div className="-mx-1 flex overflow-x-auto pb-1">
          <div className="flex flex-nowrap items-center gap-2 px-1">
            {suggestedFollowUps.map((suggestion, index) => (
              <button
                key={`${suggestion}-${index}`}
                type="button"
                onClick={() => onSuggestionClick(suggestion)}
                className="shrink-0 rounded-full border border-sky-500/40 bg-sky-500/10 px-3 py-1.5 text-xs font-medium text-sky-100 transition-colors hover:border-sky-400/70 hover:bg-sky-500/20"
              >
                {`"${suggestion}"`}
              </button>
            ))}
          </div>
        </div>
      </div>
    );
  };

  return (
    <div className="lex-shrink-0 space-y-4">
      {onProviderChange && currentProvider && (
        <div className="flex flex-col gap-2">
          <span className="text-xs font-semibold text-slate-300 uppercase tracking-wide">
            Provider
          </span>
          <div className="flex gap-2 flex-wrap">
            {providerOptions.map(option => (
              <button
                key={option.value}
                onClick={() => onProviderChange(option.value)}
                className={`px-3 py-2 rounded-lg border text-xs font-semibold transition-colors ${
                  currentProvider === option.value
                    ? 'border-blue-400/70 bg-blue-500/20 text-blue-100 shadow-[0_0_14px_rgba(59,130,246,0.25)]'
                    : 'border-slate-600/60 bg-slate-800/60 text-slate-200 hover:border-blue-400/40 hover:text-blue-100'
                }`}
                disabled={isSending || isStreaming}
                type="button"
              >
                {option.label}
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="space-y-2">
        {renderSuggestionChips()}
        {showUnsafeWarning && (
          <div className="px-3 py-2 bg-amber-500/10 border border-amber-500/30 rounded-lg">
            <p className="text-xs text-amber-200/90">
              Please confirm that you are okay with sending this data to{' '}
              {currentProvider === 'claude'
                ? 'Anthropic'
                : currentProvider === 'gemini'
                  ? 'Google'
                  : 'OpenAI'}{' '}
              before sending.
            </p>
          </div>
        )}
        <div className="relative">
          <PastedContentInput
            value={followUpMessage}
            onChange={onMessageChange}
            onKeyDown={handleKeyDown}
            placeholder={placeholder}
            className={`${textareaBaseClasses} ${textareaSizeClasses}`}
          />
          <input
            ref={fileInputRef}
            type="file"
            onChange={onFileSelect}
            className="hidden"
            accept="*/*"
          />

          {/* Invisible blocker to prevent textarea from capturing clicks in button area */}
          <div className="pointer-events-auto absolute bottom-0 left-0 h-16 z-40" />

          <div className="pointer-events-none absolute bottom-3 left-3 z-50 flex items-center gap-2">
            <div ref={attachmentMenuRef} className="relative">
              <button
                onClick={handleAttachmentButtonClick}
                disabled={isSending || isStreaming}
                className={`pointer-events-auto relative inline-flex h-9 w-9 items-center justify-center rounded-full border transition-all disabled:opacity-50 disabled:cursor-not-allowed ${
                  hasAttachment || attachmentMenuOpen
                    ? 'border-sky-400/70 bg-sky-500/20 text-sky-100 shadow-[0_0_14px_rgba(56,189,248,0.35)] hover:bg-sky-500/30 hover:text-white'
                    : 'border-slate-600/60 bg-slate-800/60 text-slate-200 hover:bg-slate-700/80 hover:text-white'
                }`}
                type="button"
                aria-label="Attach content"
                title="Attach content"
              >
                <Paperclip size={16} />
                {hasAttachment ? (
                  <span className="absolute -right-1 -top-1 inline-flex h-2.5 w-2.5 rounded-full bg-sky-400 shadow-[0_0_10px_rgba(56,189,248,0.55)]" />
                ) : null}
              </button>

              {/* Attachment dropdown menu */}
              {attachmentMenuOpen && onSelectAppClick && (
                <div className="pointer-events-auto absolute bottom-full left-0 mb-2 w-48 rounded-lg border border-slate-600/60 bg-slate-800/95 shadow-[0_0_20px_rgba(0,0,0,0.4)] backdrop-blur-sm overflow-hidden">
                  <button
                    type="button"
                    onClick={handleUploadFileClick}
                    className="flex w-full items-center gap-3 px-4 py-2.5 text-sm text-slate-200 transition-colors hover:bg-slate-700/80 hover:text-white"
                  >
                    <Upload size={16} className="text-sky-300" />
                    Upload File
                  </button>
                  <button
                    type="button"
                    onClick={handleSelectAppClick}
                    className="flex w-full items-center gap-3 px-4 py-2.5 text-sm text-slate-200 transition-colors hover:bg-slate-700/80 hover:text-white"
                  >
                    <Monitor size={16} className="text-sky-300" />
                    Capture App
                  </button>
                </div>
              )}
            </div>
            {onQueueClick ? (
              <button
                onClick={handleQueueButton}
                disabled={queueing}
                className="pointer-events-auto relative inline-flex h-9 w-9 items-center justify-center rounded-full border border-slate-600/60 bg-slate-800/60 text-slate-200 transition-all hover:bg-slate-700/80 hover:text-white disabled:cursor-not-allowed disabled:opacity-60"
                type="button"
                aria-label="Add to checklist"
                title="Add to checklist"
              >
                {queueing ? <Loader2 className="h-4 w-4 animate-spin" /> : <ListChecks size={16} />}
                {queuedPendingCount > 0 ? (
                  <span className="absolute -right-1 -top-1 inline-flex min-h-[18px] min-w-[18px] items-center justify-center rounded-full bg-sky-400 px-1 text-[11px] font-semibold text-slate-900 shadow-[0_0_8px_rgba(56,189,248,0.45)]">
                    {queuedPendingCount}
                  </span>
                ) : null}
              </button>
            ) : null}
          </div>

          <div className="pointer-events-none absolute bottom-4 right-3 flex items-center gap-2">
            {onAbort ? (
              <button
                onClick={onAbort}
                className="pointer-events-auto inline-flex h-9 w-9 items-center justify-center rounded-full bg-gradient-to-r from-red-600 via-rose-500 to-orange-400 text-white shadow-[0_0_20px_rgba(248,113,113,0.35)] hover:shadow-[0_0_35px_rgba(248,113,113,0.55)] transition-all"
                type="button"
                aria-label="Terminate request"
              >
                <span className="h-3 w-3 rounded-sm bg-white" />
              </button>
            ) : (
              <>
                <button
                  onClick={onMicrophoneClick}
                  disabled={isSending || isStreaming || recordingState === 'processing'}
                  className={`pointer-events-auto inline-flex h-9 w-9 items-center justify-center rounded-full border border-slate-600/60 transition-all disabled:opacity-50 disabled:cursor-not-allowed ${
                    recordingState === 'recording'
                      ? 'bg-red-600 text-white animate-pulse shadow-[0_0_20px_rgba(220,38,38,0.5)]'
                      : 'bg-slate-800/60 text-slate-200 hover:bg-slate-700/80 hover:text-white'
                  }`}
                  type="button"
                  aria-label={
                    recordingState === 'recording' ? 'Stop recording' : 'Start voice input'
                  }
                  title={recordingState === 'recording' ? 'Stop recording' : 'Start voice input'}
                >
                  {recordingState === 'recording' ? <Square size={16} /> : <Mic size={16} />}
                </button>
                <button
                  onClick={onSendClick}
                  disabled={followUpDisabled}
                  className={`pointer-events-auto inline-flex h-9 w-9 items-center justify-center rounded-full bg-gradient-to-r from-blue-600 via-blue-500 to-sky-500 text-white transition-all duration-200 ${
                    followUpDisabled
                      ? 'cursor-not-allowed shadow-[0_0_14px_rgba(59,130,246,0.35)]'
                      : 'shadow-[0_0_28px_rgba(59,130,246,0.55)] hover:shadow-[0_0_45px_rgba(59,130,246,0.8)] ring-2 ring-offset-2 ring-offset-slate-950 ring-sky-300/60 animate-pulse-glow'
                  }`}
                  type="button"
                  aria-label="Send follow-up"
                >
                  <Send size={16} />
                </button>
              </>
            )}
          </div>
        </div>
        {hasAttachment && attachedInput ? (
          <div className="flex items-center gap-2 rounded-lg border border-sky-400/40 bg-sky-500/10 px-3 py-2 text-xs text-sky-100">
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
            {onAttachmentRemove ? (
              <button
                onClick={onAttachmentRemove}
                type="button"
                className="rounded-full p-1 text-sky-200/80 transition-colors hover:bg-sky-500/20 hover:text-white"
                aria-label="Remove attachment"
                title="Remove attachment"
              >
                <X size={12} />
              </button>
            ) : null}
          </div>
        ) : null}
        {followUpHelperText ? <p className="text-xs text-slate-400">{followUpHelperText}</p> : null}
      </div>
      <Dialog
        isOpen={queueDialogOpen}
        onClose={() => setQueueDialogOpen(false)}
        title="Pending Messages"
        maxWidth="lg"
      >
        <p className="text-sm text-slate-200/80">
          These messages will send after this session ends.
        </p>
        {hasQueuedMessages ? (
          <div className="mt-4 space-y-3">
            {queuedMessages!.map(item => (
              <div
                key={item.id}
                className="rounded-xl border border-slate-700/70 bg-slate-900/80 px-4 py-3 text-sm text-slate-100 shadow-[0_0_18px_rgba(15,23,42,0.55)]"
              >
                <div className="flex items-center justify-between gap-3 text-xs uppercase tracking-wide text-slate-300/80">
                  <span className="flex items-center gap-1">
                    <ListChecks className="h-3 w-3 text-sky-300" />
                    {item.status === 'processing' ? 'Sending…' : 'Pending'}
                  </span>
                  {item.createdAt ? (
                    <span className="font-mono text-slate-400/90">
                      {formatTimestamp(item.createdAt)}
                    </span>
                  ) : null}
                </div>
                <p className="mt-2 text-sm leading-relaxed text-slate-100/90 break-words">
                  {item.content}
                </p>
              </div>
            ))}
          </div>
        ) : (
          <div className="mt-6 rounded-xl border border-slate-700/60 bg-slate-900/80 px-4 py-6 text-center text-sm text-slate-300/80">
            No pending messages yet. Type a follow-up and press Enter while the agent is working to
            stage it here.
          </div>
        )}
      </Dialog>
    </div>
  );
});
