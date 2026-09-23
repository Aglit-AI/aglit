import { resolveExactEmployeeTransferRun } from './employee-file-transfer-run-binding';

const taskId = 'et-a53111308debfb8cd89db998a05191b2b2f13ef3';
const sessionId = 'bab7d09b-e281-49a3-9f91-7c562a5756a1';
const run = {
  id: sessionId,
  taskId,
  chatSessionId: sessionId,
  actionSnapshot: {
    workflowContext: { taskId, runId: sessionId, sessionId },
  },
};

describe('exact employee transfer run binding', () => {
  it('selects the canonical single-run shape without a root sessionId', () => {
    expect(resolveExactEmployeeTransferRun([run], taskId, sessionId)).toBe(run);
  });

  it('retains explicit legacy sessionId binding without inferring from the run id', () => {
    const legacy = { id: 'other-run', taskId, sessionId };
    expect(resolveExactEmployeeTransferRun([legacy], taskId, sessionId)).toBe(legacy);
    expect(
      resolveExactEmployeeTransferRun([{ id: sessionId, taskId }], taskId, sessionId)
    ).toBeNull();
  });

  it.each([
    ['task', { taskId: 'other-task' }],
    ['chat session', { chatSessionId: 'other-session' }],
    [
      'workflow task',
      {
        actionSnapshot: { workflowContext: { taskId: 'other-task', runId: sessionId, sessionId } },
      },
    ],
    [
      'workflow run',
      { actionSnapshot: { workflowContext: { taskId, runId: 'other-run', sessionId } } },
    ],
    [
      'workflow session',
      {
        actionSnapshot: {
          workflowContext: { taskId, runId: sessionId, sessionId: 'other-session' },
        },
      },
    ],
    ['root session', { sessionId: 'other-session' }],
  ])('denies a mismatched %s', (_name, changes) => {
    expect(resolveExactEmployeeTransferRun([{ ...run, ...changes }], taskId, sessionId)).toBeNull();
  });

  it('denies ambiguous runs with the same persisted session binding', () => {
    expect(resolveExactEmployeeTransferRun([run, { ...run }], taskId, sessionId)).toBeNull();
  });
});
