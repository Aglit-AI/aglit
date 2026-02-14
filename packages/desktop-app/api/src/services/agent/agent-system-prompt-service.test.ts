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

    expect(prompt).toContain('NEVER mention tool IDs like p1_browser');
  });

  it('warns custom agents to avoid tool IDs in approval requests', () => {
    const prompt = buildSystemPromptWithAssets({
      id: 'custom-agent',
      name: 'Custom Agent',
      systemPrompt: '',
      toolIds: [],
    } as any);

    expect(prompt).toContain('NEVER mention tool IDs like p1_browser');
  });

  it('requires root-agent video proof guidance for UI/custom tool fixes', () => {
    const prompt = buildSystemPromptWithAssets({
      id: ROOT_AGENT_ID,
      name: 'Root Agent',
      systemPrompt: '',
      toolIds: [],
    } as any);

    expect(prompt).toContain('VIDEO PROOF (UI/custom-web-tool fixes)');
    expect(prompt).toContain('action="start_recording"');
    expect(prompt).toContain('action="stop_recording"');
    expect(prompt).toContain('CUSTOM WEB TOOL REPAIR LOOP');
    expect(prompt).toContain('CREATE-CHAT DELEGATION');
    expect(prompt).toContain('ROOT PRIORITY OVERRIDES (HIGHEST PRIORITY)');
  });

  it('does not inject root-only video proof guidance for non-root agents', () => {
    const prompt = buildSystemPromptWithAssets({
      id: 'custom-agent',
      name: 'Custom Agent',
      systemPrompt: '',
      toolIds: [],
    } as any);

    expect(prompt).not.toContain('VIDEO PROOF (UI/custom-web-tool fixes)');
    expect(prompt).not.toContain('CREATE-CHAT DELEGATION');
    expect(prompt).not.toContain('ROOT PRIORITY OVERRIDES (HIGHEST PRIORITY)');
  });
});
