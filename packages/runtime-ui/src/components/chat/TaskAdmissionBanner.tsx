import { useEffect, useRef, useState } from 'react';
import ReactDOM from 'react-dom';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowUp, Clock3, Loader2, Play, X } from 'lucide-react';

import { executeTool } from '../../hooks/useToolsAPI';
import { useTaskQueryIdentity } from '../../hooks/useTaskQueryIdentity';
import { useTaskScheduleClock } from '../../hooks/useTaskScheduleClock';
import { useLiveTaskChanges } from '../../hooks/internal/useLiveTaskChanges';
import { followOpenTaskReassignment } from '../../utils/taskReassignmentNavigation';
import { getActiveTaskTriggers } from '../tasks/taskTriggerActivity';
import { UserActionChatDialogCard } from './UserActionChatDialogCard';
import {
  resolveTaskAdmissionBannerState,
  resolveTaskAdmissionRunActivity,
} from './taskAdmissionBannerState';

type Props = {
  taskId: string | null;
  sessionId: string | null;
  employeeId: string;
  executionStatus?: string | null;
  userStopped?: boolean;
  awaitingClarification?: boolean;
  deviceId?: string | null;
};
type ActiveTask = {
  taskId: string;
  name: string;
  priority?: 'p0' | 'p1' | 'p2';
  state: string;
  waitReason?: string;
  sessionId?: string;
};
type DelegatedExecution = {
  role?: string;
  managerDeviceId?: string;
  managerEmployeeId?: string;
  employeeId?: string;
  originSessionId?: string;
};
const record = (value: unknown): Record<string, any> =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, any>) : {};
const taskAdmissionKey = (
  taskId: string,
  deviceId?: string | null,
  sessionId?: string | null,
  identityKey?: string,
  employeeId?: string
) => [
  'task-admission',
  identityKey,
  employeeId,
  deviceId || 'local',
  taskId,
  sessionId || 'no-session',
];

