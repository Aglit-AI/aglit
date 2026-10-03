import { resolveGoogleAccessTokenWithRecovery } from './google-workspace-oauth-recovery';
import { buildOauthRequiredResult, resolveGoogleAccessToken } from './google-workspace-api';

jest.mock('./google-workspace-api', () => ({
  resolveGoogleAccessToken: jest.fn(),
  buildOauthRequiredResult: jest.fn(),
}));

const missing = {
  ok: false, reason: 'google_oauth_required', message: 'Reconnect Google', needsUserAction: true,
};
const authorized = {
  ok: true, accessToken: 'private-token', accountEmail: 'milly@example.com',
  source: 'desktop_oauth_service', scopes: ['https://www.googleapis.com/auth/gmail.send'],
};
const oauthUrl = 'https://accounts.google.com/o/oauth2/v2/auth?client_id=test';
const params = () => ({
  input: { userEmail: 'milly@example.com' },
  requiredScopes: authorized.scopes,
  appId: 'gmail', action: 'send_email', reasonPrefix: 'gmail:send_email',
  target: {}, navOverrides: {},
  runtime: {
    runTool: jest.fn(async (request: any) => {
      if (request.toolName === 'p1_passwords') {
        return { success: true, username: 'milly@example.com', password: 'private-password' };
      }
      if (request.args.action === 'navigate') return { tabId: '123' };
      if (request.args.action === 'execute_javascript') {
        return { returnValue: { host: 'accounts.google.com', url: oauthUrl, authSuccessDetected: true } };
      }
      return {};
    }),
    unwrapToolResult: (value: unknown) => value,
    sleep: jest.fn(async () => undefined),
  },
});

beforeEach(() => {
  jest.clearAllMocks();
  (buildOauthRequiredResult as jest.Mock).mockResolvedValue({
    success: false, appId: 'gmail', action: 'send_email', needsUserAction: true,
    reason: 'google_oauth_required', data: { oauthUrl },
  });
});

it('recovers Gmail authorization using the requested account before sending', async () => {
  (resolveGoogleAccessToken as jest.Mock).mockResolvedValueOnce(missing).mockResolvedValue(authorized);
  const request = params();
  const result = await resolveGoogleAccessTokenWithRecovery(request);
  expect(result.token).toEqual(authorized);
  expect(result.failure).toBeUndefined();
  expect(buildOauthRequiredResult).toHaveBeenCalledWith(expect.objectContaining({
    preferredEmail: 'milly@example.com', requiredScopes: authorized.scopes,
  }));
  expect(request.runtime.runTool).toHaveBeenCalledWith(expect.objectContaining({
    toolName: 'p1_passwords', args: { website: 'google', username: 'milly@example.com' },
  }));
  expect(resolveGoogleAccessToken).toHaveBeenCalledTimes(2);
  expect(request.runtime.runTool.mock.calls.every(([call]) => call.toolName !== 'p1_custom')).toBe(true);
});

it('does not open login when the token is already authorized', async () => {
  (resolveGoogleAccessToken as jest.Mock).mockResolvedValue(authorized);
  const request = params();
  expect((await resolveGoogleAccessTokenWithRecovery(request)).token).toEqual(authorized);
  expect(request.runtime.runTool).not.toHaveBeenCalled();
});

it('preserves a nonrecoverable account-selection failure', async () => {
  const failure = { ...missing, reason: 'google_account_selection_required', needsUserAction: false };
  (resolveGoogleAccessToken as jest.Mock).mockResolvedValue(failure);
  const request = params();
  expect((await resolveGoogleAccessTokenWithRecovery(request)).token).toEqual(failure);
  expect(request.runtime.runTool).not.toHaveBeenCalled();
});

it('reports an unavailable OAuth service without attempting an unrelated login', async () => {
  (resolveGoogleAccessToken as jest.Mock).mockResolvedValue(missing);
  (buildOauthRequiredResult as jest.Mock).mockResolvedValue({
    success: false, appId: 'gmail', action: 'send_email',
    reason: 'google_oauth_service_unavailable', needsUserAction: false,
  });
  const request = params();
  const result = await resolveGoogleAccessTokenWithRecovery(request);
  expect(result.failure?.reason).toBe('google_oauth_service_unavailable');
  expect(request.runtime.runTool).not.toHaveBeenCalled();
  expect(JSON.stringify(result.failure)).not.toContain('private-token');
});

it('requests Gmail send consent when the current token lacks its scope', async () => {
  (resolveGoogleAccessToken as jest.Mock)
    .mockResolvedValueOnce({ ...missing, reason: 'google_scope_missing' })
    .mockResolvedValue(authorized);
  const result = await resolveGoogleAccessTokenWithRecovery(params());
  expect(result.token.ok).toBe(true);
  expect(buildOauthRequiredResult).toHaveBeenCalledWith(expect.objectContaining({
    requiredScopes: ['https://www.googleapis.com/auth/gmail.send'],
  }));
});

it('bounds unresolved authorization retries without exposing credentials', async () => {
  (resolveGoogleAccessToken as jest.Mock).mockResolvedValue(missing);
  const result = await resolveGoogleAccessTokenWithRecovery(params());
  expect(result.token.ok).toBe(false);
  expect(result.failure?.needsUserAction).toBe(true);
  expect(resolveGoogleAccessToken).toHaveBeenCalledTimes(7);
  expect(JSON.stringify(result.failure)).not.toMatch(/private-password|private-token/);
});
