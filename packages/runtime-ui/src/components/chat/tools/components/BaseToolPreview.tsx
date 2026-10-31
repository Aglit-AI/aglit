/**
 * Base components for tool previews - shared across many tools
 */
import { resolveSessionAssetSrc } from '@/components/shared/SecureMedia';

import { memo } from 'react';

import { CheckCircle2, XCircle } from 'lucide-react';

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
      {title ? <ToolPreviewHeader icon={icon} title={title} reason={reason} /> : null}
      {!title && reason ? (
        <div className="text-[10px] text-muted-foreground italic">{reason}</div>
      ) : null}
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

/** Compact metadata fits its content; long bodies scroll below the separate header. */
export const CompactPreviewBody = memo(
  ({ children, label }: { children: React.ReactNode; label: string }) => (
    <div
      role="region"
      aria-label={label}
      tabIndex={0}
      className="max-h-36 min-w-0 space-y-1.5 overflow-y-auto break-words text-[10px] leading-[14px]"
    >
      {children}
    </div>
  )
);
CompactPreviewBody.displayName = 'CompactPreviewBody';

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
