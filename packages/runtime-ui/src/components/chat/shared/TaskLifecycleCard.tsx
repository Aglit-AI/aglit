import { CheckCircle2, GitBranch, PauseCircle } from 'lucide-react';
import { TaskActivityCard } from './TaskActivityCard';

export function TaskLifecycleCard({ metadata, employeeName }: { metadata: unknown; employeeName?: string | null }) {
  const meta = metadata && typeof metadata === 'object' ? metadata as Record<string, unknown> : {};
  const event = meta.taskLifecycle && typeof meta.taskLifecycle === 'object'
    ? meta.taskLifecycle as Record<string, unknown> : {};
  if (event.action === 'completed' && meta.reportedTaskCompletion !== true) return null;
  if (meta.source !== 'task_lifecycle' ||
      !['created', 'paused', 'completed'].includes(String(event.action)) ||
      typeof event.actorLabel !== 'string' || !event.actorLabel ||
      typeof event.eventId !== 'string') return null;
  const Icon = event.action === 'created' ? GitBranch : event.action === 'paused' ? PauseCircle : CheckCircle2;
  const usesEmployeeName = event.action === 'created' ||
    (event.action === 'completed' && meta.reportedTaskCompletion !== true);
  const actorLabel = usesEmployeeName && event.actorLabel === 'System'
    ? employeeName?.trim() || event.actorLabel : event.actorLabel;
  return <TaskActivityCard icon={Icon} navigation={event.navigation}>
    <span>{actorLabel} {String(event.action)} {meta.reportedTaskCompletion === true ? event.ticketId ? `task (${String(event.ticketId)})` : 'a task' : 'this task'}</span>
  </TaskActivityCard>;
}
