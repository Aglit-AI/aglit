import { GitBranch, PauseCircle, RotateCcw } from 'lucide-react';
import { TaskActivityCard } from './TaskActivityCard';

export function TaskLifecycleCard({ metadata, employeeName }: { metadata: unknown; employeeName?: string | null }) {
  const meta = metadata && typeof metadata === 'object' ? metadata as Record<string, unknown> : {};
  const event = meta.taskLifecycle && typeof meta.taskLifecycle === 'object'
    ? meta.taskLifecycle as Record<string, unknown> : {};
  if (event.action === 'completed' && meta.reportedTaskCompletion !== true) return null;
  if (meta.source !== 'task_lifecycle' ||
      (event.action !== 'created' && event.action !== 'paused' && event.action !== 'resumed') ||
      typeof event.actorLabel !== 'string' || !event.actorLabel ||
      typeof event.eventId !== 'string') return null;
  if (event.action === 'resumed') return (
    <TaskActivityCard icon={RotateCcw} navigation={null}>
      <span>Task resumed automatically</span>
    </TaskActivityCard>
  );
  // A pause the runtime made by itself is not a person's action; the task's status shows it.
  if (event.action === 'paused' && event.actorLabel === 'System') return null;
  const Icon = event.action === 'created' ? GitBranch : PauseCircle;
  const actorLabel = event.action === 'created' && event.actorLabel === 'System'
    ? employeeName?.trim() || event.actorLabel : event.actorLabel;
  return <TaskActivityCard icon={Icon} navigation={event.navigation}>
    <span>{actorLabel} {event.action} this task</span>
  </TaskActivityCard>;
}
