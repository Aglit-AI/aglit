/// <reference types="jest" />

import { buildProviderInvocationPrompt } from './provider-invocation-prompt';

describe('buildProviderInvocationPrompt', () => {
  const systemPrompt = 'Use Aglit MCP tools for Aglit-audited execution.';
  const userQuery =
    "For task complete, don't show the green card. The reply to user is what should render the final card";

  it('does not let a short user request get swallowed by a long System: prefix on Grok', () => {
    const buriedPrompt = buildProviderInvocationPrompt({
      provider: 'codex',
      systemPrompt: `${'Use Aglit MCP tools. '.repeat(200)}Keep todos pending until done.`,
      userQuery,
    });
    expect(buriedPrompt.startsWith('System:')).toBe(true);
    expect(buriedPrompt.endsWith(userQuery)).toBe(true);

    const grokPrompt = buildProviderInvocationPrompt({
      provider: 'grok',
      systemPrompt: `${'Use Aglit MCP tools. '.repeat(200)}Keep todos pending until done.`,
      userQuery,
    });
    expect(grokPrompt).toBe(userQuery);
    expect(grokPrompt).not.toContain('Use Aglit MCP tools.');
  });

  it('keeps Grok and Hermes user turns free of runtime system instructions', () => {
    for (const provider of ['grok', 'hermes'] as const) {
      const prompt = buildProviderInvocationPrompt({
        provider,
        systemPrompt,
        userQuery,
      });
      expect(prompt).toBe(userQuery);
      expect(prompt).not.toContain('User request:');
      expect(prompt).not.toContain('Runtime instructions (not the user request):');
      expect(prompt).not.toContain(systemPrompt);
    }
  });

  it('rebuilds a Codex-style system-first prompt when failing over to Grok', () => {
    const codexPrompt = buildProviderInvocationPrompt({
      provider: 'codex',
      systemPrompt,
      userQuery,
    });
    const grokPrompt = buildProviderInvocationPrompt({
      provider: 'grok',
      systemPrompt,
      userQuery,
    });

    expect(codexPrompt.startsWith(`System: ${systemPrompt}`)).toBe(true);
    expect(codexPrompt.endsWith(userQuery)).toBe(true);
    expect(grokPrompt).toBe(userQuery);
    expect(grokPrompt).not.toContain(systemPrompt);
  });

  it('keeps conversation prefill and attachments on Grok/Hermes without wrapping the user query', () => {
    const prompt = buildProviderInvocationPrompt({
      provider: 'hermes',
      systemPrompt,
      conversationPrefill: 'You are resuming an ongoing Aglit Hermes session.',
      attachmentPromptSection: 'ATTACHMENT CONTEXT:\n- proof.png',
      userQuery,
    });

    expect(prompt.startsWith('You are resuming an ongoing Aglit Hermes session.')).toBe(true);
    expect(prompt).toContain(userQuery);
    expect(prompt).not.toContain('User request:');
    expect(prompt).not.toContain(systemPrompt);
  });
});
