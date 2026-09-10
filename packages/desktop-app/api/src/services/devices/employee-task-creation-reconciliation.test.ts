import type { CallToolResult } from '@aglit-ai/types';
import type { EmployeeTaskReference } from './employee-task-dispatch';
import { needsCreationIdentityReconciliation, reconcileCreationIdentity } from './employee-task-creation-reconciliation';

const receipt = (): EmployeeTaskReference => ({
  delegation: {
    version: 1, managerEmployeeId: 'manager', employeeId: 'employee',
    sourceDeviceId: 'source', targetDeviceId: 'target', workspaceId: 'workspace',
    agentId: 'worker', originSessionId: 'origin', employeeTaskId: 'canonical',
    requestId: 'original-request', canonicalTicketId: 'AGLE-39', canonicalTicketNumber: 39,
  },
  parentTaskId: 'parent', employeeDisplayName: 'Miki', updatedAt: 'before',
  creationIntent: { arguments: { name: 'Checklist' }, confirmedAt: 'original-time' },
  latestResult: { success: true, action: 'create', taskId: 'wrong-local', task: { id: 'wrong-local' } },
});
const proof = (): CallToolResult => ({
  content: [], _meta: { result: { success: true, action: 'get', task: {
    id: 'canonical', workspaceId: 'workspace', parentTaskId: 'parent',
    ticketId: 'AGLE-39', ticketNumber: 39,
    delegatedExecution: {
      role: 'employee', managerEmployeeId: 'manager', managerDeviceId: 'source',
      managerAgentId: 'manager-agent', employeeId: 'employee', employeeDeviceId: 'target',
      employeeAgentId: 'worker', taskId: 'canonical', originSessionId: 'origin',
    },
  } } },
});
const recover = (result = proof(), original = receipt()) =>
  reconcileCreationIdentity(original, result, 'manager-agent', 'read-request', 'verified-time');

describe('legacy creation identity reconciliation', () => {
  it('retains the original response and confirmation without mutating its receipt', () => {
    const original = receipt();
    const before = JSON.stringify(original);
    const repaired = recover(proof(), original);
    expect(JSON.stringify(original)).toBe(before);
    expect(repaired.creationIdentityRecovery).toEqual({
      originalResult: original.latestResult, originalConfirmedAt: 'original-time',
      reconciledAt: 'verified-time', readRequestId: 'read-request',
    });
    expect(repaired.creationIntent).toEqual({ ...original.creationIntent, confirmedAt: 'verified-time' });
    expect(repaired.delegation).toEqual(original.delegation);
    expect(needsCreationIdentityReconciliation(repaired)).toBe(false);
    expect(recover(proof(), repaired)).toBe(repaired);
  });

  it.each(['id', 'workspaceId', 'parentTaskId', 'ticketId', 'ticketNumber'])('rejects mismatched task %s', key => {
    const result = proof();
    (result._meta!.result as any).task[key] = 'wrong';
    expect(() => recover(result)).toThrow('did not verify');
  });

  it.each(['role', 'managerEmployeeId', 'managerDeviceId', 'managerAgentId', 'employeeId',
    'employeeDeviceId', 'employeeAgentId', 'taskId', 'originSessionId'])('rejects mismatched ownership %s', key => {
    const result = proof();
    (result._meta!.result as any).task.delegatedExecution[key] = 'wrong';
    expect(() => recover(result)).toThrow('did not verify');
  });

  it('rejects error, missing binding, and conflicting envelope identities', () => {
    const failed = proof(); failed.isError = true;
    expect(() => recover(failed)).toThrow('did not verify');
    const missing = proof(); delete (missing._meta!.result as any).task.delegatedExecution;
    expect(() => recover(missing)).toThrow('did not verify');
    const conflict = proof(); (conflict._meta!.result as any).taskId = 'wrong-local';
    expect(() => recover(conflict)).toThrow('did not verify');
  });

  it('does not classify ordinary run responses or already correct creations as legacy corruption', () => {
    const correct = receipt(); correct.latestResult = { action: 'create', taskId: 'canonical' };
    expect(needsCreationIdentityReconciliation(correct)).toBe(false);
    const running = receipt(); running.latestResult = { action: 'run', status: 'running' };
    expect(needsCreationIdentityReconciliation(running)).toBe(false);
  });
});
