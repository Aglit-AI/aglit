import type { Request } from 'express';
import type { EmployeeTaskDelegation, EmployeeFileTransferManifest, EmployeeCapacityScope } from '@aglit-ai/types/employee-task-delegation';
export type EmployeeAuthenticatedRequest = Request & {
  employeeCapacity?: EmployeeCapacityScope;
  employeeTaskDelegation?: EmployeeTaskDelegation;
  employeeTaskReport?: EmployeeTaskDelegation;
  employeeFileTransfer?: { manifest: EmployeeFileTransferManifest; claimPath: string };
};
// A retained HTTP handler and a reloaded tool dispatcher can coexist during HMR.
// They must consult the same object-identity proof installed by consolidated auth.
// Weak membership does not survive the request/process and cannot be forged by
// supplying delegation fields in a request body.
const principalKey = Symbol.for('aglit.authenticatedEmployeeRequests');
const principalState = globalThis as typeof globalThis & {
  [principalKey]?: WeakSet<Request>;
};
export const authenticatedEmployeeRequests =
  principalState[principalKey] ??= new WeakSet<Request>();
export const hasAuthenticatedEmployeeTaskDelegation = (req: Request): boolean => authenticatedEmployeeRequests.has(req);
export const getAuthenticatedEmployeeTaskDelegation = (req: Request): EmployeeTaskDelegation | undefined =>
  authenticatedEmployeeRequests.has(req) ? (req as EmployeeAuthenticatedRequest).employeeTaskDelegation : undefined;
export const getAuthenticatedEmployeeTaskReport = (req: Request): EmployeeTaskDelegation | undefined =>
  authenticatedEmployeeRequests.has(req) ? (req as EmployeeAuthenticatedRequest).employeeTaskReport : undefined;

export const getAuthenticatedEmployeeCapacity = (req: Request): EmployeeCapacityScope | undefined =>
  authenticatedEmployeeRequests.has(req) ? (req as EmployeeAuthenticatedRequest).employeeCapacity : undefined;
