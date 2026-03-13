/// <reference types="jest" />

import { finalizeWebToolOutput, resetWebToolRuntimeState } from './runtime';

describe('web runtime auth CX hints', () => {
  const originalToolId = process.env.AGLIT_INTERNAL_CUSTOM_TOOL_ID;

  afterEach(() => {
    resetWebToolRuntimeState();
    if (originalToolId === undefined) {
      delete process.env.AGLIT_INTERNAL_CUSTOM_TOOL_ID;
    } else {
      process.env.AGLIT_INTERNAL_CUSTOM_TOOL_ID = originalToolId;
    }
  });

  it('adds oauth_required guidance and browser fallback hint', () => {
    process.env.AGLIT_INTERNAL_CUSTOM_TOOL_ID = 'custom_web_slack';
    const result = finalizeWebToolOutput({
      success: false,
      error: 'login required for this workspace',
    }) as any;

    expect(result.needsUserAction).toBe(true);
    expect(result.reason).toBe('oauth_required');
    expect(result.ready).toBe(false);
    expect(result.url).toBe('https://slack.com/signin');
    expect(String(result.browserFallbackHint || '')).toContain('p1_browser');
    expect(String(result.nextStepHint || '')).toContain('p1_browser');
  });

  it('adds admin_action_required guidance when admin consent is required', () => {
    process.env.AGLIT_INTERNAL_CUSTOM_TOOL_ID = 'custom_web_microsoft_365';
    const result = finalizeWebToolOutput({
      success: false,
      error: 'Not authorized by your organization. Contact your admin for tenant consent.',
    }) as any;

    expect(result.needsUserAction).toBe(true);
    expect(result.reason).toBe('admin_action_required');
    expect(result.ready).toBe(false);
    expect(result.url).toBe('https://login.microsoftonline.com/');
    expect(String(result.nextStepHint || '').toLowerCase()).toContain('admin');
    expect(String(result.browserFallbackHint || '')).toContain('p1_browser');
  });

  it('adds facebook login URL guidance for not logged in errors', () => {
    process.env.AGLIT_INTERNAL_CUSTOM_TOOL_ID = 'custom_web_facebook';
    const result = finalizeWebToolOutput({
      success: false,
      error: 'not_logged_in_or_blocked',
    }) as any;

    expect(result.needsUserAction).toBe(true);
    expect(result.reason).toBe('oauth_required');
    expect(result.ready).toBe(false);
    expect(result.url).toBe('https://www.facebook.com/login/');
    expect(String(result.nextStepHint || '')).toContain('p1_browser');
  });
});
