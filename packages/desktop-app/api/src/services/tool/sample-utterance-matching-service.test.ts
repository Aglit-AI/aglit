/// <reference types="jest" />
/**
 * sample-utterance-utils.test.ts
 *
 * Unit tests for sample utterance normalization and matching helpers.
 */

import {
  getSampleUtteranceTokenDelta,
  normalizeSampleUtterance,
  normalizeSampleUtterances,
  scoreSampleUtteranceSimilarity,
  stripSampleUtteranceFillers,
} from './sample-utterance-matching-service';

describe('sample utterance utils', () => {
  it('normalizes punctuation and spacing', () => {
    expect(normalizeSampleUtterance('Start  local-dev!!')).toBe('start local dev');
  });

  it('strips common filler words', () => {
    expect(stripSampleUtteranceFillers('yo what time is it')).toBe('what time is it');
  });

  it('scores closer phrases higher', () => {
    const base = 'what time is it';
    const close = 'yo what time is it';
    const far = 'what time is it in jamaica';
    const strippedClose = stripSampleUtteranceFillers(close);
    expect(scoreSampleUtteranceSimilarity(base, strippedClose)).toBe(1);
    expect(scoreSampleUtteranceSimilarity(base, far)).toBeLessThan(1);
  });

  it('computes token delta to avoid overly long fuzzy matches', () => {
    const delta = getSampleUtteranceTokenDelta('what time is it in jamaica', 'what time is it');
    expect(delta).toBe(2);
  });

  it('keeps only utterance/fixedInputs fields in normalized configs', () => {
    const configs = normalizeSampleUtterances([
      {
        utterance: 'what time is it',
        fixedInputs: { action: 'speak' },
        toolName: 'p1_avatar',
      },
    ]);
    expect(configs).toHaveLength(1);
    expect(configs[0]).toEqual({
      utterance: 'what time is it',
      fixedInputs: { action: 'speak' },
    });
  });
});
