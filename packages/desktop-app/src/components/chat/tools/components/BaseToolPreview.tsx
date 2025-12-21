/**
 * Base components for tool previews - shared across many tools
 */
import { memo } from 'react';

import { CheckCircle2, Clock, Loader2, Play, XCircle } from 'lucide-react';

import { resolveSessionAssetSrc } from '../../../../utils/sessionAssetUtils';
import { SecureImage } from '../../../shared/SecureMedia';

interface BaseRequestProps {
  icon: React.ReactNode;
  title: string;
  reason?: string | null;
  children?: React.ReactNode;
}

/** Base request preview - shows icon, title, reason */
export const BaseRequestPreview = memo(({ icon, title, reason, children }: BaseRequestProps) => (
  <div className="space-y-2">
    <div className="flex items-center gap-2 text-slate-300">
      {icon}
      <span className="font-medium text-sm">{title}</span>
    </div>
    {reason && <div className="text-xs text-slate-500 italic">{reason}</div>}
    {children}
  </div>
));
BaseRequestPreview.displayName = 'BaseRequestPreview';

interface BaseResponseProps {
  icon?: React.ReactNode;
  title: string;
  isError?: boolean;
  framePath?: string | null;
  children?: React.ReactNode;
}

/** Base response preview - shows success/error, optional frame */
export const BaseResponsePreview = memo(
  ({ icon, title, isError, framePath, children }: BaseResponseProps) => {
    const frameUrl = framePath ? resolveSessionAssetSrc([framePath]) : null;
    const defaultIcon = isError ? <XCircle size={16} /> : <CheckCircle2 size={16} />;

    return (
      <div className="space-y-3">
        <div
          className={`flex items-center gap-2 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}
        >
          {icon ?? defaultIcon}
          <span className="font-medium">{title}</span>
        </div>
        {children}
        {frameUrl && (
          <div className="rounded-lg overflow-hidden border border-slate-700/60">
            <SecureImage
              src={frameUrl}
              alt={`${title} result`}
              className="w-full h-auto max-h-[300px] object-contain bg-slate-900"
              loading="lazy"
            />
          </div>
        )}
      </div>
    );
  }
);
BaseResponsePreview.displayName = 'BaseResponsePreview';

interface ActionRequestProps {
  title: string;
  reason?: string | null;
}

/** Simple action request - just shows action and reason */
export const ActionRequest = memo(({ title, reason }: ActionRequestProps) => (
  <BaseRequestPreview
    icon={<Play size={14} className="text-blue-400" />}
    title={title}
    reason={reason}
  />
));
ActionRequest.displayName = 'ActionRequest';

interface ActionResponseProps {
  title: string;
  isError?: boolean;
  message?: string | null;
}

/** Simple action response - success/error with optional message */
export const ActionResponse = memo(({ title, isError, message }: ActionResponseProps) => (
  <BaseResponsePreview title={title} isError={isError}>
    {message && <div className="text-sm text-slate-400">{message}</div>}
  </BaseResponsePreview>
));
ActionResponse.displayName = 'ActionResponse';

interface VisualActionResponseProps {
  title: string;
  isError?: boolean;
  framePath?: string | null;
}

/** Visual action response - shows a frame/screenshot */
export const VisualActionResponse = memo(
  ({ title, isError, framePath }: VisualActionResponseProps) => (
    <BaseResponsePreview title={title} isError={isError} framePath={framePath} />
  )
);
VisualActionResponse.displayName = 'VisualActionResponse';

interface WaitingRequestProps {
  title: string;
  seconds?: number;
  reason?: string | null;
}

/** Waiting request - shows wait time */
export const WaitingRequest = memo(({ title, seconds, reason }: WaitingRequestProps) => (
  <BaseRequestPreview
    icon={<Clock size={14} className="text-amber-400" />}
    title={seconds ? `${title} ${seconds}s` : title}
    reason={reason}
  />
));
WaitingRequest.displayName = 'WaitingRequest';

interface LoadingResponseProps {
  title: string;
  message?: string | null;
}

/** Loading response - shows spinner */
export const LoadingResponse = memo(({ title, message }: LoadingResponseProps) => (
  <div className="space-y-2">
    <div className="flex items-center gap-2 text-blue-300">
      <Loader2 size={16} className="animate-spin" />
      <span className="font-medium">{title}</span>
    </div>
    {message && <div className="text-sm text-slate-400">{message}</div>}
  </div>
));
LoadingResponse.displayName = 'LoadingResponse';

interface CodeBlockProps {
  code: string;
  language?: string;
}

/** Simple code block display */
export const CodeBlock = memo(({ code }: CodeBlockProps) => (
  <pre className="rounded-lg bg-slate-900 border border-slate-700/60 p-3 overflow-x-auto text-xs text-slate-300 font-mono">
    {code}
  </pre>
));
CodeBlock.displayName = 'CodeBlock';

interface KeyValueRowProps {
  label: string;
  value: string | number | boolean | null | undefined;
  mono?: boolean;
}

/** Key-value row for displaying structured data */
export const KeyValueRow = memo(({ label, value, mono }: KeyValueRowProps) => {
  if (value === null || value === undefined) return null;
  const displayValue = typeof value === 'boolean' ? (value ? 'Yes' : 'No') : String(value);

  return (
    <div className="flex items-baseline gap-2 text-sm">
      <span className="text-slate-500 shrink-0">{label}:</span>
      {mono ? (
        <code className="px-1.5 py-0.5 rounded bg-slate-800/80 text-slate-300 font-mono text-xs break-all">
          {displayValue}
        </code>
      ) : (
        <span className="text-slate-300 break-words">{displayValue}</span>
      )}
    </div>
  );
});
KeyValueRow.displayName = 'KeyValueRow';
