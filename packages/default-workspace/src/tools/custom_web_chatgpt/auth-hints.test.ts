/// <reference types="jest" />

import { finalizeWebToolOutput, resetWebToolRuntimeState } from './shared/runtime';

describe('custom_web_chatgpt auth hints', () => {
  const originalToolId = process.env.AGLIT_INTERNAL_CUSTOM_TOOL_ID;

  afterEach(() => {
    resetWebToolRuntimeState();
    if (originalToolId === undefined) {
      delete process.env.AGLIT_INTERNAL_CUSTOM_TOOL_ID;
    } else {
      process.env.AGLIT_INTERNAL_CUSTOM_TOOL_ID = originalToolId;
    }
  });

  it('adds a Google login hint for auth-required ChatGPT failures', () => {
    process.env.AGLIT_INTERNAL_CUSTOM_TOOL_ID = 'custom_web_chatgpt';
    const result = finalizeWebToolOutput({
      success: false,
      error: 'not_logged_in',
      tabId: '123',
    }) as any;

    expect(result.needsUserAction).toBe(true);
    expect(result.reason).toBe('oauth_required');
    expect(result.url).toBe('https://chatgpt.com/');
    expect(result.loginHint).toEqual({
      action: 'login_with_google',
      provider: 'google',
      tabId: '123',
      url: 'https://chatgpt.com/',
      message:
        'Prefer Google sign-in first: run custom_web_chatgpt with action="login_with_google" and continue in the same automation tab.',
    });
    expect(String(result.nextStepHint || '')).toContain('same tab');
  });
});
