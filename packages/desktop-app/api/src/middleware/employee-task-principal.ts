import type { Request } from 'express';
import type {
  EmployeeTaskDelegation,
  EmployeeFileTransferManifest,
  EmployeeCapacityScope,
  EmployeeTaskDiscoveryRequest,
} from '@aglit-ai/types/employee-task-delegation';
export type EmployeeAuthenticatedRequest = Request & {
  employeeTaskDiscovery?: EmployeeTaskDiscoveryRequest;
  employeeCapacity?: EmployeeCapacityScope;
  employeeTaskDelegation?: EmployeeTaskDelegation;
  employeeFileTransfer?: {
    manifest: EmployeeFileTransferManifest;
    claimPath: string;
    routeAssetPath: string;
    bodyStream: AsyncIterable<Uint8Array>;
  };
};
// A retained HTTP handler and a reloaded tool dispatcher can coexist during HMR.
// They must consult the same object-identity proof installed by consolidated auth.
// Weak membership does not survive the request/process and cannot be forged by
// supplying delegation fields in a request body.
const principalKey = Symbol.for('aglit.authenticatedEmployeeRequests');
const principalState = globalThis as typeof globalThis & {
  [principalKey]?: WeakSet<Request>;
};
export const authenticatedEmployeeRequests: WeakSet<Request> = (principalState[principalKey] ??=
  new WeakSet<Request>());
export const hasAuthenticatedEmployeeTaskDelegation = (req: Request): boolean =>
  authenticatedEmployeeRequests.has(req);
export const getAuthenticatedEmployeeTaskDelegation = (
  req: Request
): EmployeeTaskDelegation | undefined =>
  authenticatedEmployeeRequests.has(req)
    ? (req as EmployeeAuthenticatedRequest).employeeTaskDelegation
    : undefined;
export const getAuthenticatedEmployeeCapacity = (
  req: Request
): EmployeeCapacityScope | undefined =>
  authenticatedEmployeeRequests.has(req)
    ? (req as EmployeeAuthenticatedRequest).employeeCapacity
    : undefined;

export const getAuthenticatedEmployeeTaskDiscovery = (
  req: Request
): EmployeeTaskDiscoveryRequest | undefined =>
  authenticatedEmployeeRequests.has(req)
    ? (req as EmployeeAuthenticatedRequest).employeeTaskDiscovery
    : undefined;
