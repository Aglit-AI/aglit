import { TaskChatLink } from './TaskChatLink';

const readStringField = (record: Record<string, unknown> | null, key: string) =>
  typeof record?.[key] === 'string' ? (record[key] as string).trim() || undefined : undefined;

export const resolveTaskDisplayId = (task: Record<string, unknown> | null) =>
  readStringField(task, 'ticketId') ||
  readStringField(task, 'issueKey') ||
  readStringField(task, 'displayId');

const toRecord = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' ? (value as Record<string, unknown>) : null;

export function TaskCard({
  task,
  accent = 'slate',
  showId = true,
  clampDescription = true,
  compact = false,
}: {
  task: Record<string, unknown>;
  accent?: 'slate' | 'emerald' | 'blue' | 'rose';
  showId?: boolean;
  clampDescription?: boolean;
  compact?: boolean;
}) {
  const sequenceTool = toRecord(toRecord(task.sequence)?.tool);
  const sequenceMetadata = toRecord(toRecord(sequenceTool?.config)?.metadata);
  const uiPreview = toRecord(sequenceMetadata?.uiPreview);
  const name =
    readStringField(uiPreview, 'title') ||
    readStringField(task, 'name') ||
    readStringField(task, 'title') ||
    'Task';
  const description =
    readStringField(uiPreview, 'subtitle') ||
    readStringField(task, 'description') ||
    readStringField(task, 'details') ||
    readStringField(task, 'prompt');
  const status = typeof task.status === 'string' ? task.status : undefined;
  const displayId = showId && typeof task.id === 'string' ? resolveTaskDisplayId(task) : undefined;
  const accentClasses = {
    slate: 'border-border/70 bg-muted/25',
    emerald: 'border-emerald-500/25 bg-emerald-500/5',
    blue: 'border-sky-500/25 bg-sky-500/5',
    rose: 'border-rose-500/25 bg-rose-500/5',
  }[accent];

  return (
    <div className={`relative flex min-w-0 w-full flex-col gap-1 text-foreground ${compact ? 'px-2.5 py-2' : `rounded border px-2 py-1.5 ${accentClasses}`}`}>
      <div className="break-words text-[11px] font-medium leading-[14px]">
        <TaskChatLink task={task} className="[&:is(a)]:after:absolute [&:is(a)]:after:inset-0">
          {name}
        </TaskChatLink>
      </div>
      {description && !compact ? (
        <div className={`${clampDescription ? 'line-clamp-3 ' : 'whitespace-pre-wrap '}min-w-0 break-words text-[10px] leading-[14px] text-muted-foreground`}>
          {description}
        </div>
      ) : null}
      {displayId || status ? (
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          {displayId ? <span className="font-mono text-[10px] text-muted-foreground">{displayId}</span> : null}
          {status ? (
            <span className="break-words text-[10px] leading-[14px] text-muted-foreground">
              {status}
            </span>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
