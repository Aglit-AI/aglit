import * as React from 'react';

import { MarkdownRenderer } from '@/components/MarkdownRenderer';
import { useTimelineToolPreview } from '../tool-previews/TimelineToolPreviewContext';
import { CodePreview } from '../live-stream/CodePreview';
import { getLanguageFromPath } from '../tool-previews/helpers';

/** Shared text body for file responses and fetched file previews. */
export const FileTextContent = React.memo(function FileTextContent({
  content,
  filePath,
  heightClassName = 'h-36',
  language,
}: {
  content: string;
  filePath?: string;
  heightClassName?: string;
  language?: string;
}) {
  const [showSource, setShowSource] = React.useState(false);
  const isMarkdown = /\.(md|mdx)(?:[?#].*)?$/i.test(filePath ?? '') || language === 'markdown';

  const captureSource = useTimelineToolPreview()?.captureFileSource;
  // The notification audit compares the original excerpt, including Markdown
  // punctuation. Capture the same source body without interactive tabs or clipping.
  if (isMarkdown && captureSource) {
    return <CodePreview value={content} language="markdown" textSize="xxs" compact scrollable={false} />;
  }

  if (isMarkdown) {
    return (
      <div className={`${heightClassName} flex min-h-0 min-w-0 flex-col overflow-hidden rounded border border-[var(--aglit-line-soft)] bg-white text-neutral-900`}>
        <div className="flex shrink-0 gap-1 border-b border-neutral-200 px-2 py-1 text-[10px]">
          {['Preview', 'Source'].map((label, index) => (
            <button key={label} type="button" aria-pressed={showSource === Boolean(index)}
              onClick={() => setShowSource(Boolean(index))}
              className={`rounded px-2 py-1 ${showSource === Boolean(index) ? 'bg-neutral-100 font-medium' : 'text-neutral-500 hover:bg-neutral-50'}`}>
              {label}
            </button>
          ))}
        </div>
        <div className="min-h-0 flex-1 overflow-auto">
          {showSource ? (
            <CodePreview value={content} language="markdown" textSize="xxs" compact />
          ) : (
            <MarkdownRenderer content={content} className="min-w-0 break-words p-3 text-[11px] leading-relaxed [&_h1]:mb-3 [&_h1]:text-base [&_h1]:font-semibold [&_h2]:mb-2 [&_h2]:mt-4 [&_h2]:text-sm [&_h2]:font-semibold [&_h3]:mb-2 [&_h3]:mt-3 [&_h3]:font-semibold [&_p]:mb-2 [&_pre]:max-w-full [&_pre]:overflow-x-auto [&_pre]:text-slate-100 [&_pre_code]:text-slate-100 [&_img]:h-auto [&_img]:max-w-full" />
          )}
        </div>
      </div>
    );
  }

  return (
    <div className={`${heightClassName} min-h-0 overflow-hidden rounded border border-[var(--aglit-line-soft)]`}>
      <CodePreview
        value={content}
        language={language ?? getLanguageFromPath(filePath) ?? 'plaintext'}
        textSize="xxs"
        compact
      />
    </div>
  );
});
