import { shouldCompleteQueuedMessageOnProviderExit } from './provider-exit-finalization';

describe('shouldCompleteQueuedMessageOnProviderExit', () => {
  it('completes queued messages after a finalized provider exit', () => {
    expect(
      shouldCompleteQueuedMessageOnProviderExit({
        success: true,
        alreadyFinalized: true,
        clarificationRequested: false,
      })
    ).toBe(true);
  });

  it('completes queued messages after an intentional clarification wait', () => {
    expect(
      shouldCompleteQueuedMessageOnProviderExit({
        success: true,
        alreadyFinalized: false,
        clarificationRequested: true,
      })
    ).toBe(true);
  });

  it('keeps queued messages pending when Codex exits without a final response', () => {
    expect(
      shouldCompleteQueuedMessageOnProviderExit({
        success: true,
        alreadyFinalized: false,
        clarificationRequested: false,
      })
    ).toBe(false);
  });

  it('keeps queued messages pending on provider failure', () => {
    expect(
      shouldCompleteQueuedMessageOnProviderExit({
        success: false,
        alreadyFinalized: true,
        clarificationRequested: false,
      })
    ).toBe(false);
  });
});
