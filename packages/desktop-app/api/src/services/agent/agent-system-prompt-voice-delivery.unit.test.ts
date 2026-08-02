import { afterEach, describe, expect, it } from '@jest/globals';
import { buildSystemPromptWithAssets } from './agent-system-prompt-service';
import { AUTOMATIC_SPOKEN_REPLIES_ENV } from './automatic-spoken-replies';
import { ROOT_AGENT_ID } from './system/root-agent';

const previous = process.env[AUTOMATIC_SPOKEN_REPLIES_ENV];

afterEach(() => {
  if (previous === undefined) {
    delete process.env[AUTOMATIC_SPOKEN_REPLIES_ENV];
  } else {
    process.env[AUTOMATIC_SPOKEN_REPLIES_ENV] = previous;
  }
});

describe('agent system prompt voice delivery', () => {
  it('keeps voice-mode replies message-only by default', () => {
    delete process.env[AUTOMATIC_SPOKEN_REPLIES_ENV];
    const prompt = buildSystemPromptWithAssets(
      {
        id: ROOT_AGENT_ID,
        name: 'Root Agent',
        systemPrompt: '',
        toolIds: [],
      } as any,
      { voiceMode: true }
    );

    expect(prompt).toContain('Do not call p1_avatar or start TTS/audio playback automatically');
    expect(prompt).toContain('normal reply notifications remain intact');
    expect(prompt).not.toContain('Speak via p1_avatar within 1s');
  });
});
