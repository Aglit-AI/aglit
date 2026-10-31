export type TaskEmployeeSelectionIdentity = {
  employeeId: string;
  deviceId: string;
};

export type StoredTaskEmployeeSelection = {
  scopeKey: string;
  employeeId: string | null;
};

const trimmed = (value?: string | null) => value?.trim() || '';

const employeeForDevice = (
  deviceId: string,
  employees: TaskEmployeeSelectionIdentity[],
  extras: Array<TaskEmployeeSelectionIdentity | null | undefined>
) =>
  employees.find(employee => employee.deviceId === deviceId) ||
  extras.find(employee => employee?.deviceId === deviceId) ||
  null;

/** First-load selection follows the Tasks route device, never a mismatched list `self`. */
export function resolveTaskEmployeeSelectionId(input: {
  storedSelection?: StoredTaskEmployeeSelection | null;
  scopeKey: string;
  routeDeviceId?: string | null;
  owner?: TaskEmployeeSelectionIdentity | null;
  employees: TaskEmployeeSelectionIdentity[];
  sourceEmployee?: TaskEmployeeSelectionIdentity | null;
  userPicked?: boolean;
}): string | null {
  // Keep an explicit Tasks-page pick. Ignore leftover session storage on Chat -> Tasks.
  if (input.userPicked && input.storedSelection?.scopeKey === input.scopeKey) {
    return input.storedSelection.employeeId;
  }
  const routeDeviceId = trimmed(input.routeDeviceId);
  if (!routeDeviceId) return null;
  const routeEmployee = employeeForDevice(routeDeviceId, input.employees, [
    input.sourceEmployee,
    input.owner,
  ]);
  if (!routeEmployee) return null;
  return routeEmployee.employeeId === input.owner?.employeeId ? null : routeEmployee.employeeId;
}

/** Chat → Tasks is a new visit; keep an in-page pick only while the visit stays the same. */
export function taskEmployeeVisitKey(
  view?: string | null,
  routeDeviceId?: string | null
): string {
  return `${trimmed(view)}:${trimmed(routeDeviceId)}`;
}

export function consumeTaskEmployeeVisitReset(input: {
  visitKey: string;
  previousVisitKey: string;
  userPicked: boolean;
}): { visitKey: string; userPicked: boolean } {
  if (input.visitKey === input.previousVisitKey) {
    return { visitKey: input.previousVisitKey, userPicked: input.userPicked };
  }
  return { visitKey: input.visitKey, userPicked: false };
}

/** Header selection keeps the route/owner device ahead of directory order. */
export function resolveTaskHeaderSelectedDeviceId(input: {
  selectedEmployeeDeviceId?: string | null;
  routeDeviceId?: string | null;
  ownerDeviceId?: string | null;
  collectionDeviceId?: string | null;
  firstDeviceId?: string | null;
  fallbackDeviceId: string;
}): string {
  return (
    trimmed(input.selectedEmployeeDeviceId) ||
    trimmed(input.routeDeviceId) ||
    trimmed(input.ownerDeviceId) ||
    trimmed(input.collectionDeviceId) ||
    trimmed(input.firstDeviceId) ||
    input.fallbackDeviceId
  );
}

export const EMPLOYEE_CHAT_LOADING_TIMEOUT_MS = 8000;

export type EmployeeChatLoadStatus = 'idle' | 'loading' | 'timeout' | 'error';

/** Discard stale employee-load requests when the selected task or employee changes. */
export function resolveEmployeeChatLoadStatus(input: {
  enabled: boolean;
  ready: boolean;
  error?: boolean;
  timedOut: boolean;
  requestId: number;
  latestRequestId: number;
}): EmployeeChatLoadStatus {
  if (!input.enabled || input.requestId !== input.latestRequestId) return 'idle';
  if (input.ready) return 'idle';
  if (input.error) return 'error';
  if (input.timedOut) return 'timeout';
  return 'loading';
}
