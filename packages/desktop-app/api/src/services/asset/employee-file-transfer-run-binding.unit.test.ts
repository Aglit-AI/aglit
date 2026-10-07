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

  it('selects the uniquely newest run bound to the same durable session', () => {
    const older = {
      ...run,
      id: 'older-run',
      startedAt: '2026-10-01T20:00:00.000Z',
      actionSnapshot: {
        workflowContext: { taskId, runId: 'older-run', sessionId },
      },
    };
    const current = { ...run, startedAt: '2026-10-01T21:00:00.000Z' };
    expect(resolveExactEmployeeTransferRun([older, current], taskId, sessionId)).toBe(current);
    expect(resolveExactEmployeeTransferRun([current, older], taskId, sessionId)).toBe(current);
  });

  it('denies runs that cannot identify a unique latest persisted run', () => {
    expect(resolveExactEmployeeTransferRun([run, { ...run }], taskId, sessionId)).toBeNull();
    expect(
      resolveExactEmployeeTransferRun(
        [
          { ...run, startedAt: '2026-10-01T21:00:00.000Z' },
          { ...run, startedAt: '2026-10-01T21:00:00.000Z' },
        ],
        taskId,
        sessionId
      )
    ).toBeNull();
  });
});
