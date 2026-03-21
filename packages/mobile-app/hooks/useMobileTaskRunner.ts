import { useMemo } from 'react';

import { useMobileTaskRunnerStore } from '../stores/mobile-task-runner-store';

export function useMobileTaskRunner() {
  const runTask = useMobileTaskRunnerStore(state => state.runTask);
  const runningTaskId = useMobileTaskRunnerStore(state => state.runningTaskId);
  const isRestoringSession = useMobileTaskRunnerStore(state => state.isRestoringSession);
  const tasksLoading = useMobileTaskRunnerStore(state => state.tasksLoading);

  const canRunTasks = useMemo(
    () => !isRestoringSession && !tasksLoading && !runningTaskId,
    [isRestoringSession, runningTaskId, tasksLoading]
  );

  return {
    runTask,
    runningTaskId,
    isRestoringSession,
    tasksLoading,
    canRunTasks,
  };
}
