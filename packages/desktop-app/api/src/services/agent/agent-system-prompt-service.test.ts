import { describe, expect, it } from '@jest/globals';

import { buildSystemPromptWithAssets } from './agent-system-prompt-service';
import { ROOT_AGENT_ID } from './system/root-agent';

describe('agent system prompt tool approval guidance', () => {
  it('warns root agent to avoid tool IDs in approval requests', () => {
    const prompt = buildSystemPromptWithAssets({
      id: ROOT_AGENT_ID,
      name: 'Root Agent',
      systemPrompt: '',
      toolIds: [],
    } as any);

    expect(prompt).toContain('Avoid tool IDs like p1_browser');
  });

  it('warns custom agents to avoid tool IDs in approval requests', () => {
    const prompt = buildSystemPromptWithAssets({
      id: 'custom-agent',
      name: 'Custom Agent',
      systemPrompt: '',
      toolIds: [],
    } as any);

    expect(prompt).toContain('Avoid tool IDs like p1_browser');
  });
});
