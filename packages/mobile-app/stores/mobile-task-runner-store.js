import { create } from 'zustand';

export const useMobileTaskRunnerStore = create(set => ({
  runTask: null,
  runningTaskId: null,
  isRestoringSession: false,
  tasksLoading: false,
  setTaskRunnerState: value => set(value),
}));
