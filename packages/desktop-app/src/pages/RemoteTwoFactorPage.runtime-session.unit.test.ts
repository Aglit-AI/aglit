import fs from 'fs';
import path from 'path';

const source = fs.readFileSync(path.resolve(__dirname, './RemoteTwoFactorPage.tsx'), 'utf8');

describe('RemoteTwoFactorPage runtime-session completion', () => {
  it('does not complete from public account authentication without runtime credentials', () => {
    expect(source).toContain(
      'if (ok && payload?.authenticated && payloadSessionToken && payloadSessionId)'
    );
    expect(source).not.toContain("sessionToken: authPayloadString(payload.sessionToken) ?? ''");
    expect(source).not.toContain("sessionId: authPayloadString(payload.sessionId) ?? ''");
  });

  it('binds browser keys to obtain and retain the real device challenge', () => {
    expect(source).toContain(
      'if (ok && payload?.authenticated && (!payloadSessionToken || !payloadSessionId))'
    );
    expect(source).toContain('runtimeAPI.authenticateAndCommitSecurityBootstrap({');
    expect(source).toContain('challengePayload = authResponse.payload');
    expect(source).toContain(
      'if (challengePayload?.requiresTwoFactor && challengePayload?.challenge)'
    );
    expect(source).toContain(
      'setTwoFactorChallenge(challengePayload.challenge as TwoFactorChallengePayload)'
    );
  });

  it('uses the shared light auth surface instead of the retired dark-blue page', () => {
    expect(source).toContain('bg-[#fbfbfc]');
    expect(source).toContain('border-neutral-200 bg-white');
    expect(source).not.toContain('from-slate-950 via-slate-900 to-black');
    expect(source).not.toContain('bg-slate-900/75');
  });
});
