/**
 * Base components for tool previews - shared across many tools
 */
import { resolveSessionAssetSrc } from '@/components/shared/SecureMedia';

import { memo } from 'react';

import { CheckCircle2, Clock, Loader2, Play, XCircle } from 'lucide-react';

import { ExpandableSecureImage } from '../../../shared/ExpandableSecureMedia';
import { useIsTimelineToolPreview } from '../../tool-previews/TimelineToolPreviewContext';
import { ToolPreviewHeader } from './ToolPreviewHeader';

export { ToolPreviewHeader } from './ToolPreviewHeader';

interface BaseRequestProps {
  icon: React.ReactNode;
  title: string;
  reason?: string | null;
  children?: React.ReactNode;
}

interface RequestHeaderProps {
  icon?: React.ReactNode;
  title?: string | null;
  reason?: string | null;
}

export const RequestHeader = memo(({ icon, title, reason }: RequestHeaderProps) => {
  const isTimelinePreview = useIsTimelineToolPreview();
  if (isTimelinePreview || (!title && !reason)) {
    return null;
  }

  return (
    <div className="space-y-0.5">
      {title ? <ToolPreviewHeader icon={icon} title={title} /> : null}
      {reason && <div className="text-[10px] text-muted-foreground italic">{reason}</div>}
    </div>
  );
});
RequestHeader.displayName = 'RequestHeader';

/** Base request preview - simplified request content without redundant glyph chrome */
export const BaseRequestPreview = memo(({ icon, title, reason, children }: BaseRequestProps) => (
  <div className="space-y-1.5">
    <RequestHeader icon={icon} title={title} reason={reason} />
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
    const defaultIcon = isError ? <XCircle size={12} /> : <CheckCircle2 size={12} />;

    return (
      <div className="space-y-1.5">
        <ToolPreviewHeader
          icon={icon ?? defaultIcon}
          title={title}
          tone={isError ? 'error' : 'success'}
        />
        {frameUrl && (
          <div className="overflow-hidden rounded border border-border/70 bg-muted/20">
            <ExpandableSecureImage
              src={frameUrl}
              alt={`${title} result`}
              dialogTitle={title}
              className="h-auto max-h-[160px] w-full bg-black object-contain"
              loading="lazy"
            />
          </div>
        )}
        {!frameUrl && children}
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
    icon={<Play size={12} className="text-blue-400" />}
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
    {message && <div className="text-[10px] text-muted-foreground">{message}</div>}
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
    icon={<Clock size={12} className="text-amber-400" />}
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
  <div className="space-y-1.5">
    <ToolPreviewHeader
      icon={<Loader2 size={12} className="animate-spin" />}
      title={title}
      tone="info"
    />
    {message && <div className="text-[10px] text-muted-foreground">{message}</div>}
  </div>
));
LoadingResponse.displayName = 'LoadingResponse';

interface CodeBlockProps {
  code: string;
  language?: string;
}

/** Simple code block display */
export const CodeBlock = memo(({ code }: CodeBlockProps) => (
  <pre className="max-h-[120px] overflow-x-auto rounded border border-border/70 bg-muted/35 p-2 font-mono text-[10px] text-foreground">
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
    <div className="flex items-baseline gap-1.5 text-[10px]">
      <span className="shrink-0 text-muted-foreground">{label}:</span>
      {mono ? (
        <code className="break-all rounded bg-muted px-1 py-0.5 font-mono text-[9px] text-foreground">
          {displayValue}
        </code>
      ) : (
        <span className="break-words text-foreground">{displayValue}</span>
      )}
    </div>
  );
});
KeyValueRow.displayName = 'KeyValueRow';
