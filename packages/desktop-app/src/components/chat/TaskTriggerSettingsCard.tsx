import { useState } from 'react';
import { createPortal } from 'react-dom';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarClock, X } from 'lucide-react';

import { useTaskQueryIdentity } from '../../hooks/useTaskQueryIdentity';
import { useLiveTaskChanges } from '../../hooks/internal/useLiveTaskChanges';
import { executeTool } from '../../hooks/useToolsAPI';
import { getActiveTaskTriggers } from '../tasks/taskTriggerActivity';
import { formatNextRunLocalTime } from './taskAdmissionBannerState';

type Props = {
  taskId: string;
  sessionId: string;
  agentId: string;
  deviceId?: string | null;
};

type Trigger = {
  type: string;
  frequency?: string;
  timeOfDay?: string;
  timezone?: string;
  daysOfWeek?: number[];
  eventType?: string;
};

export type TaskTriggerCardData = {
  name: string;
  status: string;
  sequenceMessage: string | null;
  nextRunAt: string | null;
  triggers: Trigger[];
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
}: Props) {
  const identity = useTaskQueryIdentity();
  const queryClient = useQueryClient();
  const queryKey = [
    'chat-task-triggers', identity.key, deviceId || 'local-device', agentId, sessionId, taskId,
  ];
  useLiveTaskChanges(
    Boolean(taskId) && identity.ready,
    identity.key,
    [{ deviceId: deviceId || '', queryKey }],
    queryClient
  );
  const query = useQuery({
    queryKey,
    enabled: Boolean(taskId) && identity.ready,
    staleTime: 15_000,
    retry: 1,
    refetchInterval: false,
    queryFn: async () => {
      const result = await executeTool({
        toolName: 'p1_task',
        args: { action: 'get', taskId },
        agentId,
        sessionId,
        ...(deviceId ? { deviceId } : {}),
        persistExecution: false,
        x_aglit_ai_tool_reason: 'UI: Read task triggers',
        x_aglit_ai_risk_score: 10,
      });
      if (!result.success) throw new Error(result.error || 'Unable to read task triggers');
      const task = asRecord(asRecord(result.data).task);
      const sequenceMessage = asRecord(
        asRecord(asRecord(asRecord(task.sequence).tool).config).arguments
      ).message;
      return {
        name: typeof task.name === 'string' ? task.name : 'Task',
        status: typeof task.status === 'string' ? task.status : '',
        sequenceMessage: typeof sequenceMessage === 'string' ? sequenceMessage : null,
        nextRunAt: typeof task.nextRunAt === 'string' ? task.nextRunAt : null,
        triggers: Array.isArray(task.trigger)
          ? (task.trigger
              .map(asRecord)
              .filter(value => typeof value.type === 'string') as Trigger[])
          : [],
      };
    },
  });

  return query.data ? (
    <TaskTriggerSettingsView
      key={JSON.stringify([
        identity.key,
        taskId,
        sessionId,
        agentId,
        deviceId,
        query.data.triggers,
      ])}
      task={query.data}
      onDisable={async () => {
        const result = await executeTool({
          toolName: 'p1_task',
          args: { action: 'update', taskId, trigger: [] },
          agentId,
          sessionId,
          ...(deviceId ? { deviceId } : {}),
          x_aglit_ai_tool_reason: 'UI: Disable task triggers',
          x_aglit_ai_risk_score: 10,
        });
        if (!result.success || asRecord(result.data).success === false) {
          throw new Error(result.error || 'Unable to disable task triggers');
        }
        void query.refetch();
      }}
    />
  ) : null;
}

