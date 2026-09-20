export type TaskAdmissionBannerState = {
  visible: boolean;
  title: string;
  description?: string;
  tone: 'amber' | 'blue';
  showSpinner: boolean;
};

export const resolveTaskAdmissionBannerState = ({
  executionStatus,
  queued,
  blockedForCapacity,
  blockedForResource,
}: {
  executionStatus?: string | null;
  queued: boolean;
  blockedForCapacity: boolean;
  blockedForResource: boolean;
}): TaskAdmissionBannerState => {
  const normalizedStatus = executionStatus?.trim().toLowerCase();
  if (normalizedStatus === 'interrupted') {
    return {
      visible: true,
      title: 'Agent was interrupted',
      description:
        'This task is safe and will resume automatically when an agent slot is available.',
      tone: 'amber',
      showSpinner: false,
    };
  }
  if (normalizedStatus === 'resuming') {
    return {
      visible: true,
      title: 'Resuming task',
      description: 'The agent is restoring this task from its last saved state.',
      tone: 'blue',
      showSpinner: true,
    };
  }
  // The chat execution stream is authoritative once work has moved beyond
  // admission. Polled task-run state can briefly remain `waiting`/`starting`.
  if (normalizedStatus && normalizedStatus !== 'queued') {
    return { visible: false, title: '', tone: 'amber', showSpinner: false };
  }
  if (!queued) {
    return { visible: false, title: '', tone: 'amber', showSpinner: false };
  }
  return {
    visible: true,
    title: blockedForCapacity
      ? 'Waiting for an employee task slot'
      : blockedForResource
        ? 'Waiting for a required device resource'
        : 'Queued for employee runtime admission',
    tone: 'amber',
    showSpinner: false,
  };
};
