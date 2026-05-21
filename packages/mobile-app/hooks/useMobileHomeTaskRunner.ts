import { useCallback, useEffect, type MutableRefObject } from 'react';
import { Alert } from 'react-native';
import type { MobileAnalyticsParams } from '../analytics';
import type { TypedTFunction } from '../i18n';
import { useMobileTaskRunnerStore } from '../stores/mobile-task-runner-store';
import { useMobileRemoteSelectionStore } from '../stores/mobile-remote-selection-store';
import type { ActiveChatTarget } from '../types/mobileApp';
import type { MobileToolExecutor } from './useMobileToolExecutors';

type TaskRecord = {
  id: string;
  name?: string;
  sequence?: unknown;
};

type TaskRunPayload = Record<string, unknown>;

type UseMobileHomeTaskRunnerProps = {
  runningTaskId: string | null;
  isRestoringSession: boolean;
  tasksLoading: boolean;
  setRunningTaskId: (value: string | null | ((current: string | null) => string | null)) => void;
  logAppEvent: (eventName: string, params?: MobileAnalyticsParams) => void;
  executeTaskTool: MobileToolExecutor<'p1_task'>;
  selectedChatLandingAgentIdRef: MutableRefObject<string | null>;
  selectedWorkspaceIdRef: MutableRefObject<string | null>;
  resolveAgentTarget: (
    agentId: string,
    fallbackDeviceId: string | null
  ) => { agentId: string; baseAgentId: string; deviceId: string | null };
  activeRemoteDeviceIdRef: MutableRefObject<string | null>;
  rootAgentId: string;
  queueActiveChat: (target: ActiveChatTarget) => void;
  loadTasks: () => Promise<void> | void;
  loadHomeReferences: () => Promise<void> | void;
  suppressAutoTwoFactorDialogRef: MutableRefObject<boolean>;
  t: TypedTFunction;
};

const toTrimmedString = (value: unknown): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
};

const toObjectRecord = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

const extractTaskRunSessionId = (payload: TaskRunPayload): string | null => {
  const isTaskSessionId = (value: string | null): value is string =>
    Boolean(value && value.startsWith('task-'));

  const top = toObjectRecord(payload);
  if (!top) {
    return null;
  }
  const run = toObjectRecord(top.run);
  const data = toObjectRecord(top.data);
  const dataRun = toObjectRecord(data?.run);
  const actionSnapshot = toObjectRecord(top.actionSnapshot);
  const triggerSnapshot = toObjectRecord(top.triggerSnapshot);
  const topMeta = toObjectRecord(top._meta);

  const directCandidates = [
    toTrimmedString(dataRun?.sessionId),
    toTrimmedString(dataRun?.session_id),
    toTrimmedString(dataRun?.taskSessionId),
    toTrimmedString(dataRun?.task_session_id),
    toTrimmedString(data?.sessionId),
    toTrimmedString(data?.session_id),
    toTrimmedString(run?.sessionId),
    toTrimmedString(run?.session_id),
    toTrimmedString(run?.taskSessionId),
    toTrimmedString(run?.task_session_id),
    toTrimmedString(actionSnapshot?.sessionId),
    toTrimmedString(actionSnapshot?.session_id),
    toTrimmedString(triggerSnapshot?.sessionId),
    toTrimmedString(triggerSnapshot?.session_id),
    toTrimmedString(topMeta?.sessionId),
    toTrimmedString(topMeta?.session_id),
    toTrimmedString(top.sessionId),
    toTrimmedString(top.session_id),
  ];
  for (const candidate of directCandidates) {
    if (isTaskSessionId(candidate)) {
      return candidate;
    }
  }

  const taskId =
    toTrimmedString(data?.taskId) ??
    toTrimmedString(data?.task_id) ??
    toTrimmedString(dataRun?.taskId) ??
    toTrimmedString(dataRun?.task_id) ??
    toTrimmedString(top.taskId) ??
    toTrimmedString(top.task_id) ??
    toTrimmedString(run?.taskId) ??
    toTrimmedString(run?.task_id);
  const runId =
    toTrimmedString(data?.runId) ??
    toTrimmedString(data?.run_id) ??
    toTrimmedString(dataRun?.runId) ??
    toTrimmedString(dataRun?.run_id) ??
    toTrimmedString(dataRun?.id) ??
    toTrimmedString(top.runId) ??
    toTrimmedString(top.run_id) ??
    toTrimmedString(run?.runId) ??
    toTrimmedString(run?.run_id) ??
    toTrimmedString(run?.id);
  if (taskId && runId) {
    return `task-${taskId}-${runId}`;
  }

  // Last-resort walk: only accept task-prefixed session ids to avoid opening unrelated chats.
  const seen = new Set<unknown>();
  const walk = (value: unknown, depth: number): string | null => {
    if (depth > 7 || value == null) {
      return null;
    }
    const direct = toTrimmedString(value);
    if (isTaskSessionId(direct)) {
      return direct;
    }
    if (Array.isArray(value)) {
      for (const item of value) {
        const nested = walk(item, depth + 1);
        if (nested) {
          return nested;
        }
      }
      return null;
    }
    if (typeof value !== 'object') {
      return null;
    }
    if (seen.has(value)) {
      return null;
    }
    seen.add(value);

    const record = value as Record<string, unknown>;
    const nestedPriority = [
      record.run,
      record.actionSnapshot,
      record.triggerSnapshot,
      record._meta,
      record.result,
      record.metadata,
    ];
    for (const item of nestedPriority) {
      const nested = walk(item, depth + 1);
      if (nested) {
        return nested;
      }
    }
    for (const item of Object.values(record)) {
      const nested = walk(item, depth + 1);
      if (nested) {
        return nested;
      }
    }
    return null;
  };

  return walk(payload, 0);
};

