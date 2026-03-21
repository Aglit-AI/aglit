import { create } from 'zustand';

type MobileTaskRunnerStoreState = {
  runTask: ((task: unknown) => Promise<void>) | null;
  runningTaskId: string | null;
  isRestoringSession: boolean;
  tasksLoading: boolean;
  setTaskRunnerState: (value: {
    runTask: ((task: unknown) => Promise<void>) | null;
    runningTaskId: string | null;
    isRestoringSession: boolean;
    tasksLoading: boolean;
  }) => void;
};

export const useMobileTaskRunnerStore = create<MobileTaskRunnerStoreState>(set => ({
  runTask: null,
  runningTaskId: null,
  isRestoringSession: false,
  tasksLoading: false,
  setTaskRunnerState: value => set(value),
}));
