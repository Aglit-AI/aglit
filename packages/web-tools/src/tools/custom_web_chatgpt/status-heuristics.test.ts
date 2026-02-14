import { assistantTextLooksInProgress, shouldAbortForInProgressState } from './status-heuristics';

describe('custom_web_chatgpt status heuristics', () => {
  it('detects explicit in-progress image text', () => {
    expect(assistantTextLooksInProgress('Analyzing image')).toBe(true);
    expect(assistantTextLooksInProgress('Creating image now')).toBe(true);
    expect(assistantTextLooksInProgress('Creating images right now')).toBe(true);
  });

  it('does not treat completed text as in-progress', () => {
    expect(assistantTextLooksInProgress('Image generated and ready')).toBe(false);
  });

  it('does not abort when only stale in-progress text remains but runtime is idle', () => {
    expect(
      shouldAbortForInProgressState({
        assistantText: 'Creating image • Pastel teddy bear on white background',
        assistantPending: false,
        generationActive: false,
      })
    ).toBe(false);
  });

  it('aborts when in-progress text and pending runtime signals are both present', () => {
    expect(
      shouldAbortForInProgressState({
        assistantText: 'Creating image',
        assistantPending: true,
        generationActive: false,
      })
    ).toBe(true);
  });
});
