import { isGeminiAccountVerificationPrompt } from './gemini-auth-prompt';

describe('isGeminiAccountVerificationPrompt', () => {
  it('detects the full verify-account menu prompt', () => {
    const prompt = `Further action is required to use this service.
● 1. Verify your account
  2. Change authentication
Learn more: https://support.google.com/accounts?p=al_alert`;

    expect(isGeminiAccountVerificationPrompt(prompt)).toBe(true);
  });

  it('detects split variants without support link', () => {
    expect(
      isGeminiAccountVerificationPrompt(
        'Further action is required to use this service. Verify your account'
      )
    ).toBe(true);
    expect(isGeminiAccountVerificationPrompt('Verify your account\nChange authentication')).toBe(
      true
    );
  });

  it('does not match unrelated auth prompts', () => {
    expect(
      isGeminiAccountVerificationPrompt('How would you like to authenticate? Login with Google')
    ).toBe(false);
    expect(isGeminiAccountVerificationPrompt('status 403 permission_denied')).toBe(false);
    expect(isGeminiAccountVerificationPrompt('')).toBe(false);
  });
});
