import { useLayoutEffect, useRef, useState } from 'react';

/**
 * A task's own waiting reason, shown inline on its card: one line with an
 * ellipsis, and an Expand/Collapse text button when the line does not fit.
 */
export function TaskWaitingReason({ text }: { text: string }) {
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
    <div className="min-w-0" data-task-waiting-reason={expanded ? 'expanded' : 'collapsed'}>
      <p
        ref={lineRef}
        title={expanded ? undefined : text}
        className={expanded ? 'whitespace-pre-wrap break-words' : 'truncate'}
      >
        {text}
      </p>
      {overflows || expanded ? (
        <button
          type="button"
          aria-expanded={expanded}
          onPointerDown={event => event.stopPropagation()}
          onClick={event => {
            event.preventDefault();
            event.stopPropagation();
            setExpanded(value => !value);
          }}
          onKeyDown={event => event.stopPropagation()}
          className="-mx-1 inline-flex min-h-6 touch-manipulation items-center rounded px-1 font-semibold underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-neutral-500/40"
        >
          {expanded ? 'Collapse' : 'Expand'}
        </button>
      ) : null}
    </div>
  );
}
