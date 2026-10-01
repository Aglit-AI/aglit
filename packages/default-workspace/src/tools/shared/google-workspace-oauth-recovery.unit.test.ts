import { validateGeneratedToolInput } from '../../../../desktop-app/api/src/services/tool/tool-input-schema-validation';
import { recoverGoogleWorkspaceOauth } from './google-workspace-oauth-recovery';

describe('recoverGoogleWorkspaceOauth', () => {
  let validationErrors: unknown[] = [];
  beforeEach(() => {
    validationErrors = [];
  });
  afterEach(() => {
    expect(validationErrors).toEqual([]);
  });
  const lucasRealBrowserProfileId = 'browser-profile-lucas-real';
  const oauthUrl =
    'https://accounts.google.com/o/oauth2/v2/auth?client_id=test&redirect_uri=http%3A%2F%2Flocalhost%3A49117%2Foauth%2Fgoogle%2Fcallback';

  const createRuntime = () => {
    const calls: Array<{ toolName: string; args: Record<string, unknown>; reason: string }> = [];
    const runtime = {
      runTool: jest.fn(async (request: any) => {
        if (request.toolName === 'p1_browser') {
          const validation = validateGeneratedToolInput('p1_browser', request.args);
          if (!validation.ok) validationErrors.push(validation);
        }
        calls.push({
          toolName: request.toolName,
          args: request.args,
          reason: request.reason,
        });
        if (request.toolName === 'p1_passwords') {
          return {
            content: [
              {
                type: 'text',
                text: JSON.stringify({
                  success: true,
                  username: 'allen@aglit.ai',
                  password: 'secret-password',
                  source: 'test',
                }),
              },
            ],
          };
        }
        if (request.toolName === 'p1_browser' && request.args.action === 'navigate') {
          return { tabId: '123456' };
        }
        if (request.toolName === 'p1_browser' && request.args.action === 'view') {
          return { ok: true };
        }
        if (request.toolName === 'p1_browser' && request.args.action === 'execute_javascript') {
          return {
            returnValue: {
              host: 'accounts.google.com',
              url: oauthUrl,
              authSuccessDetected: true,
              hasChooserOptions: false,
              hasEmailInput: false,
              hasPasswordInput: false,
              challengeDetected: false,
              bodyText: 'You are signed in',
            },
          };
        }
        return {};
      }),
      unwrapToolResult: (response: unknown) => response,
      sleep: jest.fn(async () => undefined),
    };
    return { runtime, calls };
  };

  it('opens Google OAuth recovery in Chrome and uses configured credentials before retrying', async () => {
    const { runtime, calls } = createRuntime();
    const retryApiAction = jest.fn(async () => ({
      success: true,
      appId: 'google_sheets',
      action: 'create_spreadsheet',
      data: { response: { spreadsheetId: 'sheet-1' } },
    }));

    const result = await recoverGoogleWorkspaceOauth({
      input: { userEmail: 'allen@aglit.ai' },
      runtime,
      target: {},
      navOverrides: {},
      reasonPrefix: 'custom_web_google_sheets:create_spreadsheet',
      initialResult: {
        success: false,
        appId: 'google_sheets',
        action: 'create_spreadsheet',
        needsUserAction: true,
        reason: 'google_oauth_required',
        data: { oauthUrl },
      },
      retryApiAction,
    });

    const navigateCall = calls.find(
      call => call.toolName === 'p1_browser' && call.args.action === 'navigate'
    );
    expect(navigateCall?.args).toEqual(
      expect.objectContaining({
        browserType: 'chrome',
        browserProfileId: lucasRealBrowserProfileId,
        openInBackground: false,
        url: oauthUrl,
      })
    );
    expect(calls.some(call => call.toolName === 'p1_passwords')).toBe(true);
    expect(calls.find(call => call.toolName === 'p1_passwords')?.args.username).toBe(
      'allen@aglit.ai'
    );
    expect(result.recovered).toBe(true);
    expect(result.login?.passwordToolUsed).toBe(true);
    expect(retryApiAction).toHaveBeenCalledTimes(1);
  });

  it.each([false, true])(
    'uses browser authorization without stored credentials; password field=%s',
    async passwordField => {
      const { runtime, calls } = createRuntime();
      const original = runtime.runTool.getMockImplementation()!;
      runtime.runTool.mockImplementation(async (request: any) => {
        if (request.toolName === 'p1_passwords') {
          return { content: [{ type: 'text', text: JSON.stringify({ success: false }) }] };
        }
        if (passwordField && request.args.action === 'execute_javascript') {
          return {
            returnValue: {
              host: 'accounts.google.com',
              url: oauthUrl,
              hasChooserOptions: false,
              hasEmailInput: false,
              hasPasswordInput: true,
              challengeDetected: false,
              authSuccessDetected: false,
            },
          };
        }
        return original(request);
      });
      const retryApiAction = jest.fn(async () => ({
        success: true,
        appId: 'google_sheets',
        action: 'import_workbook',
      }));
      const result = await recoverGoogleWorkspaceOauth({
        input: { userEmail: 'allen@aglit.ai' },
        runtime,
        target: {},
        navOverrides: {},
        reasonPrefix: 'custom_web_google_sheets:import_workbook',
        initialResult: {
          success: false,
          appId: 'google_sheets',
          action: 'import_workbook',
          needsUserAction: true,
          reason: 'google_oauth_required',
          data: { oauthUrl },
        },
        retryApiAction,
      });
      expect(result.recovered).toBe(!passwordField);
      expect(retryApiAction).toHaveBeenCalledTimes(passwordField ? 0 : 1);
      if (passwordField) expect(result.login?.reason).toBe('google_password_required');
      expect(calls.some(call => call.args.action === 'type')).toBe(false);
    }
  );

  it('respects an explicit OAuth browser override', async () => {
    const { runtime, calls } = createRuntime();

    await recoverGoogleWorkspaceOauth({
      input: {},
      runtime,
      target: {},
      navOverrides: { browserType: 'safari' },
      reasonPrefix: 'custom_web_google_docs:create_document',
      initialResult: {
        success: false,
        appId: 'google_docs',
        action: 'create_document',
        needsUserAction: true,
        reason: 'google_oauth_required',
        data: { oauthUrl },
      },
      retryApiAction: jest.fn(async () => ({
        success: true,
        appId: 'google_docs',
        action: 'create_document',
        data: { response: { documentId: 'doc-1' } },
      })),
    });

    const navigateCall = calls.find(
      call => call.toolName === 'p1_browser' && call.args.action === 'navigate'
    );
    expect(navigateCall?.args.browserType).toBe('safari');
    expect(navigateCall?.args.browserProfileId).toBe(lucasRealBrowserProfileId);
  });

  it('clamps unsupported OAuth browser overrides back to real Chrome', async () => {
    const { runtime, calls } = createRuntime();

    await recoverGoogleWorkspaceOauth({
      input: {},
      runtime,
      target: {},
      navOverrides: { browserType: 'playwright' },
      reasonPrefix: 'custom_web_google_sheets:create_spreadsheet',
      initialResult: {
        success: false,
        appId: 'google_sheets',
        action: 'create_spreadsheet',
        needsUserAction: true,
        reason: 'google_oauth_required',
        data: { oauthUrl },
      },
      retryApiAction: jest.fn(async () => ({
        success: true,
        appId: 'google_sheets',
        action: 'create_spreadsheet',
        data: { response: { spreadsheetId: 'sheet-1' } },
      })),
    });

    const navigateCall = calls.find(
      call => call.toolName === 'p1_browser' && call.args.action === 'navigate'
    );
    expect(navigateCall?.args.browserType).toBe('chrome');
    expect(navigateCall?.args.browserProfileId).toBe(lucasRealBrowserProfileId);
  });
});
