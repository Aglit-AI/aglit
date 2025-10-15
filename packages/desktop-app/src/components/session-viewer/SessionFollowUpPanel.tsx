import type { ChangeEvent, RefObject } from 'react';

import { Mic, Paperclip, Send, Square } from 'lucide-react';

interface ProviderOption {
  value: 'claude' | 'codex';
  label: string;
}

type RecordingState = 'idle' | 'recording' | 'processing' | 'error';

interface SessionFollowUpPanelProps {
  providerOptions: ProviderOption[];
  currentProvider?: 'claude' | 'codex';
  onProviderChange?: (provider: 'claude' | 'codex') => void;
  isSending: boolean;
  isStreaming: boolean;
  showUnsafeWarning: boolean;
  followUpMessage: string;
  placeholder: string;
  onMessageChange: (value: string) => void;
  fileInputRef: RefObject<HTMLInputElement>;
  onFileSelect: (event: ChangeEvent<HTMLInputElement>) => void;
  onAttachmentClick: () => void;
  onAbort?: () => void;
  onMicrophoneClick: () => void;
  recordingState: RecordingState;
  onSendClick: () => void;
  followUpDisabled: boolean;
  followUpHelperText?: string;
  layout?: 'default' | 'inline';
}

export function SessionFollowUpPanel({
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
  onAbort,
  onMicrophoneClick,
  recordingState,
  onSendClick,
  followUpDisabled,
  followUpHelperText,
  layout = 'default',
}: SessionFollowUpPanelProps) {
  const textareaBaseClasses =
    'w-full bg-slate-800/60 border border-slate-600/50 rounded-lg text-slate-200 placeholder-slate-400/60 focus:outline-none focus:border-blue-400/60 focus:ring-2 focus:ring-blue-500/20 resize-none';
  const textareaSizeClasses =
    layout === 'inline'
      ? 'min-h-[7.5rem] sm:min-h-[9rem] pr-24 pl-4 py-4'
      : 'h-20 sm:h-28 pr-24 pl-4 py-3';

  if (layout === 'inline') {
    return (
      <div className="border-t border-slate-700 bg-slate-900/80 p-4 sm:p-6 flex-shrink-0 space-y-3 text-[0.85rem] sm:text-[0.95rem]">
        {showUnsafeWarning && (
          <div className="px-3 py-2 bg-amber-500/10 border border-amber-500/30 rounded-lg">
            <p className="text-xs text-amber-200/90">
              Please confirm that you are okay with sending this data to{' '}
              {currentProvider === 'claude' ? 'Anthropic' : 'OpenAI'} before sending.
            </p>
          </div>
        )}
        <div className="relative">
          <textarea
            value={followUpMessage}
            onChange={event => onMessageChange(event.target.value)}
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
          <button
            onClick={onAttachmentClick}
            disabled={isSending || isStreaming}
            className="absolute bottom-4 left-3 inline-flex h-10 w-10 items-center justify-center rounded-xl bg-slate-700/60 text-slate-300 hover:bg-slate-600/80 hover:text-white transition-all disabled:opacity-50 disabled:cursor-not-allowed"
            type="button"
            aria-label="Attach file"
            title="Attach file"
          >
            <Paperclip size={18} />
          </button>
          {onAbort ? (
            <button
              onClick={onAbort}
              className="absolute bottom-4 right-3 inline-flex h-10 w-10 items-center justify-center rounded-xl bg-gradient-to-r from-red-600 via-rose-500 to-orange-400 text-white shadow-[0_0_22px_rgba(248,113,113,0.35)] hover:shadow-[0_0_35px_rgba(248,113,113,0.55)] transition-all"
              type="button"
              aria-label="Terminate request"
            >
              <Square size={18} />
            </button>
          ) : (
            <>
              <button
                onClick={onMicrophoneClick}
                disabled={isSending || isStreaming || recordingState === 'processing'}
                className={`absolute bottom-4 right-14 inline-flex h-10 w-10 items-center justify-center rounded-xl transition-all disabled:opacity-50 disabled:cursor-not-allowed ${
                  recordingState === 'recording'
                    ? 'bg-red-600 text-white animate-pulse shadow-[0_0_20px_rgba(220,38,38,0.5)]'
                    : 'bg-slate-700/60 text-slate-300 hover:bg-slate-600/80 hover:text-white'
                }`}
                type="button"
                aria-label={recordingState === 'recording' ? 'Stop recording' : 'Start voice input'}
                title={recordingState === 'recording' ? 'Stop recording' : 'Start voice input'}
              >
                {recordingState === 'recording' ? <Square size={18} /> : <Mic size={18} />}
              </button>
              <button
                onClick={onSendClick}
                disabled={followUpDisabled}
                className={`absolute bottom-4 right-3 inline-flex h-10 w-10 items-center justify-center rounded-xl bg-gradient-to-r from-blue-600 via-blue-500 to-sky-500 text-white transition-all duration-200 ${
                  followUpDisabled
                    ? 'cursor-not-allowed shadow-[0_0_18px_rgba(59,130,246,0.25)]'
                    : 'shadow-[0_0_32px_rgba(59,130,246,0.55)] hover:shadow-[0_0_45px_rgba(59,130,246,0.8)] ring-2 ring-offset-2 ring-offset-slate-900 ring-sky-300/60 animate-pulse-glow'
                }`}
                type="button"
                aria-label="Send follow-up"
              >
                <Send size={18} />
              </button>
            </>
          )}
        </div>
        {followUpHelperText ? <p className="text-xs text-slate-400">{followUpHelperText}</p> : null}
      </div>
    );
  }
  return (
    <div className="border-t border-slate-700 bg-slate-900/80 p-4 sm:p-6 flex-shrink-0 space-y-4">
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
        {showUnsafeWarning && (
          <div className="px-3 py-2 bg-amber-500/10 border border-amber-500/30 rounded-lg">
            <p className="text-xs text-amber-200/90">
              Please confirm that you are okay with sending this data to{' '}
              {currentProvider === 'claude' ? 'Anthropic' : 'OpenAI'} before sending.
            </p>
          </div>
        )}
        <div className="relative">
          <textarea
            value={followUpMessage}
            onChange={event => onMessageChange(event.target.value)}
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
          <button
            onClick={onAttachmentClick}
            disabled={isSending || isStreaming}
            className="absolute bottom-4 left-3 inline-flex h-9 w-9 items-center justify-center rounded-full bg-slate-700/60 text-slate-300 hover:bg-slate-600/80 hover:text-white transition-all disabled:opacity-50 disabled:cursor-not-allowed"
            type="button"
            aria-label="Attach file"
            title="Attach file"
          >
            <Paperclip size={16} />
          </button>
          {onAbort ? (
            <button
              onClick={onAbort}
              className="absolute bottom-4 right-3 inline-flex h-9 w-9 items-center justify-center rounded-full bg-gradient-to-r from-red-600 via-rose-500 to-orange-400 text-white shadow-[0_0_20px_rgba(248,113,113,0.35)] hover:shadow-[0_0_35px_rgba(248,113,113,0.55)] transition-all"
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
                className={`absolute bottom-4 right-14 inline-flex h-9 w-9 items-center justify-center rounded-full transition-all disabled:opacity-50 disabled:cursor-not-allowed ${
                  recordingState === 'recording'
                    ? 'bg-red-600 text-white animate-pulse shadow-[0_0_20px_rgba(220,38,38,0.5)]'
                    : 'bg-slate-700/60 text-slate-300 hover:bg-slate-600/80 hover:text-white'
                }`}
                type="button"
                aria-label={recordingState === 'recording' ? 'Stop recording' : 'Start voice input'}
                title={recordingState === 'recording' ? 'Stop recording' : 'Start voice input'}
              >
                {recordingState === 'recording' ? <Square size={16} /> : <Mic size={16} />}
              </button>
              <button
                onClick={onSendClick}
                disabled={followUpDisabled}
                className={`absolute bottom-4 right-3 inline-flex h-9 w-9 items-center justify-center rounded-full bg-gradient-to-r from-blue-600 via-blue-500 to-sky-500 text-white transition-all duration-200 ${
                  followUpDisabled
                    ? 'cursor-not-allowed shadow-[0_0_14px_rgba(59,130,246,0.35)]'
                    : 'shadow-[0_0_28px_rgba(59,130,246,0.55)] hover:shadow-[0_0_45px_rgba(59,130,246,0.8)] ring-2 ring-offset-2 ring-offset-slate-900 ring-sky-300/60 animate-pulse-glow'
                }`}
                type="button"
                aria-label="Send follow-up"
              >
                <Send size={16} />
              </button>
            </>
          )}
        </div>
        {followUpHelperText ? <p className="text-xs text-slate-400">{followUpHelperText}</p> : null}
      </div>
    </div>
  );
}
