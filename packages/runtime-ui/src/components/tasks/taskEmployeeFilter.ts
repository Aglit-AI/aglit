import type { components } from '@aglit-ai/types/generated/desktop-api-types';

type Task = components['schemas']['Task'];

/** Presentation filtering only; collection access is enforced by the backend. */
export function matchesTaskEmployee(task: Task | undefined, employeeId: string | null): boolean {
  if (!employeeId) return true;
  const delegation = task?.delegatedExecution;
  return Boolean(
    delegation && delegation.role === 'manager' && delegation.employeeId === employeeId
  );
}