export function TaskAdmissionBanner({
  taskId,
  sessionId,
  employeeId,
  executionStatus,
  userStopped = false,
  awaitingClarification = false,
  deviceId,
}: Props) {
  const [reviewOpen, setReviewOpen] = useState(false);
  const queryClient = useQueryClient();
  const identity = useTaskQueryIdentity();
  const queryKey = taskId
    ? taskAdmissionKey(taskId, deviceId, sessionId, identity.key, employeeId)
    : ['task-admission', 'disabled'];
  // Rendered from the same cached query below, so this follows every read.
  const reassigning = ['pending', 'staged'].includes(
    record(record(queryClient.getQueryData(queryKey)).task?.reassignment).status
  );
  // Each refresh is three or four p1_task reads on the device, and task notices fire on
  // every runtime tick. Only a task that is waiting, paused, scheduled or moving follows
  // them closely; a running or finished task changes through its pushed execution status.
  const cached = record(queryClient.getQueryData(queryKey));
  const cachedTask = record(cached.task);
  const cachedState = String(record(cached.durableState).status ?? '');
  const followTaskNotices = reassigning || !cached.task ||
    ['waiting', 'starting', 'paused'].includes(cachedState) ||
    String(cachedTask.status ?? '').toLowerCase() === 'paused' ||
    typeof cachedTask.nextRunAt === 'string';
  useLiveTaskChanges(
    Boolean(taskId) && identity.ready,
    identity.key,
    [{ deviceId: deviceId || '', queryKey,
      minIntervalMs: reassigning ? 0 : followTaskNotices ? 10_000 : 120_000 }],
    queryClient
  );
  const lastExecutionStatus = useRef(executionStatus);
  useEffect(() => {
    if (lastExecutionStatus.current === executionStatus) return;
    lastExecutionStatus.current = executionStatus;
    if (taskId) void queryClient.invalidateQueries({ queryKey, exact: true });
  }, [executionStatus, taskId, queryClient, queryKey]);
  const query = useQuery({
    queryKey,
    enabled: Boolean(taskId) && identity.ready,
    staleTime: 15_000,
    retry: 1,
    queryFn: async () => {
      if (!taskId) return null;
      const scope = {
        employeeId,
        ...(sessionId ? { sessionId } : {}),
        ...(deviceId ? { deviceId } : {}),
        persistExecution: false,
      };
      const [taskResult, runsResult, capacityResult] = await Promise.all([
        executeTool({
          toolName: 'p1_task',
          args: { action: 'get', taskId },
          ...scope,
          x_aglit_ai_tool_reason: 'Read queued task status from Console',
          x_aglit_ai_risk_score: 10,
        }),
        executeTool({
          toolName: 'p1_task',
          args: { action: 'list_runs', taskId },
          ...scope,
          x_aglit_ai_tool_reason: 'Read queued task runs from Console',
          x_aglit_ai_risk_score: 10,
        }),
        executeTool({
          toolName: 'p1_task',
          args: { action: 'get_active_count' },
          ...scope,
          x_aglit_ai_tool_reason: 'Read employee capacity blockers from Console',
          x_aglit_ai_risk_score: 10,
        }),
      ]);
      if (!taskResult.success) throw new Error(taskResult.error || 'Unable to read task admission');
      const task = record(record(taskResult.data).task);
      const moved = ['committed', 'completed'].includes(record(task.reassignment).status);
      if (!moved) {
        for (const result of [runsResult, capacityResult]) {
          if (!result.success) throw new Error(result.error || 'Unable to read task admission');
        }
      }
      const runs = Array.isArray(record(runsResult.data).runs)
        ? (record(runsResult.data).runs as Array<Record<string, any>>)
        : [];
      const sortedRuns = [...runs].sort(
        (left, right) => Date.parse(String(right.startedAt)) - Date.parse(String(left.startedAt))
      );
      const latestRun =
        (sessionId ? sortedRuns.find(run => run.chatSessionId === sessionId) : undefined) ??
        sortedRuns[0];
      let durableState: Record<string, any> = {};
      let activity: Record<string, unknown> = {};
      if (!moved && latestRun?.id) {
        const detail = await executeTool({
          toolName: 'p1_task',
          args: { action: 'get_run', taskId, runId: String(latestRun.id) },
          ...scope,
          x_aglit_ai_tool_reason: 'Read queued task admission state from Console',
          x_aglit_ai_risk_score: 10,
        });
        if (!detail.success) throw new Error(detail.error || 'Unable to read task run');
        durableState = record(record(detail.data).durable_state);
        activity = record(record(detail.data).activity);
      }
      const capacity = record(capacityResult.data);
      return {
        task,
        durableState,
        latestRunId: latestRun?.id ? String(latestRun.id) : null,
        latestRunStatus: latestRun?.status ? String(latestRun.status) : null,
        hasRun: runs.length > 0 || task.source === 'chat-session' || Boolean(task.lastRunAt),
        hasPreviousRun: runs.length > 1,
        ...resolveTaskAdmissionRunActivity({
          activity,
          runSessionId: latestRun?.chatSessionId,
          sessionId,
        }),
        retryingAfterFailure: String(sortedRuns[1]?.status).toLowerCase() === 'failed',
        activeTasks: (Array.isArray(capacity.tasks) ? capacity.tasks : []) as ActiveTask[],
        activeProviderCount: Number(capacity.activeProviderCount) || 0,
        maxConcurrentProviders: Number(capacity.maxConcurrentProviders) || 0,
      };
    },
  });

  const task = query.data?.task ?? {};
  const nextRunAt = typeof task.nextRunAt === 'string' ? task.nextRunAt : null;
  const now = useTaskScheduleClock(nextRunAt);
  const reassignment = record(task.reassignment);
  const { status: reassignmentStatus } = reassignment;
  const reassignedAway = reassignmentStatus === 'committed' || reassignmentStatus === 'completed';
  const {
    deviceId: destinationDeviceId,
    employeeId: destinationEmployeeId,
    sessionId: destinationSessionId,
  } = record(reassignment.destination);
  useEffect(() => {
    if (!reassignedAway || !taskId || !sessionId || !deviceId ||
        typeof destinationDeviceId !== 'string' || typeof destinationEmployeeId !== 'string' ||
        typeof destinationSessionId !== 'string') return;
    const controller = new AbortController();
    void followOpenTaskReassignment(
      { deviceId, employeeId, sessionId },
      { deviceId: destinationDeviceId, employeeId: destinationEmployeeId, sessionId: destinationSessionId },
      taskId,
      controller.signal
    ).catch(() => {
      // Keep the original slot if the receiving computer cannot be read yet.
    });
    return () => controller.abort();
  }, [reassignmentStatus, reassignedAway, taskId, sessionId, deviceId, employeeId,
    destinationDeviceId, destinationEmployeeId, destinationSessionId]);
  const taskStatus = String(task.status ?? '')
    .trim()
    .toLowerCase();
  const taskPaused = taskStatus === 'paused';
  const delegation = record(task.delegatedExecution) as DelegatedExecution;
  const currentActive = query.data?.activeTasks.find(item => item.taskId === taskId);
  const durableState = query.data?.durableState ?? {};
  const state = String(durableState.status ?? currentActive?.state ?? '');
  const waitReason = String(durableState.wait_reason ?? currentActive?.waitReason ?? '');
  const blockedForCapacity = state === 'waiting' && waitReason === 'max_concurrency';
  const blockedForResource = state === 'waiting' && waitReason === 'exclusive_resource_busy';
  const hasPauseCondition = Boolean(durableState.wait_condition);
  const pauseCondition = record(durableState.wait_condition);
  const pauseActor = record(pauseCondition.pause_actor);
  const pausedBy =
    typeof pauseActor.display_name === 'string'
      ? pauseActor.display_name
      : typeof pauseActor.id === 'string'
        ? pauseActor.id
        : null;
  const paused =
    taskPaused ||
    state === 'paused' ||
    (state === 'waiting' &&
      hasPauseCondition &&
      waitReason !== 'max_concurrency' &&
      waitReason !== 'exclusive_resource_busy');
  const waitingForClarification =
    awaitingClarification ||
    ['awaiting_clarification', 'awaiting_user', 'input_required', 'needs_input'].includes(
      waitReason
    );
  const queued = state === 'waiting' || state === 'starting';
  const otherActiveTasks = (query.data?.activeTasks ?? []).filter(
    item => item.taskId !== taskId && (item.state === 'running' || item.state === 'starting')
  );

  const prioritize = useMutation({
    mutationFn: async () => {
      if (
        !taskId ||
        delegation.role !== 'employee' ||
        !delegation.managerEmployeeId ||
        !delegation.managerDeviceId ||
        !delegation.employeeId ||
        !delegation.originSessionId
      )
        throw new Error('The authenticated manager delegation is unavailable.');
      const result = await executeTool({
        toolName: 'p1_employee',
        args: { action: 'update', employee_id: delegation.employeeId, taskId, priority: 'p0' },
        employeeId: delegation.managerEmployeeId,
        deviceId: delegation.managerDeviceId,
        sessionId: delegation.originSessionId,
        userInitiated: true,
        x_aglit_ai_tool_reason: 'Move queued employee task to the front from Console',
        x_aglit_ai_risk_score: 40,
      });
      if (!result.success) throw new Error(result.error || 'Failed to prioritize task');
    },
    onSuccess: () =>
      queryClient.invalidateQueries({
        queryKey: taskAdmissionKey(taskId!, deviceId, sessionId, identity.key, employeeId),
      }),
  });

  const resume = useMutation({
    mutationFn: async () => {
      if (!taskId || !query.data?.latestRunId) {
        throw new Error('The paused task run is unavailable.');
      }
      const result = await executeTool({
        toolName: 'p1_task',
        args: {
          action: 'resume',
          task_id: taskId,
          run_id: query.data.latestRunId,
        },
        employeeId,
        ...(sessionId ? { sessionId } : {}),
        ...(deviceId ? { deviceId } : {}),
        userInitiated: true,
        persistExecution: true,
        x_aglit_ai_tool_reason: 'Resume the paused task from Console',
        x_aglit_ai_risk_score: 40,
      });
      if (!result.success) throw new Error(result.error || 'Failed to resume task');
    },
    onSuccess: async () => {
      setReviewOpen(false);
      await queryClient.invalidateQueries({
        queryKey: taskAdmissionKey(taskId!, deviceId, sessionId, identity.key, employeeId),
      });
    },
  });

  const bannerState = resolveTaskAdmissionBannerState({
    now,
    executionStatus,
    userStopped,
    admissionState: state,
    latestRunStatus: query.data?.latestRunStatus,
    nextRunAt: typeof task.nextRunAt === 'string' ? task.nextRunAt : null,
    scheduleTimezone: Array.isArray(task.trigger)
      ? task.trigger.find((trigger: Record<string, unknown>) => trigger.type === 'time')?.timezone
      : null,
    hasRun: query.data?.hasRun,
    taskStatus,
    taskPaused,
    queued,
    paused,
    awaitingClarification: waitingForClarification,
    blockedForCapacity,
    blockedForResource,
    retryingAfterFailure: query.data?.retryingAfterFailure ?? false,
    hasPreviousRun: query.data?.hasPreviousRun ?? false,
    hasStartedRun: query.data?.hasStartedRun ?? false,
    providerOwnerPresent: query.data?.providerOwnerPresent ?? false,
    pauseReason: paused ? waitReason : null,
    pausedBy: paused ? pausedBy : null,
  });
  // ChatDialog already renders the trigger card for this same task. Keep admission
  // failures/queue state, but present a scheduled run only once with its controls.
  const hasScheduledTriggerCard = getActiveTaskTriggers(
    Array.isArray(task.trigger) ? task.trigger : [],
    taskStatus,
    nextRunAt,
    now
  ).some(trigger => trigger.type === 'time');
  if (
    reassignedAway ||
    !bannerState.visible ||
    query.isLoading ||
    (bannerState.kind === 'scheduled' && hasScheduledTriggerCard)
  ) return null;
  const canPrioritize =
    queued &&
    task.priority !== 'p0' &&
    delegation.role === 'employee' &&
    Boolean(delegation.managerEmployeeId && delegation.managerDeviceId && delegation.originSessionId);
  const detailDialog =
    reviewOpen && typeof document !== 'undefined'
      ? ReactDOM.createPortal(
          <div className="fixed inset-0 z-[100015] flex items-end justify-center p-4 sm:items-center">
            <button
              type="button"
              aria-label="Close task admission details"
              className="absolute inset-0 bg-black/35"
              onClick={() => setReviewOpen(false)}
            />
            <section
              role="dialog"
              aria-modal="true"
              aria-labelledby="task-admission-title"
              className="relative z-10 w-full max-w-lg rounded-2xl border border-neutral-200 bg-white p-4 text-neutral-950 shadow-2xl"
            >
              <div className="flex items-start gap-3">
                <Clock3 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
                <div className="min-w-0 flex-1">
                  <h2 id="task-admission-title" className="text-sm font-semibold">
                    {bannerState.title}
                  </h2>
                  {bannerState.description ? (
                    <p className="mt-1 text-xs text-neutral-600">{bannerState.description}</p>
                  ) : null}
                </div>
                <button
                  type="button"
                  aria-label="Close"
                  className="rounded-lg p-1 text-neutral-500 hover:bg-neutral-100 hover:text-neutral-950"
                  onClick={() => setReviewOpen(false)}
                >
                  <X className="h-4 w-4" aria-hidden />
                </button>
              </div>
              {blockedForCapacity && query.data?.maxConcurrentProviders ? (
                <p className="mt-3 text-xs text-neutral-600">
                  {query.data.activeProviderCount} of {query.data.maxConcurrentProviders} task slots
                  are occupied. Running work will not be interrupted.
                </p>
              ) : null}
              {otherActiveTasks.length > 0 ? (
                <div className="mt-3 border-t border-neutral-200 pt-3 text-xs">
                  <div className="mb-1.5 font-semibold">Currently working on</div>
                  <div className="space-y-1.5">
                    {otherActiveTasks.slice(0, 3).map(item => (
                      <div key={`${item.taskId}:${item.state}`} className="flex items-center gap-2">
                        <span className="min-w-0 flex-1 truncate">{item.name}</span>
                        <span className="shrink-0 uppercase text-neutral-500">
                          {item.priority ?? 'p2'}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              ) : null}
              {prioritize.error ? (
                <p className="mt-3 text-xs text-red-700">
                  {prioritize.error instanceof Error
                    ? prioritize.error.message
                    : 'Unable to prioritize'}
                </p>
              ) : null}
              {resume.error ? (
                <p className="mt-3 text-xs text-red-700">
                  {resume.error instanceof Error ? resume.error.message : 'Unable to resume task'}
                </p>
              ) : null}
              {paused ? (
                <div className="mt-4 flex justify-end">
                  <button
                    type="button"
                    onClick={() => resume.mutate()}
                    disabled={resume.isPending || !query.data?.latestRunId}
                    className="inline-flex items-center gap-1 rounded-lg border border-neutral-300 bg-white px-3 py-1.5 text-xs font-semibold text-neutral-950 hover:bg-neutral-50 disabled:opacity-60"
                  >
                    {resume.isPending ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
                    ) : (
                      <Play className="h-3.5 w-3.5" aria-hidden />
                    )}
                    {resume.isPending ? 'Resuming…' : 'Resume task'}
                  </button>
                </div>
              ) : null}
              {canPrioritize ? (
                <div className="mt-4 flex justify-end">
                  <button
                    type="button"
                    onClick={() => prioritize.mutate()}
                    disabled={prioritize.isPending}
                    className="inline-flex items-center gap-1 rounded-lg border border-neutral-300 bg-white px-3 py-1.5 text-xs font-semibold text-neutral-950 hover:bg-neutral-50 disabled:opacity-60"
                  >
                    {prioritize.isPending ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
                    ) : (
                      <ArrowUp className="h-3.5 w-3.5" aria-hidden />
                    )}
                    Move to front
                  </button>
                </div>
              ) : null}
            </section>
          </div>,
          document.body
        )
      : null;
  const admissionCard = (
    <UserActionChatDialogCard
      title={bannerState.title}
      description={bannerState.description}
      reviewTestId="task-admission-review-button"
      onReview={() => setReviewOpen(true)}
    />
  );
  return (
    <>
      {admissionCard}
      {detailDialog}
    </>
  );
}