export function TaskTriggerSettingsView({
  task,
  onDisable,
}: {
  task: TaskTriggerCardData;
  onDisable?: () => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [disabling, setDisabling] = useState(false);
  const [disabled, setDisabled] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const disableTriggers = async () => {
    if (!onDisable || disabling) return;
    setDisabling(true);
    setError(null);
    try {
      await onDisable();
      setDisabled(true);
      setOpen(false);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Unable to disable task triggers');
    } finally {
      setDisabling(false);
    }
  };
  const activeTriggers = getActiveTaskTriggers(task.triggers, task.status, task.nextRunAt);
  if (disabled || activeTriggers.length === 0) return null;

  const nextRun =
    task.nextRunAt && Number.isFinite(Date.parse(task.nextRunAt))
      ? formatNextRunLocalTime(task.nextRunAt)
      : null;
  const summary =
    activeTriggers.some(trigger => trigger.type === 'time')
      ? nextRun ? `Next run: ${nextRun}` : 'Waiting for next run'
      : activeTriggers.length === 1
      ? describeTaskTrigger(activeTriggers[0])
      : `${activeTriggers.length} active triggers`;

  const scheduledTrigger = activeTriggers.find(trigger => trigger.type === 'time');
  let nextRunSummary: string | null = null;
  if (scheduledTrigger && task.nextRunAt) {
    const timezone = scheduledTrigger.timezone?.trim() || 'UTC';
    try {
      nextRunSummary = `${new Intl.DateTimeFormat('en-US', {
        dateStyle: 'medium',
        timeStyle: 'short',
        timeZone: timezone,
      }).format(new Date(task.nextRunAt))} ${timezone}`;
    } catch {
      nextRunSummary = new Date(task.nextRunAt).toISOString();
    }
  }

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label="View task triggers"
        className="chat-message-agent-bubble chat-message-font flex w-full items-center gap-3 rounded-3xl border px-4 py-3 text-left !border-black !bg-black !text-white"
      >
        <CalendarClock className="h-4 w-4 shrink-0 text-white" aria-hidden />
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-semibold text-white">Scheduled task</span>
          <span className="mt-1 block break-words text-xs text-neutral-300">{summary}</span>
          {nextRunSummary ? (
            <span className="mt-1 block break-words text-xs text-neutral-300">
              Next run: {nextRunSummary}
            </span>
          ) : null}
        </span>
        <span className="chat-dialog-action-theme shrink-0 rounded-lg px-3 py-1.5 text-xs font-semibold !border-white !bg-white !text-black">
          Review
        </span>
      </button>
      {open && typeof document !== 'undefined'
        ? createPortal(
            <div className="fixed inset-0 z-[100030] flex items-end justify-center p-4 sm:items-center">
              <button
                type="button"
                className="absolute inset-0 bg-black/35"
                aria-label="Close task triggers"
                onClick={() => setOpen(false)}
              />
              <section
                role="dialog"
                aria-modal="true"
                aria-labelledby="task-triggers-title"
                className="relative z-10 w-full max-w-lg rounded-2xl border border-neutral-200 bg-white p-4 text-neutral-950 shadow-2xl"
              >
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <h2 id="task-triggers-title" className="text-sm font-semibold">
                      Active triggers
                    </h2>
                    <p className="mt-1 text-xs text-neutral-600">{task.name}</p>
                  </div>
                  <button
                    type="button"
                    aria-label="Close"
                    onClick={() => setOpen(false)}
                    className="rounded-lg p-1 text-neutral-500 hover:bg-neutral-100 hover:text-neutral-950"
                  >
                    <X className="h-4 w-4" aria-hidden />
                  </button>
                </div>
                <ul className="mt-4 space-y-2">
                  {activeTriggers.map((trigger, index) => (
                    <li
                      key={index}
                      className="rounded-lg border border-neutral-200 bg-neutral-50 px-3 py-2 text-xs"
                    >
                      {describeTaskTrigger(trigger)}
                    </li>
                  ))}
                </ul>
                {activeTriggers.some(trigger => trigger.type === 'time') ? (
                  <div className="mt-4 border-t border-neutral-200 pt-3 text-xs">
                    <span className="font-semibold">Next run:</span> {nextRun ?? 'Not scheduled'}
                  </div>
                ) : null}
                <div className="mt-4 border-t border-neutral-200 pt-3">
                  <h3 className="text-xs font-semibold">Scheduled message</h3>
                  {task.sequenceMessage ? (
                    <pre className="mt-2 max-h-72 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-neutral-50 p-3 text-xs font-sans text-neutral-700">
                      {task.sequenceMessage}
                    </pre>
                  ) : (
                    <p className="mt-2 text-xs text-neutral-600">
                      No chat message is configured for this task sequence.
                    </p>
                  )}
                </div>
                {onDisable ? (
                  <div className="mt-4 border-t border-neutral-200 pt-3">
                    <p className="mb-3 text-xs text-neutral-600">
                      Disable all triggers to stop future automatic runs. The task and scheduled
                      message will be kept.
                    </p>
                    {error ? (
                      <p role="alert" className="mb-3 text-xs text-red-700">
                        {error}
                      </p>
                    ) : null}
                    <button
                      type="button"
                      disabled={disabling}
                      onClick={() => void disableTriggers()}
                      className="rounded-lg bg-neutral-950 px-3 py-2 text-xs font-semibold text-white disabled:opacity-60"
                    >
                      {disabling ? 'Disabling…' : 'Disable triggers'}
                    </button>
                  </div>
                ) : null}
              </section>
            </div>,
            document.body
          )
        : null}
    </>
  );
}
