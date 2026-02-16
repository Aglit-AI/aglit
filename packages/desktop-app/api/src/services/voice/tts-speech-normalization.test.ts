/// <reference types="jest" />
/** @jest-environment node */

import {
  expandTechnicalSeparatorsForSpeech,
  normalizeSpeechTextForTts,
} from './speech-text-normalizer';

describe('tts speech normalization', () => {
  it('speaks dot-separated tokens explicitly', () => {
    expect(expandTechnicalSeparatorsForSpeech('Open docs.aglit.ai')).toBe(
      'Open docs dot aglit dot A I'
    );
  });

  it('does not rewrite decimal numbers', () => {
    expect(expandTechnicalSeparatorsForSpeech('Set opacity to 0.75 please')).toBe(
      'Set opacity to 0.75 please'
    );
  });

  it('normalizes common technical separators', () => {
    expect(expandTechnicalSeparatorsForSpeech('Use api.v1/allen@aglit.ai for login')).toBe(
      'Use api dot v1 slash users underscore admin at company dot com for login'
    );
  });

  it('spells out AI as letters', () => {
    expect(expandTechnicalSeparatorsForSpeech('Open the AI settings')).toBe(
      'Open the A I settings'
    );
  });

  it('normalizes Meshy.ai in approval-style text', () => {
    expect(normalizeSpeechTextForTts('I need to use Meshy.ai to generate this model.')).toBe(
      'I need to use Meshy dot A I to generate this model.'
    );
  });
});
