import {
  resolveAssistantRuntimeState,
  shouldTreatAssistantResponseAsFinal,
} from './status-heuristics';

describe('custom_web_chatgpt runtime signal resolution', () => {
  it('keeps waiting when runtime signals are missing for a partial text response', () => {
    const state = resolveAssistantRuntimeState({
      assistantText: 'Here is the first part of the answer',
      assistantPending: undefined,
      generationActive: undefined,
    });

    expect(state).toEqual({
      assistantPending: true,
      generationActive: true,
      hasExplicitRuntimeSignal: false,
    });
    expect(
      shouldTreatAssistantResponseAsFinal({
        assistantText: 'Here is the first part of the answer',
        assistantPending: state.assistantPending,
        generationActive: state.generationActive,
      })
    ).toBe(false);
  });

  it('allows a final response only after explicit idle runtime signals', () => {
    const state = resolveAssistantRuntimeState({
      assistantText: 'Here is the final answer.',
      assistantPending: false,
      generationActive: false,
    });

    expect(state).toEqual({
      assistantPending: false,
      generationActive: false,
      hasExplicitRuntimeSignal: true,
    });
    expect(
      shouldTreatAssistantResponseAsFinal({
        assistantText: 'Here is the final answer.',
        assistantPending: state.assistantPending,
        generationActive: state.generationActive,
      })
    ).toBe(true);
  });
});
