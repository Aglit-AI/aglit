import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertCircle, ArrowUp, Loader2 } from 'lucide-react';

import { executeTool } from '../../hooks/useToolsAPI';

type Props = {
  taskId: string | null;
  sessionId: string | null;
  agentId: string;
  deviceId?: string | null;
  workspaceId?: string | null;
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
  managerAgentId?: string;
  employeeId?: string;
  originSessionId?: string;
};
const record = (value: unknown): Record<string, any> =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, any>) : {};
const taskAdmissionKey = (taskId: string, deviceId?: string | null) => [
  'task-admission',
  deviceId || 'local',
  taskId,
];

export function TaskAdmissionBanner({ taskId, sessionId, agentId, deviceId, workspaceId }: Props) {
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: taskId ? taskAdmissionKey(taskId, deviceId) : ['task-admission', 'disabled'],
    enabled: Boolean(taskId),
    refetchInterval: 5_000,
    queryFn: async () => {
      if (!taskId) return null;
      const scope = {
        agentId,
        ...(sessionId ? { sessionId } : {}),
        ...(deviceId ? { deviceId } : {}),
        ...(workspaceId ? { workspaceId } : {}),
        persistExecution: false,
      };
      const [taskResult, runsResult, capacityResult] = await Promise.all([
        executeTool({
          toolName: 'p1_task',
          args: { action: 'get', taskId },
          ...scope,
          x_aglit_ai_tool_reason: 'UI: Read queued task status',
          x_aglit_ai_risk_score: 10,
        }),
        executeTool({
          toolName: 'p1_task',
          args: { action: 'list_runs', taskId },
          ...scope,
          x_aglit_ai_tool_reason: 'UI: Read queued task runs',
          x_aglit_ai_risk_score: 10,
        }),
        executeTool({
          toolName: 'p1_task',
          args: { action: 'get_active_count' },
          ...scope,
          x_aglit_ai_tool_reason: 'UI: Read employee capacity blockers',
          x_aglit_ai_risk_score: 10,
        }),
      ]);
      const task = record(record(taskResult.data).task);
      const runs = Array.isArray(record(runsResult.data).runs)
        ? (record(runsResult.data).runs as Array<Record<string, any>>)
        : [];
      const latestRun = [...runs].sort(
        (left, right) => Date.parse(String(right.startedAt)) - Date.parse(String(left.startedAt))
      )[0];
      let durableState: Record<string, any> = {};
      if (latestRun?.id) {
        const detail = await executeTool({
          toolName: 'p1_task',
          args: { action: 'get_run', taskId, runId: String(latestRun.id) },
          ...scope,
          x_aglit_ai_tool_reason: 'UI: Read queued task admission state',
          x_aglit_ai_risk_score: 10,
        });
        durableState = record(record(detail.data).durable_state);
      }
      const capacity = record(capacityResult.data);
      return {
        task,
        durableState,
        activeTasks: (Array.isArray(capacity.tasks) ? capacity.tasks : []) as ActiveTask[],
        activeProviderCount: Number(capacity.activeProviderCount) || 0,
        maxConcurrentProviders: Number(capacity.maxConcurrentProviders) || 0,
      };
    },
  });

  const task = query.data?.task ?? {};
  const delegation = record(task.delegatedExecution) as DelegatedExecution;
  const currentActive = query.data?.activeTasks.find(item => item.taskId === taskId);
  const durableState = query.data?.durableState ?? {};
  const state = String(durableState.status ?? currentActive?.state ?? '');
  const waitReason = String(durableState.wait_reason ?? currentActive?.waitReason ?? '');
  const blockedForCapacity = state === 'waiting' && waitReason === 'max_concurrency';
  const blockedForResource = state === 'waiting' && waitReason === 'exclusive_resource_busy';
  const queued = state === 'waiting' || state === 'starting';
  const otherActiveTasks = (query.data?.activeTasks ?? []).filter(
    item => item.taskId !== taskId && (item.state === 'running' || item.state === 'starting')
  );

  const prioritize = useMutation({
    mutationFn: async () => {
      if (
        !taskId ||
        delegation.role !== 'employee' ||
        !delegation.managerAgentId ||
        !delegation.managerDeviceId ||
        !delegation.employeeId ||
        !delegation.originSessionId
      )
        throw new Error('The authenticated manager delegation is unavailable.');
      const result = await executeTool({
        toolName: 'p1_employee',
        args: { action: 'update', employee_id: delegation.employeeId, taskId, priority: 'p0' },
        agentId: delegation.managerAgentId,
        deviceId: delegation.managerDeviceId,
        sessionId: delegation.originSessionId,
        ...(workspaceId ? { workspaceId } : {}),
        userInitiated: true,
        hiddenFromConversation: false,
        x_aglit_ai_tool_reason: 'UI: Move queued employee task to the front',
        x_aglit_ai_risk_score: 40,
      });
      if (!result.success) throw new Error(result.error || 'Failed to prioritize task');
    },
    onSuccess: () =>
      queryClient.invalidateQueries({ queryKey: taskAdmissionKey(taskId!, deviceId) }),
  });

  if (!taskId || query.isLoading || !queued) return null;
  const reason = blockedForCapacity
    ? 'Waiting for an employee task slot'
    : blockedForResource
      ? 'Waiting for a required device resource'
      : 'Queued for employee runtime admission';
  const canPrioritize =
    task.priority !== 'p0' &&
    delegation.role === 'employee' &&
    Boolean(delegation.managerAgentId && delegation.managerDeviceId && delegation.originSessionId);
  return (
    <div className="mx-3 mt-3 rounded-xl border border-amber-300/70 bg-amber-50 px-3 py-2.5 text-amber-950 shadow-sm dark:border-amber-700/60 dark:bg-amber-950/40 dark:text-amber-100">
      <div className="flex items-start gap-2">
        <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
        <div className="min-w-0 flex-1">
          <div className="text-sm font-semibold">{reason}</div>
          {blockedForCapacity && query.data?.maxConcurrentProviders ? (
            <div className="mt-0.5 text-xs opacity-80">
              {query.data.activeProviderCount} of {query.data.maxConcurrentProviders} task slots are
              currently occupied. Running work will not be interrupted.
            </div>
          ) : null}
          {otherActiveTasks.length > 0 ? (
            <div className="mt-2 space-y-1 text-xs">
              <div className="font-medium opacity-75">Currently working on</div>
              {otherActiveTasks.slice(0, 3).map(item => (
                <div key={`${item.taskId}:${item.state}`} className="flex items-center gap-2">
                  <span className="min-w-0 flex-1 truncate">{item.name}</span>
                  <span className="shrink-0 uppercase opacity-60">{item.priority ?? 'p2'}</span>
                </div>
              ))}
            </div>
          ) : null}
          {prioritize.error ? (
            <div className="mt-2 text-xs text-red-700 dark:text-red-300">
              {prioritize.error instanceof Error
                ? prioritize.error.message
                : 'Unable to prioritize'}
            </div>
          ) : null}
        </div>
        {canPrioritize ? (
          <button
            type="button"
            onClick={() => prioritize.mutate()}
            disabled={prioritize.isPending}
            className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-amber-400/70 bg-white/70 px-2 py-1 text-xs font-semibold hover:bg-white disabled:opacity-60 dark:bg-black/20 dark:hover:bg-black/30"
            title="Set this task to P0 so it is selected before lower-priority queued work. Running tasks are not interrupted."
          >
            {prioritize.isPending ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
            ) : (
              <ArrowUp className="h-3.5 w-3.5" aria-hidden />
            )}
            Move to front
          </button>
        ) : null}
      </div>
    </div>
  );
}
