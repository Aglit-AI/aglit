import type { ReactNode } from 'react';

/** Loaded rows grow with streamed text and delayed proof; let layout reserve their real height. */
export function TimelineRows({ rows }: { rows: { key: string; content: ReactNode }[] }) {
  return (
    <>
      {rows.map(row => (
        <div key={row.key} data-timeline-entry-key={row.key} className="pb-2 last:pb-0">
          {row.content}
        </div>
      ))}
    </>
  );
}