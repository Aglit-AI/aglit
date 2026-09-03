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
    const wrapped = `<user_query>\n${grokPrompt}\n</user_query>`;
    expect(wrapped.indexOf(userQuery)).toBeLessThan(wrapped.indexOf('Use Aglit MCP tools.'));
    expect(wrapped.startsWith(`<user_query>\nUser request:\n${userQuery}`)).toBe(true);
  });

  it('puts the Grok user request before runtime instructions so it is not buried in <user_query>', () => {
    const prompt = buildProviderInvocationPrompt({
      provider: 'grok',
      systemPrompt,
      userQuery,
    });

    expect(prompt.startsWith(`User request:\n${userQuery}`)).toBe(true);
    expect(prompt).toContain('Runtime instructions (not the user request):');
    expect(prompt).toContain(systemPrompt);
    expect(prompt.indexOf(userQuery)).toBeLessThan(prompt.indexOf(systemPrompt));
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
    expect(grokPrompt.startsWith(`User request:\n${userQuery}`)).toBe(true);
  });

  it('keeps conversation prefill and attachments after the Grok user request', () => {
    const prompt = buildProviderInvocationPrompt({
      provider: 'grok',
      systemPrompt,
      conversationPrefill: 'You are resuming an ongoing Aglit Grok session.',
      attachmentPromptSection: 'ATTACHMENT CONTEXT:\n- proof.png',
      userQuery,
    });

    expect(prompt.indexOf(userQuery)).toBeLessThan(
      prompt.indexOf('You are resuming an ongoing Aglit Grok session.')
    );
    expect(prompt.indexOf(userQuery)).toBeLessThan(prompt.indexOf('ATTACHMENT CONTEXT:'));
    expect(prompt.indexOf('ATTACHMENT CONTEXT:')).toBeLessThan(prompt.indexOf(systemPrompt));
  });
});
