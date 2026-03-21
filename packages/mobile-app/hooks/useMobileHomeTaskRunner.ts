import { useCallback, useEffect } from 'react';
import { Alert } from 'react-native';
import { useMobileTaskRunnerStore } from '../stores/mobile-task-runner-store';

export function useMobileHomeTaskRunner(props: any) {
  const {
    runningTaskId,
    isRestoringSession,
    tasksLoading,
    setRunningTaskId,
    logAppEvent,
    executeTaskTool,
    extractTaskRunSessionId,
    extractTaskRunAgentId,
    extractTaskRunId,
    toTrimmedString,
    selectedChatLandingAgentIdRef,
    selectedChatLandingAglitIdRef,
    resolveAgentTarget,
    activeRemoteDeviceIdRef,
    rootAgentId,
    queueActiveChat,
    loadTasks,
    loadHomeReferences,
    loadHomeWidgets,
    t,
  } = props;
  const setTaskRunnerState = useMobileTaskRunnerStore(state => state.setTaskRunnerState);

  const runTaskFromHome = useCallback(
    async (task: any) => {
      if (runningTaskId || isRestoringSession) {
        return;
      }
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
            executionContext: {
              suppressDesktopFocus: true,
            },
          },
          `UI: Launch task ${task.id} from mobile home`
        );
        logAppEvent('task_launch_completed', {
          source: 'mobile_home',
          task_id: task.id,
        });
        let launchedSessionId = extractTaskRunSessionId(runResult);
        let launchedAgentId =
          extractTaskRunAgentId(runResult) ??
          toTrimmedString((task as Record<string, unknown>).agentId) ??
          selectedChatLandingAgentIdRef.current ??
          null;
        const runId = extractTaskRunId(runResult);
        if (!launchedSessionId && runId) {
          const runDetailResult = await executeTaskTool(
            {
              action: 'get_run',
              taskId: task.id,
              runId,
            },
            `UI: Resolve session for task run ${task.id}/${runId}`
          );
          launchedSessionId = extractTaskRunSessionId(runDetailResult);
          launchedAgentId = extractTaskRunAgentId(runDetailResult) ?? launchedAgentId;
        }
        if (!launchedSessionId) {
          const listRunsResult = await executeTaskTool(
            {
              action: 'list_runs',
              taskId: task.id,
            },
            `UI: Resolve latest run session for task ${task.id}`
          );
          launchedSessionId = extractTaskRunSessionId(listRunsResult);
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
            selectedChatLandingAglitId: selectedChatLandingAglitIdRef.current,
          });
          const resolvedAgent = resolveAgentTarget(
            launchedAgentId || rootAgentId,
            activeRemoteDeviceIdRef.current
          );
          queueActiveChat({
            agentId: resolvedAgent.agentId,
            title: taskName,
            sessionId: launchedSessionId,
            mode: 'chat',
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
        void loadHomeWidgets();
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
      loadHomeWidgets,
      loadTasks,
      logAppEvent,
      queueActiveChat,
      resolveAgentTarget,
      rootAgentId,
      runningTaskId,
      selectedChatLandingAgentIdRef,
      selectedChatLandingAglitIdRef,
      setRunningTaskId,
      t,
      toTrimmedString,
    ]
  );

  useEffect(() => {
    setTaskRunnerState({
      runTask: runTaskFromHome,
      runningTaskId,
      isRestoringSession,
      tasksLoading,
    });
  }, [isRestoringSession, runTaskFromHome, runningTaskId, setTaskRunnerState, tasksLoading]);

  return { runTaskFromHome };
}
