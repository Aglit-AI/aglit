import { isCanonicalTaskFinalMessageMetadata } from './task-final-message-metadata';

describe('task final-message metadata', () => {
  it.each(['reply', 'invalid'])(
    'rejects %s even with canonical reply transport metadata',
    responseIntent => {
      expect(
        isCanonicalTaskFinalMessageMetadata({
          responseIntent,
          completionMode: 'respond_to_user',
          finalMessageSource: 'respond_to_user',
          finalMessage: 'Here is the requested status.',
        })
      ).toBe(false);
    }
  );
  it('rejects an ordinary blocked assistant message as completion evidence', () => {
    expect(
      isCanonicalTaskFinalMessageMetadata({
        awaitFinalMessage: true,
        completionMode: 'finalized',
        finalMessageSource: 'assistant_message',
        finalMessage: 'Blocked: repository access was cancelled.',
      })
    ).toBe(false);
  });

  it('accepts a canonical respond_to_user handoff', () => {
    expect(
      isCanonicalTaskFinalMessageMetadata({
        completionMode: 'respond_to_user',
        finalMessageSource: 'respond_to_user',
        finalMessage: 'The requested work is complete.',
      })
    ).toBe(true);
  });
});
