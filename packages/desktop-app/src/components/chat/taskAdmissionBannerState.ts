export type TaskAdmissionBannerState = {
  visible: boolean;
  title: string;
  description?: string;
  kind?: 'queued' | 'paused';
};

export const resolveTaskAdmissionBannerState = ({
  executionStatus,
  queued,
  paused,
  awaitingClarification,
  blockedForCapacity,
  blockedForResource,
}: {
  executionStatus?: string | null;
  queued: boolean;
  paused: boolean;
  awaitingClarification: boolean;
  blockedForCapacity: boolean;
  blockedForResource: boolean;
}): TaskAdmissionBannerState => {
  const normalizedStatus = executionStatus?.trim().toLowerCase();
  if (awaitingClarification) {
    return { visible: false, title: '' };
  }
  if (normalizedStatus === 'paused' || normalizedStatus === 'interrupted') {
    return {
      visible: true,
      title: 'Task paused',
      description: 'This task is paused and can continue when an employee runtime is available.',
      kind: 'paused',
    };
  }
  // The chat execution stream is authoritative once work has moved beyond
  // admission. Polled task-run state can briefly remain `waiting`/`starting`.
  if (normalizedStatus && normalizedStatus !== 'queued') {
    return { visible: false, title: '' };
  }
  if (paused) {
    return {
      visible: true,
      title: 'Task paused',
      description: 'This task is paused and can continue when an employee runtime is available.',
      kind: 'paused',
    };
  }
  if (!queued) {
    return { visible: false, title: '' };
  }
  return {
    visible: true,
    title: blockedForCapacity
      ? 'Waiting for an employee task slot'
      : blockedForResource
        ? 'Waiting for a required device resource'
        : 'Queued for employee runtime admission',
    description: 'This task has not started yet.',
    kind: 'queued',
  };
};
