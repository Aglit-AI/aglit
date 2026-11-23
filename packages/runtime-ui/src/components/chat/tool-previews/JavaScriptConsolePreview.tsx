import { useLayoutEffect, useRef } from 'react';

import { ChevronLeft, ChevronRight, XCircle } from 'lucide-react';

import { CodePreview } from '../live-stream/CodePreview';
import { useIsTimelineToolPreview } from './TimelineToolPreviewContext';

/** Read-only transcript of the audited input and output, styled like DevTools. */
export function JavaScriptConsolePreview({
  code,
  stdout,
  stderr,
  completed = false,
  outputLanguage = 'text',
  emptyLabel,
  targetApp,
}: {
  code?: string;
  stdout?: string | null;
  stderr?: string | null;
  completed?: boolean;
  outputLanguage?: string;
  emptyLabel?: string;
  targetApp?: string;
}) {
  const isTimelinePreview = useIsTimelineToolPreview();
  const transcriptRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const transcript = transcriptRef.current;
    if (!isTimelinePreview || !transcript) return;

    const codeBlocks = [...transcript.querySelectorAll<HTMLElement>('[data-code-preview]')];
    const measureOverflow = () => {
      transcript.style.maskImage = transcript.scrollHeight - transcript.clientHeight - transcript.scrollTop > 1
        ? 'linear-gradient(to bottom, black calc(100% - 16px), transparent)'
        : '';
      for (const block of codeBlocks) {
        block.style.maskImage = block.scrollWidth - block.clientWidth > 1
          ? 'linear-gradient(to right, black calc(100% - 24px), transparent)'
          : '';
      }
    };
    measureOverflow();
    const observer = new ResizeObserver(measureOverflow);
    observer.observe(transcript);
    codeBlocks.forEach(block => observer.observe(block));
    transcript.addEventListener('scroll', measureOverflow, { passive: true });
    return () => {
      observer.disconnect();
      transcript.removeEventListener('scroll', measureOverflow);
      transcript.style.maskImage = '';
      codeBlocks.forEach(block => { block.style.maskImage = ''; });
    };
  }, [isTimelinePreview, code, stdout, stderr, completed, emptyLabel]);

  return (
    <div className="min-w-0 overflow-hidden rounded-md border tool-preview-border tool-preview-surface tool-preview-text" data-javascript-console>
      <div className="flex items-center justify-between border-b tool-preview-border tool-preview-surface px-3 text-[11px]">
        <span className="border-b-2 tool-preview-border-info py-1.5 font-medium tool-preview-text">Console</span>
        <span className="ml-3 min-w-0 truncate text-[10px] tool-preview-secondary" title={targetApp}>
          {targetApp ? <span className="mr-2 font-medium tool-preview-text">{targetApp}</span> : null}
          <span className="font-mono">JavaScript</span>
        </span>
      </div>
      <div ref={transcriptRef} className="overflow-auto overscroll-contain" style={{ maxHeight: isTimelinePreview ? 88 : 200 }}
        tabIndex={0} role="region" aria-label="JavaScript console transcript">
        {code ? (
          <div className="flex min-w-0 items-start py-1.5" aria-label="JavaScript input">
            <ChevronRight aria-hidden="true" size={14} className="ml-2 mt-1 shrink-0 tool-preview-text-info" />
            <CodePreview value={code} language="javascript" textSize="xs" compact
              className="min-w-0 !h-auto" scrollable={false} />
          </div>
        ) : null}
        {stdout ? (
          <div className="flex min-w-0 items-start border-t tool-preview-border py-1.5" aria-label="JavaScript output">
            <ChevronLeft aria-hidden="true" size={14} className="ml-2 mt-1 shrink-0 tool-preview-secondary" />
            <CodePreview value={stdout} language={outputLanguage} textSize="xs" compact
              className="min-w-0 !h-auto" scrollable={false} />
          </div>
        ) : null}
        {stderr ? (
          <div className="flex min-w-0 items-start gap-2 border-t tool-preview-border-danger tool-preview-bg-danger px-2 py-2 tool-preview-text-danger" aria-label="JavaScript error">
            <XCircle aria-hidden="true" size={14} className="mt-0.5 shrink-0" />
            <pre className="m-0 min-w-0 whitespace-pre-wrap break-words font-mono text-xs leading-5">{stderr}</pre>
          </div>
        ) : null}
        {completed && !stdout && !stderr && emptyLabel ? (
          <div className="border-t tool-preview-border px-7 py-2 font-mono text-[11px] tool-preview-secondary">{emptyLabel}</div>
        ) : null}
      </div>
    </div>
  );
}
