import * as React from 'react';

import { Eye } from 'lucide-react';

export type FileTextPreviewProps = {
  filePath: string;
  content: string;
  readLabel?: string;
};

export const FileTextPreview = React.memo(function FileTextPreview({
  filePath,
  content,
  readLabel,
}: FileTextPreviewProps) {
  const parts = filePath.split('/');
  const displayPath = parts.length > 3 ? `.../${parts.slice(-3).join('/')}` : filePath;
  const suffixMatch = displayPath.match(/^(.*?)(\.[^./\\]+)$/u);

  return (
    <div data-file-text-preview className="space-y-1 text-foreground">
      <div className="flex min-w-0 items-center gap-1.5">
        {readLabel ? (
          <div className="flex shrink-0 items-center gap-1 text-[11px]">
            <Eye size={12} />
            <span>{readLabel}</span>
          </div>
        ) : null}
        <span
          className="flex min-w-0 max-w-full items-center rounded-md border border-border/60 bg-muted/40 px-1.5 py-0.5 font-mono text-[10px] text-foreground/75"
          title={filePath}
        >
          <span className="min-w-0 truncate">{suffixMatch?.[1] ?? displayPath}</span>
          {suffixMatch ? <span className="shrink-0 font-semibold">{suffixMatch[2]}</span> : null}
        </span>
      </div>
      <FileTextContent content={content} />
    </div>
  );
});

/** Shared text artifact body for fetched files, tool responses, and captured notifications. */
export const FileTextContent = React.memo(function FileTextContent({
  content,
  heightClassName = 'h-36',
}: {
  content: string;
  heightClassName?: string;
}) {
  return (
    <div
      data-code-preview
      className={`${heightClassName} w-full overflow-auto rounded border border-neutral-200 bg-neutral-50 shadow-none`}
    >
      <pre className="m-0 whitespace-pre-wrap break-words p-2 font-mono text-[10px] leading-relaxed text-neutral-900 text-left">
        {content}
      </pre>
    </div>
  );
});
