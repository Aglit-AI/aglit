import {
  assistantTextLooksInProgress,
  hasAssistantResponseSettled,
  shouldAbortForInProgressState,
  shouldTreatAssistantResponseAsFinal,
} from './status-heuristics';

describe('custom_web_chatgpt status heuristics', () => {
  it('aborts when in-progress text and pending runtime signals are both present', () => {
    expect(
      shouldAbortForInProgressState({
        assistantText: 'Creating image',
        assistantPending: true,
        generationActive: false,
      })
    ).toBe(true);
  });

  it('treats generic working-on-it assistant text as in-progress', () => {
    expect(assistantTextLooksInProgress('Working on it now')).toBe(true);
  });

  it('does not treat a stable response as final while runtime signals are still pending', () => {
    expect(
      shouldTreatAssistantResponseAsFinal({
        assistantText: 'Here is the first draft of the answer.',
        assistantPending: true,
        generationActive: false,
      })
    ).toBe(false);
    expect(
      shouldTreatAssistantResponseAsFinal({
        assistantText: 'Here is the first draft of the answer.',
        assistantPending: false,
        generationActive: true,
      })
    ).toBe(false);
  });

  it('treats a non-empty response as final only after runtime signals go idle', () => {
    expect(
      shouldTreatAssistantResponseAsFinal({
        assistantText: 'Here is the final answer.',
        assistantPending: false,
        generationActive: false,
      })
    ).toBe(true);
  });

  it('requires a longer stable window before a final-looking response is considered settled', () => {
    expect(hasAssistantResponseSettled(4_999)).toBe(false);
    expect(hasAssistantResponseSettled(5_000)).toBe(true);
  });
});
