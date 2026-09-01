import { deriveSessionActivityState } from './sessionActivityState';

describe('deriveSessionActivityState durable task status', () => {
  it('keeps a resuming task execution-active when stopped SSE is stale', () => {
    expect(
      deriveSessionActivityState({ status: 'stopped', executionStatus: 'resuming' })
    ).toMatchObject({
      isStopped: false,
      isEnded: false,
      isUnfinished: true,
      isRunActive: true,
      canShowRunControls: true,
    });
  });

  it('keeps an interrupted task unfinished without a false Stop control', () => {
    expect(
      deriveSessionActivityState({ status: 'stopped', executionStatus: 'interrupted' })
    ).toMatchObject({
      isStopped: false,
      isEnded: false,
      isUnfinished: true,
      isRunActive: false,
      canShowRunControls: false,
    });
  });

  it('marks blocked task work as unfinished attention without execution controls', () => {
    expect(
      deriveSessionActivityState({ status: 'stopped', executionStatus: 'blocked' })
    ).toMatchObject({
      isStopped: false,
      isEnded: false,
      isUnfinished: true,
      isNeedsAttention: true,
      isRunActive: false,
      canShowRunControls: false,
    });
  });

  it('treats durable completion as terminal even when SSE still says active', () => {
    expect(
      deriveSessionActivityState({
        status: 'active',
        executionStatus: 'completed',
      })
    ).toMatchObject({
      isStopped: false,
      isEnded: true,
      isUnfinished: false,
      isRunActive: false,
      canShowRunControls: false,
    });
  });
});
