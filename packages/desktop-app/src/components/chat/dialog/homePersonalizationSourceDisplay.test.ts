/// <reference types="jest" />

import {
  buildGenerationPromptLabel,
  collectBackgroundSourceDescriptors,
  collectMusicSourceDescriptors,
} from './homePersonalizationSourceDisplay';

describe('homePersonalizationSourceDisplay', () => {
  it('normalizes and dedupes background sources while preserving order', () => {
    const sources = collectBackgroundSourceDescriptors({
      sourceTypes: ['ChatGPT', 'Grok', 'chatgpt'],
      imageGenProvider: 'ChatGPT',
      provider: 'custom_web_chatgpt',
    });

    expect(sources).toEqual([
      expect.objectContaining({ id: 'chatgpt', label: 'ChatGPT' }),
      expect.objectContaining({ id: 'grok', label: 'Grok' }),
    ]);
  });

  it('adds spotify as a music source when the item is a spotify track', () => {
    const sources = collectMusicSourceDescriptors({
      provider: 'suno',
      source: 'spotify',
    });

    expect(sources).toEqual([
      expect.objectContaining({ id: 'suno', label: 'Suno' }),
      expect.objectContaining({ id: 'spotify', label: 'Spotify' }),
    ]);
  });

  it('builds a provider-aware prompt label', () => {
    const [primarySource] = collectBackgroundSourceDescriptors({
      sourceTypes: ['Gemini'],
    });

    expect(buildGenerationPromptLabel(primarySource)).toBe('Gemini Prompt');
    expect(buildGenerationPromptLabel(null)).toBe('Generation Prompt');
  });
});
