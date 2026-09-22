import type {
  EmployeeTaskContinuationScope,
  EmployeeTaskDelegation,
} from '@aglit-ai/types/employee-task-delegation';
import { isEmployeeContinuationRecoveryMatch } from './employee-task-binding';

const persisted = {
  version: 1,
  managerEmployeeId: 'manager',
  employeeId: 'employee',
  sourceDeviceId: 'manager-device',
  targetDeviceId: 'employee-device',
  workspaceId: 'workspace',
  agentId: 'employee-agent',
  originSessionId: 'origin',
  employeeTaskId: 'employee-task',
  requestId: 'creation',
} as EmployeeTaskDelegation;
const continuation = {
  version: 1,
  managerEmployeeId: 'manager',
  employeeId: 'employee',
  sourceDeviceId: 'manager-device',
  targetDeviceId: 'employee-device',
  workspaceId: 'workspace',
  agentId: 'employee-agent',
  managerSessionId: 'unticketed-manager-session',
  employeeTaskId: 'employee-task',
  employeeRunId: 'employee-run',
  employeeSessionId: 'employee-session',
  requestId: 'recovery',
} as EmployeeTaskContinuationScope;
const runs = [{ id: 'employee-run', sessionId: 'employee-session' }];

describe('employee continuation recovery binding', () => {
  it('accepts the exact signed cross-runtime task/run relationship', () => {
    expect(isEmployeeContinuationRecoveryMatch(persisted, continuation, runs)).toBe(true);
  });

  it.each([
    ['manager', { managerEmployeeId: 'other-manager' }],
    ['manager device', { sourceDeviceId: 'other-device' }],
    ['employee device', { targetDeviceId: 'other-device' }],
    ['workspace', { workspaceId: 'other-workspace' }],
    ['task', { employeeTaskId: 'other-task' }],
    ['run', { employeeRunId: 'other-run' }],
    ['employee session', { employeeSessionId: 'other-session' }],
  ])('denies mismatched %s', (_name, change) => {
    expect(
      isEmployeeContinuationRecoveryMatch(persisted, { ...continuation, ...change }, runs)
    ).toBe(false);
  });
});