const extractTaskRunId = (payload: TaskRunPayload): string | null => {
  const top = toObjectRecord(payload);
  if (!top) {
    return null;
  }
  const run = toObjectRecord(top.run);
  const data = toObjectRecord(top.data);
  const dataRun = toObjectRecord(data?.run);
  return (
    toTrimmedString(data?.runId) ??
    toTrimmedString(data?.run_id) ??
    toTrimmedString(dataRun?.runId) ??
    toTrimmedString(dataRun?.run_id) ??
    toTrimmedString(dataRun?.id) ??
    toTrimmedString(top.runId) ??
    toTrimmedString(top.run_id) ??
    toTrimmedString(run?.runId) ??
    toTrimmedString(run?.run_id) ??
    toTrimmedString(run?.id)
  );
};

const extractTaskRunAgentId = (payload: TaskRunPayload): string | null => {
  const top = toObjectRecord(payload);
  if (!top) {
    return null;
  }
  const run = toObjectRecord(top.run);
  const data = toObjectRecord(top.data);
  const dataRun = toObjectRecord(data?.run);
  const actionSnapshot = toObjectRecord(top.actionSnapshot);
  const triggerSnapshot = toObjectRecord(top.triggerSnapshot);
  const topMeta = toObjectRecord(top._meta);

  return (
    toTrimmedString(dataRun?.agentId) ??
    toTrimmedString(dataRun?.agent_id) ??
    toTrimmedString(data?.agentId) ??
    toTrimmedString(data?.agent_id) ??
    toTrimmedString(run?.agentId) ??
    toTrimmedString(run?.agent_id) ??
    toTrimmedString(actionSnapshot?.agentId) ??
    toTrimmedString(actionSnapshot?.agent_id) ??
    toTrimmedString(triggerSnapshot?.agentId) ??
    toTrimmedString(triggerSnapshot?.agent_id) ??
    toTrimmedString(topMeta?.agentId) ??
    toTrimmedString(topMeta?.agent_id) ??
    toTrimmedString(top.agentId) ??
    toTrimmedString(top.agent_id)
  );
};

const extractTaskConfiguredAgentId = (task: TaskRecord): string | null => {
  const taskRecord = toObjectRecord(task);
  const sequence = toObjectRecord(taskRecord?.sequence);
  const tool = toObjectRecord(sequence?.tool);
  const config = toObjectRecord(tool?.config);
  return toTrimmedString(config?.agentId);
};

