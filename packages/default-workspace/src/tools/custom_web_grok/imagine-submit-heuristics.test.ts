import {
  grokImagineSubmissionLooksStarted,
  type GrokImagineComposerSnapshot,
} from './imagine-submit-heuristics';

describe('custom_web_grok imagine submit heuristics', () => {
  const baseline = (
    overrides: Partial<GrokImagineComposerSnapshot> = {}
  ): GrokImagineComposerSnapshot => ({
    inputText: '',
    inputLength: 0,
    generationActive: false,
    pendingUpload: false,
    ...overrides,
  });

  it('treats active generation as submitted', () => {
    expect(
      grokImagineSubmissionLooksStarted(
        'moody black and white landscape',
        baseline(),
        baseline({
          generationActive: true,
          inputText: 'moody black and white landscape',
          inputLength: 33,
        })
      )
    ).toBe(true);
  });

  it('treats a cleared composer as submitted', () => {
    expect(
      grokImagineSubmissionLooksStarted(
        'moody black and white landscape',
        baseline({ inputText: 'moody black and white landscape', inputLength: 33 }),
        baseline({ inputText: '', inputLength: 0 })
      )
    ).toBe(true);
  });

  it('does not treat an unchanged composer as submitted', () => {
    expect(
      grokImagineSubmissionLooksStarted(
        'moody black and white landscape',
        baseline(),
        baseline({ inputText: 'moody black and white landscape', inputLength: 33 })
      )
    ).toBe(false);
  });
});
