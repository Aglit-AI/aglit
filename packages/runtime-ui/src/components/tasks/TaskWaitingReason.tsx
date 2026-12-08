import { ChevronDown, Clock3 } from 'lucide-react';
import { useLayoutEffect, useRef, useState } from 'react';

export function TaskWaitingReason({ text, resumeLabel }: { text: string; resumeLabel?: string }) {
  const lineRef = useRef<HTMLParagraphElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [overflows, setOverflows] = useState(false);

  useLayoutEffect(() => {
    const line = lineRef.current;
    if (!line || expanded) return;
    const measure = () => setOverflows(text.includes('\n') || line.scrollWidth > line.clientWidth + 1);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(line);
    return () => observer.disconnect();
  }, [text, expanded]);

  return (
    <div className="min-w-0 rounded-md border border-neutral-200 bg-neutral-50 px-2 py-1.5 text-xs leading-5 text-neutral-600" data-task-waiting-reason={expanded ? 'expanded' : 'collapsed'}>
      <div className="flex items-start gap-1.5">
        <Clock3 aria-hidden="true" className="mt-0.5 h-3.5 w-3.5 shrink-0" />
        <div className="min-w-0 flex-1">
          <p ref={lineRef} title={expanded ? undefined : text} className={expanded ? 'whitespace-pre-wrap break-words' : 'truncate'}>
            {text}
          </p>
          {resumeLabel ? <p>{resumeLabel}</p> : null}
        </div>
      </div>
      {overflows || expanded ? (
        <button
          type="button"
          aria-label={expanded ? 'Collapse waiting details' : 'Expand waiting details'}
          aria-expanded={expanded}
          onPointerDown={event => event.stopPropagation()}
          onClick={event => {
            event.preventDefault();
            event.stopPropagation();
            setExpanded(value => !value);
          }}
          onKeyDown={event => event.stopPropagation()}
          className="mt-0.5 flex min-h-6 w-full touch-manipulation items-center justify-center rounded hover:bg-neutral-200/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-neutral-500/40"
        >
          <ChevronDown aria-hidden="true" className={`h-4 w-4 ${expanded ? 'rotate-180' : ''}`} />
        </button>
      ) : null}
    </div>
  );
}
