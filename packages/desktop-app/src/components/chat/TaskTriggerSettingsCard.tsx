import { useState } from 'react';
import { createPortal } from 'react-dom';

import { useQuery } from '@tanstack/react-query';
import { CalendarClock, X } from 'lucide-react';

import { executeTool } from '../../hooks/useToolsAPI';

type Props = {
  taskId: string;
  sessionId: string;
  agentId: string;
  deviceId?: string | null;
  workspaceId?: string | null;
};

type Trigger = {
  type: string;
  frequency?: string;
  timeOfDay?: string;
  timezone?: string;
  daysOfWeek?: number[];
  eventType?: string;
};

const asRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

const weekDays = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export const describeTaskTrigger = (trigger: Trigger): string => {
  if (trigger.type === 'time') {
    const frequency = trigger.frequency || 'Scheduled';
    const days =
      frequency === 'weekly' && trigger.daysOfWeek?.length
        ? ` on ${trigger.daysOfWeek.map(day => weekDays[day] ?? day).join(', ')}`
        : '';
    return `${frequency.charAt(0).toUpperCase() + frequency.slice(1)}${days}${
      trigger.timeOfDay ? ` at ${trigger.timeOfDay}` : ''
    }${trigger.timezone ? ` ${trigger.timezone}` : ''}`;
  }
  if (trigger.type === 'email') return 'Email trigger';
  if (trigger.type === 'webhook')
    return trigger.eventType ? `Webhook: ${trigger.eventType}` : 'Webhook trigger';
  return 'Task trigger';
};

export function TaskTriggerSettingsCard({
  taskId,
  sessionId,
  agentId,
  deviceId,
  workspaceId,
}: Props) {
  const [open, setOpen] = useState(false);
  const query = useQuery({
    queryKey: [
      'chat-task-triggers',
      workspaceId || 'local-workspace',
      deviceId || 'local-device',
      agentId,
      sessionId,
      taskId,
    ],
    queryFn: async () => {
      const result = await executeTool({
        toolName: 'p1_task',
        args: { action: 'get', taskId },
        agentId,
        sessionId,
        ...(deviceId ? { deviceId } : {}),
        ...(workspaceId ? { workspaceId } : {}),
        persistExecution: false,
        x_aglit_ai_tool_reason: 'UI: Read task triggers',
        x_aglit_ai_risk_score: 10,
      });
      if (!result.success) throw new Error(result.error || 'Unable to read task triggers');
      const task = asRecord(asRecord(result.data).task);
      return {
        name: typeof task.name === 'string' ? task.name : 'Task',
        status: typeof task.status === 'string' ? task.status : '',
        triggers: Array.isArray(task.trigger)
          ? (task.trigger
              .map(asRecord)
              .filter(value => typeof value.type === 'string') as Trigger[])
          : [],
      };
    },
  });

  const task = query.data;
  if (task?.status !== 'active' || task.triggers.length === 0) return null;

  const summary =
    task.triggers.length === 1
      ? describeTaskTrigger(task.triggers[0])
      : `${task.triggers.length} active triggers`;

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label="View task triggers"
        className="flex w-full items-center gap-2 rounded-lg border border-slate-800/70 bg-slate-900/70 px-3 py-2 text-left transition hover:border-sky-500/40 hover:bg-slate-800/70"
      >
        <CalendarClock className="h-4 w-4 shrink-0 text-sky-400" aria-hidden />
        <span className="text-[11px] font-semibold text-slate-200">Triggers</span>
        <span className="min-w-0 flex-1 truncate text-right text-[11px] text-slate-400">
          {summary}
        </span>
      </button>
      {open && typeof document !== 'undefined'
        ? createPortal(
            <div className="fixed inset-0 z-[100030] flex items-end justify-center p-4 sm:items-center">
              <button
                type="button"
                className="absolute inset-0 bg-black/60"
                aria-label="Close task triggers"
                onClick={() => setOpen(false)}
              />
              <section
                role="dialog"
                aria-modal="true"
                aria-labelledby="task-triggers-title"
                className="relative z-10 w-full max-w-md rounded-xl border border-slate-700 bg-slate-900 p-4 text-slate-100 shadow-2xl"
              >
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <h2 id="task-triggers-title" className="text-sm font-semibold">
                      Active triggers
                    </h2>
                    <p className="mt-1 text-xs text-slate-400">{task.name}</p>
                  </div>
                  <button
                    type="button"
                    aria-label="Close"
                    onClick={() => setOpen(false)}
                    className="rounded-md p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
                  >
                    <X className="h-4 w-4" aria-hidden />
                  </button>
                </div>
                <ul className="mt-4 space-y-2">
                  {task.triggers.map((trigger, index) => (
                    <li
                      key={index}
                      className="rounded-lg border border-slate-700/70 bg-slate-950/60 px-3 py-2 text-xs"
                    >
                      {describeTaskTrigger(trigger)}
                    </li>
                  ))}
                </ul>
              </section>
            </div>,
            document.body
          )
        : null}
    </>
  );
}
