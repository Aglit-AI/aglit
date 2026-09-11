import 'reflect-metadata';
/// <reference types="jest" />
import { hasLinkedTaskRunContinuity } from './deployment-continuity';

const active = {
  taskId: 'task-1',
  taskStatus: 'active',
  runId: 'run-1',
  runStatus: 'running',
  chatSessionId: 'session-1',
};

describe('candidate linked task/run continuity', () => {
  it('accepts the same active task, run, and conversation binding', () => {
    expect(hasLinkedTaskRunContinuity(active, { ...active }, 'session-1')).toBe(true);
  });

  it.each([
    [null, active],
    [active, null],
    [active, { ...active, taskId: 'task-2' }],
    [active, { ...active, runId: 'run-2' }],
    [active, { ...active, chatSessionId: 'session-2' }],
    [active, { ...active, runStatus: 'interrupted' }],
    [active, { ...active, taskStatus: 'cancelled' }],
  ])('rejects lost or changed task/run ownership', (before, after) => {
    expect(hasLinkedTaskRunContinuity(before, after, 'session-1')).toBe(false);
  });
});
