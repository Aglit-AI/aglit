import type { EmployeeTaskHandoffMetadata } from '@aglit-ai/types/tool-types';

type RecordValue = Record<string, unknown>;
const record = (value: unknown): RecordValue | undefined =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as RecordValue : undefined;
const text = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() ? value.trim() : undefined;

export type EmployeeAdmissionStatus = EmployeeTaskHandoffMetadata['admission_status'];

/** Task lifecycle (active) is not execution admission. Never parse summaries as state. */
export function resolveEmployeeHandoffState(action: string, outcome: RecordValue, recovered: boolean) {
  const durable = record(outcome.durable_state);
  const task = record(outcome.task);
  const status = text(durable?.status) ?? text(outcome.status);
  let admissionStatus: EmployeeAdmissionStatus;
  if (action === 'create' && !recovered) admissionStatus = 'created';
  else if (status === 'pending' || status === 'starting') admissionStatus = 'queued';
  else if (status === 'succeeded') admissionStatus = 'completed';
  else if (status && ['started', 'queued', 'waiting', 'paused', 'completed', 'failed', 'cancelled'].includes(status)) {
    admissionStatus = status as EmployeeAdmissionStatus;
  } else if (durable?.status === 'running') admissionStatus = 'running';
  else admissionStatus = 'unknown';

  const reason = text(durable?.wait_reason) ?? text(outcome.reason);
  const condition = text(durable?.condition_label) ?? text(outcome.condition_label);
  const nextRunAt = text(task?.nextRunAt) ?? text(outcome.nextRunAt);
  const admissionReason = reason === 'max_concurrency' ? 'Waiting for capacity on the employee laptop' :
    reason === 'exclusive_resource_busy' ? 'Waiting for the required device resource' : undefined;
  // A recovered task-only receipt can prove a draft prerequisite, but not run admission.
  const draftPrerequisite = task?.status === 'draft' &&
    (admissionStatus === 'unknown' || admissionStatus === 'created')
      ? 'Activate the draft task before requesting execution' : undefined;
  const startCriteria = condition ?? admissionReason ?? draftPrerequisite ??
    (nextRunAt ? `Scheduled for ${nextRunAt}` :
      admissionStatus === 'created' ? 'Awaiting a start request' :
      admissionStatus === 'queued' ? 'Awaiting employee runtime admission' :
      admissionStatus === 'started' ? 'Admitted; assistant execution not yet confirmed' :
      admissionStatus === 'running' ? 'Assistant execution confirmed' :
      admissionStatus === 'completed' ? 'Execution completed' : 'Pending confirmation');
  return { admission_status: admissionStatus, admission_reason: admissionReason, start_criteria: startCriteria };
}