export function useMobileHomeTaskRunner(props: UseMobileHomeTaskRunnerProps) {
  const {
    runningTaskId,
    isRestoringSession,
    tasksLoading,
    setRunningTaskId,
    logAppEvent,
    executeTaskTool,
    selectedChatLandingAgentIdRef,
    selectedWorkspaceIdRef,
    resolveAgentTarget,
    activeRemoteDeviceIdRef,
    rootAgentId,
    queueActiveChat,
    loadTasks,
    loadHomeReferences,
    suppressAutoTwoFactorDialogRef,
    t,
  } = props;
  const setTaskRunnerState = useMobileTaskRunnerStore(state => state.setTaskRunnerState);
  const selectedRemoteWorkspaceId = useMobileRemoteSelectionStore(
    state => state.selectedWorkspaceId
  );

  const runTaskFromHome = useCallback(
    async (task: TaskRecord) => {
      const selectedWorkspaceId =
        toTrimmedString(selectedRemoteWorkspaceId) ??
        toTrimmedString(selectedWorkspaceIdRef.current);
      const taskToolWorkspaceArgs = selectedWorkspaceId ? { workspaceId: selectedWorkspaceId } : {};
      console.log('[mobile task launch] enter runTaskFromHome', {
        tappedTaskId: task.id,
        workspaceId: selectedWorkspaceId,
        isRestoringSession,
        runningTaskId,
      });
      if (runningTaskId) {
        console.log(
          '[mobile task launch] skipping launch because another task is already running',
          {
            tappedTaskId: task.id,
            runningTaskId,
            isRestoringSession,
          }
        );
        return;
      }
      if (isRestoringSession) {
        console.log('[mobile task launch] launching during restore flow', {
          tappedTaskId: task.id,
          isRestoringSession,
        });
      }
      suppressAutoTwoFactorDialogRef.current = true;
      setRunningTaskId(task.id);
      logAppEvent('task_launch_started', {
        source: 'mobile_home',
        task_id: task.id,
      });

      try {
        const runResult = await executeTaskTool(
          {
            action: 'run',
            taskId: task.id,
            triggerSource: 'manual',
            ...taskToolWorkspaceArgs,
            executionContext: {
              suppressDesktopFocus: true,
            },
          },
          `UI: Launch task ${task.id} from mobile home`
        );
        console.log('[mobile task launch] run result summary', {
          taskId: task.id,
          topKeys: Object.keys(runResult),
          dataKeys: Object.keys(toObjectRecord(runResult.data) ?? {}),
          runId: extractTaskRunId(runResult),
          sessionId: extractTaskRunSessionId(runResult),
          agentId: extractTaskRunAgentId(runResult),
        });
        logAppEvent('task_launch_completed', {
          source: 'mobile_home',
          task_id: task.id,
        });
        let launchedSessionId = extractTaskRunSessionId(runResult);
        let launchedAgentId =
          extractTaskRunAgentId(runResult) ?? extractTaskConfiguredAgentId(task) ?? null;
        const runId = extractTaskRunId(runResult);
        if ((!launchedSessionId || !launchedAgentId) && runId) {
          const runDetailResult = await executeTaskTool(
            {
              action: 'get_run',
              taskId: task.id,
              runId,
              ...taskToolWorkspaceArgs,
            },
            `UI: Resolve session for task run ${task.id}/${runId}`
          );
          launchedSessionId = extractTaskRunSessionId(runDetailResult) ?? launchedSessionId;
          launchedAgentId = extractTaskRunAgentId(runDetailResult) ?? launchedAgentId;
        }
        if (!launchedSessionId || !launchedAgentId) {
          const listRunsResult = await executeTaskTool(
            {
              action: 'list_runs',
              taskId: task.id,
              ...taskToolWorkspaceArgs,
            },
            `UI: Resolve latest run session for task ${task.id}`
          );
          launchedSessionId = extractTaskRunSessionId(listRunsResult) ?? launchedSessionId;
          launchedAgentId = extractTaskRunAgentId(listRunsResult) ?? launchedAgentId;
        }
        if (launchedSessionId) {
          const taskName =
            typeof task.name === 'string' && task.name.trim().length > 0
              ? task.name.trim()
              : t('mobileApp.tasks.taskChat');
          console.log('[mobile task launch] resolved target', {
            taskId: task.id,
            sessionId: launchedSessionId,
            agentId: launchedAgentId,
            selectedChatLandingAgentId: selectedChatLandingAgentIdRef.current,
            selectedWorkspaceId: selectedWorkspaceIdRef.current,
          });
          const taskChatAgentId = launchedAgentId ?? rootAgentId;
          const resolvedAgent = resolveAgentTarget(
            taskChatAgentId,
            activeRemoteDeviceIdRef.current
          );
          if (!resolvedAgent.deviceId) {
            throw new Error('No remote device selected for task chat.');
          }
          queueActiveChat({
            agentId: resolvedAgent.agentId,
            title: taskName,
            sessionId: launchedSessionId,
            mode: 'chat',
            deviceId: resolvedAgent.deviceId,
            openLoadingImmediately: true,
          });
          logAppEvent('task_launch_chat_opened', {
            source: 'mobile_home',
            task_id: task.id,
            session_id_present: true,
          });
        }
      } catch (error) {
        console.error('Failed to run task from mobile home', error);
        logAppEvent('task_launch_failed', {
          source: 'mobile_home',
          task_id: task.id,
          reason: error instanceof Error ? error.name : 'unknown',
        });
        Alert.alert(
          t('mobileApp.errors.unableLaunchTask'),
          error instanceof Error ? error.message : t('mobileApp.errors.pleaseTryAgain')
        );
      } finally {
        setRunningTaskId((current: string | null) => (current === task.id ? null : current));
        void loadTasks();
        void loadHomeReferences();
      }
    },
    [
      activeRemoteDeviceIdRef,
      executeTaskTool,
      extractTaskRunAgentId,
      extractTaskRunId,
      extractTaskRunSessionId,
      isRestoringSession,
      loadHomeReferences,
      loadTasks,
      logAppEvent,
      queueActiveChat,
      resolveAgentTarget,
      rootAgentId,
      runningTaskId,
      selectedChatLandingAgentIdRef,
      selectedWorkspaceIdRef,
      selectedRemoteWorkspaceId,
      setRunningTaskId,
      suppressAutoTwoFactorDialogRef,
      t,
    ]
  );

  useEffect(() => {
    setTaskRunnerState({
      runTask: runTaskFromHome as (task: unknown) => Promise<void>,
      runningTaskId,
      isRestoringSession,
      tasksLoading,
    });
  }, [isRestoringSession, runTaskFromHome, runningTaskId, setTaskRunnerState, tasksLoading]);

  return { runTaskFromHome };
}
