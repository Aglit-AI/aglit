import { describe, expect, it } from '@jest/globals';

import { resolveAgentProviderSettings } from './agent-provider-settings';

describe('resolveAgentProviderSettings', () => {
  it('prefers providerSettings over legacy providerModelSettings when both exist', () => {
    const resolved = resolveAgentProviderSettings({
      providerSettings: {
        chatProvider: 'codex',
        chatModel: 'gpt-5.4',
        visionProvider: 'codex',
        visionModel: 'gpt-5.4',
      },
      providerModelSettings: {
        chatProvider: 'gemini',
        chatModel: 'default',
        visionProvider: 'gemini',
        visionModel: 'default',
      },
    } as any);

    expect(resolved).toEqual({
      chatProvider: 'codex',
      chatModel: 'gpt-5.4',
      visionProvider: 'codex',
      visionModel: 'gpt-5.4',
    });
  });

  it('falls back to providerModelSettings when providerSettings is unset', () => {
    const resolved = resolveAgentProviderSettings({
      providerModelSettings: {
        chatProvider: 'gemini',
        chatModel: 'default',
        visionProvider: 'gemini',
        visionModel: 'default',
      },
    } as any);

    expect(resolved).toEqual({
      chatProvider: 'gemini',
      chatModel: 'default',
      visionProvider: 'gemini',
      visionModel: 'default',
    });
  });
});
