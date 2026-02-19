/// <reference types="jest" />
import { voiceWakeWordService } from './voice-wake-word-service';
import { DEFAULT_ROOT_AGENT_CORRECTIONS } from './stt-corrections-service';
import { LUCAS_FUZZY_PATTERNS } from './voice-wake-word-service';

describe('voiceWakeWordService explicit wake word behavior', () => {
  it('does not strip wake word prefix from agent name when no wake words are configured', () => {
    expect(voiceWakeWordService.stripWakeWordPrefix('Lucas, turn on the lights', [])).toBe(
      'Lucas, turn on the lights'
    );
  });

  it('strips prefixes only from configured wake words', () => {
    expect(
      voiceWakeWordService.stripWakeWordPrefix('Hey lucas, turn on the lights', ['lucas'])
    ).toBe('turn on the lights');
  });

  it('does not infer lucas locale variants from agent name', () => {
    expect(voiceWakeWordService.expandWakeWordsForLocale(['alpha'], 'en')).toEqual(['alpha']);
  });

  it('includes log-backed lucas ASR corrections', () => {
    expect(DEFAULT_ROOT_AGENT_CORRECTIONS.lulu).toBe('lucas');
    expect(DEFAULT_ROOT_AGENT_CORRECTIONS['lu lu']).toBe('lucas');
    expect(DEFAULT_ROOT_AGENT_CORRECTIONS['luke is']).toBe('lucas');
    expect(DEFAULT_ROOT_AGENT_CORRECTIONS.helikus).toBe('lucas');
  });

  it('detects newly added lucas fuzzy variants', () => {
    expect(LUCAS_FUZZY_PATTERNS).toContain('lulu');
    expect(LUCAS_FUZZY_PATTERNS).toContain('lu lu');
    expect(LUCAS_FUZZY_PATTERNS).toContain('luke is');
  });
});
