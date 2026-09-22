import type {
  EmployeeTaskDelegation,
  EmployeeFileTransferManifest,
} from '@aglit-ai/types/employee-task-delegation';

export const sameEmployeeTransferRelationship = (
  a: EmployeeTaskDelegation,
  b: EmployeeTaskDelegation
): boolean =>
  Boolean(a && b) &&
  (
    [
      'version',
      'managerEmployeeId',
      'employeeId',
      'sourceDeviceId',
      'targetDeviceId',
      'workspaceId',
      'agentId',
      'originSessionId',
      'employeeTaskId',
    ] as const
  ).every(key => a[key] === b[key]);

export const isAuthorizedManagerReturnDestination = (args: {
  manifest: EmployeeFileTransferManifest;
  parentTaskId: string;
  sessionTaskId?: string;
  referenceParentTaskId?: string;
  referenceDelegation: EmployeeTaskDelegation;
  managerEmployeeId: string;
  managerAgentId: string;
  managerDeviceId: string;
  receivingDeviceId: string;
  managerContinuation?: {
    version: 1;
    managerSessionId: string;
    employeeRunId: string;
    employeeSessionId: string;
  };
}): boolean =>
  args.manifest.direction === 'to_manager' &&
  args.manifest.targetTaskId === args.parentTaskId &&
  (args.sessionTaskId === args.parentTaskId ||
    (args.sessionTaskId === undefined &&
      args.managerContinuation?.version === 1 &&
      args.managerContinuation.managerSessionId === args.manifest.targetSessionId &&
      args.managerContinuation.employeeSessionId === args.manifest.sourceSessionId &&
      args.managerContinuation.employeeRunId === args.manifest.sourceRunId)) &&
  args.referenceParentTaskId === args.parentTaskId &&
  sameEmployeeTransferRelationship(args.referenceDelegation, args.manifest.delegation) &&
  args.managerEmployeeId === args.manifest.delegation.managerEmployeeId &&
  args.managerAgentId === args.manifest.targetAgentId &&
  args.managerDeviceId === args.manifest.delegation.sourceDeviceId &&
  args.receivingDeviceId === args.manifest.delegation.sourceDeviceId;
