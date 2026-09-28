import { autoCompleteGoogleSignIn } from './google-login-auto';

describe('autoCompleteGoogleSignIn', () => {
  it('fills the email field before account chooser clicks when a probe reports both', async () => {
    let ready = false;
    let emailVerifyCount = 0;
    const calls: Array<{ action: string; reason: string; args: Record<string, unknown> }> = [];
    const browserCall = jest.fn(
      async (
        action: string,
        args: Record<string, unknown>,
        reason: string
      ): Promise<Record<string, unknown>> => {
        calls.push({ action, args, reason });
        if (reason.includes('read auth probe')) {
          return {
            host: 'accounts.google.com',
            url: 'https://accounts.google.com/v3/signin/identifier',
            hasChooserOptions: true,
            chooserEmails: [],
            hasEmailInput: true,
            hasPasswordInput: false,
            challengeDetected: false,
            authSuccessDetected: false,
          };
        }
        if (reason.includes('focus google email')) {
          return {
            ok: true,
            selector: 'input#identifierId, input[name="identifier"], input[type="email"]',
          };
        }
        if (reason.includes('verify google email field')) {
          emailVerifyCount += 1;
          return { ok: emailVerifyCount >= 3 };
        }
        if (reason.includes('set google email with javascript fallback')) {
          return { ok: true, valueLength: 'allen@aglit.ai'.length };
        }
        if (reason.includes('submit google email')) {
          ready = true;
          return { ok: true };
        }
        return {};
      }
    );

    const result = await autoCompleteGoogleSignIn({
      browserCall,
      target: { tabId: 1 },
      toTargetArgs: target => ({ tabId: target.tabId }),
      reasonPrefix: 'test',
      continueUrl: 'https://aglit.ai/oauth/callback',
      isReady: async () => ready,
      login: {
        preferredEmail: 'allen@aglit.ai',
        password: 'unused',
        timeoutMs: 3000,
      },
    });

    expect(result.ready).toBe(true);
    expect(calls.some(call => call.reason.includes('click google account'))).toBe(false);
    expect(calls.some(call => call.reason.includes('set google email with javascript fallback'))).toBe(
      true
    );
    expect(calls.some(call => call.reason.includes('submit google email'))).toBe(true);
  });

  it('does not embed password values in execute_javascript fallback code', async () => {
    const secret = 'super-secret-password';
    const calls: Array<{ action: string; reason: string; args: Record<string, unknown> }> = [];
    const browserCall = jest.fn(
      async (
        action: string,
        args: Record<string, unknown>,
        reason: string
      ): Promise<Record<string, unknown>> => {
        calls.push({ action, args, reason });
        if (reason.includes('read auth probe')) {
          return {
            host: 'accounts.google.com',
            url: 'https://accounts.google.com/v3/signin/challenge/pwd',
            hasChooserOptions: false,
            chooserEmails: [],
            hasEmailInput: false,
            hasPasswordInput: true,
            challengeDetected: false,
            authSuccessDetected: false,
          };
        }
        if (reason.includes('focus google password')) {
          return {
            ok: true,
            selector: 'input[type="password"], input[name="Passwd"], input#password',
          };
        }
        if (reason.includes('verify google password field')) {
          return { ok: false };
        }
        return {};
      }
    );

    await autoCompleteGoogleSignIn({
      browserCall,
      target: { tabId: 1 },
      toTargetArgs: target => ({ tabId: target.tabId }),
      reasonPrefix: 'test',
      continueUrl: 'https://aglit.ai/oauth/callback',
      isReady: async () => false,
      login: {
        preferredEmail: 'allen@aglit.ai',
        password: secret,
        timeoutMs: 1200,
      },
    });

    const javascriptSources = calls
      .filter(call => call.action === 'execute_javascript')
      .map(call => String(call.args.code || ''));
    expect(javascriptSources.join('\n')).not.toContain(secret);
    expect(calls.some(call => call.reason.includes('set google password with javascript fallback'))).toBe(
      false
    );
  });
});
