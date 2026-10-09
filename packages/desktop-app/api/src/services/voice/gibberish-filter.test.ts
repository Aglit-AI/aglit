import { filterGibberish } from './gibberish-filter';

describe('voice turn admission', () => {
  it.each(['', '   ', '[sniff', '[chuckle]', '[laughing] [coughing]', 'Um', 'uh, um...', 'hmm'])(
    'filters empty or non-speech-only input %p',
    text => {
      expect(filterGibberish(text)).toMatchObject({ isGibberish: true, confidence: 'high' });
    }
  );

  it.each([
    'no',
    'yes',
    'stop',
    'wait',
    'A',
    'Hello',
    'Um, can you help?',
    '[chuckle] hello',
    'do do do-do do',
    'Can you make music from my humming?',
    'sniff',
    'hmm, yes',
  ])('preserves substantive speech %p', text => {
    expect(filterGibberish(text).isGibberish).toBe(false);
  });
});
