import type {
  EmployeeFileTransferManifest,
  EmployeeTaskDelegation,
} from '@aglit-ai/types/employee-task-delegation';
import { isAuthorizedManagerReturnDestination } from './employee-file-transfer-authorization';

const delegation = {
  version: 1,
  requestId: 'request',
  managerEmployeeId: 'manager-employee',
  employeeId: 'report-employee',
  sourceDeviceId: 'manager-device',
  targetDeviceId: 'report-device',
  workspaceId: 'workspace',
  agentId: 'report-agent',
  originSessionId: 'persisted-origin-session',
  employeeTaskId: 'employee-task',
} as EmployeeTaskDelegation;

const manifest = {
  direction: 'to_manager',
  targetTaskId: 'parent-task',
  targetAgentId: 'manager-agent',
  targetSessionId: 'current-manager-session',
  sourceSessionId: 'employee-session',
  sourceRunId: 'employee-run',
  delegation,
} as EmployeeFileTransferManifest;

const valid = {
  manifest,
  parentTaskId: 'parent-task',
  sessionTaskId: 'parent-task',
  referenceParentTaskId: 'parent-task',
  referenceDelegation: delegation,
  managerEmployeeId: 'manager-employee',
  managerAgentId: 'manager-agent',
  managerDeviceId: 'manager-device',
  receivingDeviceId: 'manager-device',
  managerContinuation: {
    version: 1,
    managerSessionId: 'current-manager-session',
    employeeRunId: 'employee-run',
    employeeSessionId: 'employee-session',
  },
};

describe('isAuthorizedManagerReturnDestination', () => {
  it('allows a current manager-owned session on the persisted parent task', () => {
    expect(isAuthorizedManagerReturnDestination(valid)).toBe(true);
  });

  it('allows an unticketed current manager session only through the persisted signed continuation', () => {
    expect(isAuthorizedManagerReturnDestination({ ...valid, sessionTaskId: undefined })).toBe(true);
  });

  it.each([
    ['unrelated session task', { sessionTaskId: 'other-task' }],
    [
      'mismatched manager session continuation',
      {
        sessionTaskId: undefined,
        managerContinuation: { ...valid.managerContinuation, managerSessionId: 'other-session' },
      },
    ],
    [
      'mismatched employee run continuation',
      {
        sessionTaskId: undefined,
        managerContinuation: { ...valid.managerContinuation, employeeRunId: 'other-run' },
      },
    ],
    [
      'mismatched employee session continuation',
      {
        sessionTaskId: undefined,
        managerContinuation: { ...valid.managerContinuation, employeeSessionId: 'other-session' },
      },
    ],
    ['spoofed manager employee', { managerEmployeeId: 'other-manager' }],
    ['spoofed manager agent', { managerAgentId: 'other-agent' }],
    ['wrong receiving device', { receivingDeviceId: 'other-device' }],
    ['wrong assigned device', { managerDeviceId: 'other-device' }],
    ['unrelated parent task', { parentTaskId: 'other-task' }],
    [
      'stale delegation',
      { referenceDelegation: { ...delegation, originSessionId: 'other-origin' } },
    ],
  ])('denies %s', (_name, change) => {
    expect(isAuthorizedManagerReturnDestination({ ...valid, ...change })).toBe(false);
  });
});
