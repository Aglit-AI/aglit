import { describe, expect, it } from '@jest/globals';
import { buildSystemPromptWithAssets } from './agent-system-prompt-service';
import { ROOT_AGENT_ID } from './system/root-agent';

describe('human follow-up acknowledgment guidance', () => {
  it.each([false, true])('reaches the configured prompt (voice=%s)', voiceMode => {
    const prompt = buildSystemPromptWithAssets(
      { id: ROOT_AGENT_ID, name: 'Root Agent', systemPrompt: '', toolIds: [] } as any,
      { voiceMode }
    );
    expect(prompt).toContain(
      'first call p1_system action="speak" with one short sentence acknowledging that specific request'
    );
    expect(prompt).toContain(
      'Do not acknowledge the same delivered request again on retries or history replay'
    );
    expect(prompt).toContain('team coordination is not a human request or new user authorization');
    expect(prompt).toContain(
      'Do not repeat the same acknowledgement in commentary, final prose, or respond_to_user'
    );
  });
});
