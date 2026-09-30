import {
  buildGoogleTokenFailureResult,
  buildScopeMissingResult,
  buildOauthRequiredResult,
  executeGoogleWorkspaceApiAction,
  resolveGoogleAccessToken,
  type GoogleWorkspaceMethodCatalog,
} from './google-workspace-api';

const asResponse = (status: number, body: unknown): Response =>
  ({
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(body),
  }) as Response;

describe('google-workspace-api', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('does not send the user to a generic login when the OAuth service is unavailable', async () => {
    global.fetch = jest.fn().mockResolvedValue({ ok: false, status: 404 }) as typeof fetch;
    const result = await buildOauthRequiredResult({
      action: 'import_workbook',
      appId: 'google_sheets',
      message: 'OAuth service returned HTTP 404',
    });
    expect(result).toMatchObject({
      success: false,
      status: 503,
      reason: 'google_oauth_service_unavailable',
      needsUserAction: false,
    });
    expect(result.data?.oauthUrl).toBeUndefined();
  });

  it('selects the requested account from the live OAuth service', async () => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        ok: true,
        accessToken: 'account-b-token',
        scopes: ['https://www.googleapis.com/auth/spreadsheets'],
        accountEmail: 'b@example.com',
      }),
    }) as typeof fetch;

    const result = await resolveGoogleAccessToken({
      input: { userEmail: 'b@example.com' },
      requiredScopes: ['https://www.googleapis.com/auth/spreadsheets'],
    });

    expect(result).toMatchObject({
      ok: true,
      accessToken: 'account-b-token',
      source: 'desktop_oauth_service',
      accountEmail: 'b@example.com',
    });
    const requestUrl = (global.fetch as jest.Mock).mock.calls[0][0] as URL;
    expect(requestUrl.pathname).toBe('/oauth/google/workspace-token');
    expect(requestUrl.searchParams.get('email')).toBe('b@example.com');
  });

  it('requires an account choice when multiple connected accounts match', async () => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        ok: false,
        reason: 'google_account_selection_required',
        message: 'Select a Google account with userEmail.',
        accounts: ['a@example.com', 'b@example.com'],
      }),
    }) as typeof fetch;

    const result = await resolveGoogleAccessToken({ input: {}, requiredScopes: [] });
    expect(result).toMatchObject({
      ok: false,
      reason: 'google_account_selection_required',
      needsUserAction: false,
      details: { accounts: ['a@example.com', 'b@example.com'] },
    });
  });

  it('retains existing Sheets access when adding Drive access for a workbook import', async () => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ authUrl: 'https://accounts.google.com/o/oauth2/v2/auth?state=test' }),
    }) as typeof fetch;

    const result = await buildScopeMissingResult({
      action: 'custom_web_google_sheets.import_workbook',
      appId: 'google_sheets',
      message: 'Google token is missing required scopes',
      requiredScopes: ['https://www.googleapis.com/auth/drive.file'],
      tokenScopes: ['https://www.googleapis.com/auth/spreadsheets'],
      preferredEmail: 'b@example.com',
    });

    expect(result).toMatchObject({
      success: false,
      status: 403,
      reason: 'google_scope_missing',
      needsUserAction: true,
      data: {
        oauthUrl: 'https://accounts.google.com/o/oauth2/v2/auth?state=test',
        requiredScopes: ['https://www.googleapis.com/auth/drive.file'],
      },
    });
    const requestUrl = new URL((global.fetch as jest.Mock).mock.calls[0][0]);
    expect(requestUrl.searchParams.get('email')).toBe('b@example.com');
    expect(requestUrl.searchParams.get('scopes')).toBe(
      'https://www.googleapis.com/auth/spreadsheets,https://www.googleapis.com/auth/drive.file'
    );
  });

  it('treats Discovery method scopes as alternatives for a Sheets read', async () => {
    global.fetch = jest
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          ok: true,
          accessToken: 'sheet-token',
          scopes: ['https://www.googleapis.com/auth/spreadsheets'],
          accountEmail: 'demo@example.com',
        }),
      })
      .mockResolvedValueOnce(
        asResponse(200, {
          range: 'Results!A1:B2',
          values: [
            ['State', 'ID'],
            ['AZ', '21502941'],
          ],
        })
      ) as typeof fetch;

    const catalog: GoogleWorkspaceMethodCatalog = {
      toolId: 'custom_web_google_sheets',
      appId: 'google_sheets',
      serviceName: 'sheets',
      serviceVersion: 'v4',
      discoveryUrl: '',
      rootUrl: 'https://sheets.googleapis.com/',
      servicePath: 'v4/',
      generatedAt: '',
      methods: {
        'sheets.spreadsheets.values.get': {
          action: 'sheets.spreadsheets.values.get',
          httpMethod: 'GET',
          pathTemplate: 'spreadsheets/{spreadsheetId}/values/{range}',
          scopes: [
            'https://www.googleapis.com/auth/drive',
            'https://www.googleapis.com/auth/drive.file',
            'https://www.googleapis.com/auth/spreadsheets',
            'https://www.googleapis.com/auth/spreadsheets.readonly',
          ],
          parameters: { path: { required: ['spreadsheetId', 'range'] } },
        },
      },
    };
    const result = await executeGoogleWorkspaceApiAction({
      context: {
        toolId: 'custom_web_google_sheets',
        action: 'sheets.spreadsheets.values.get',
        input: {
          userEmail: 'demo@example.com',
          pathParams: { spreadsheetId: 'sheet123', range: 'Results!A1:B2' },
        },
      },
      appId: 'google_sheets',
      methodCatalog: catalog,
    });

    expect(result).toMatchObject({
      success: true,
      data: {
        response: {
          values: [
            ['State', 'ID'],
            ['AZ', '21502941'],
          ],
        },
      },
    });
    const tokenUrl = (global.fetch as jest.Mock).mock.calls[0][0] as URL;
    expect(tokenUrl.searchParams.get('scopes')).toBe(
      'https://www.googleapis.com/auth/spreadsheets'
    );
  });

  it('returns status=400 for unsupported actions', async () => {
    const catalog: GoogleWorkspaceMethodCatalog = {
      toolId: 'custom_web_google_docs',
      appId: 'google_docs',
      serviceName: 'docs',
      serviceVersion: 'v1',
      discoveryUrl: 'https://docs.googleapis.com/$discovery/rest?version=v1',
      rootUrl: 'https://docs.googleapis.com/',
      servicePath: '',
      generatedAt: new Date().toISOString(),
      methods: {},
    };

    const result = await executeGoogleWorkspaceApiAction({
      context: {
        toolId: 'custom_web_google_docs',
        action: 'docs.documents.missing',
        input: {},
      },
      appId: 'google_docs',
      methodCatalog: catalog,
    });

    expect(result.success).toBe(false);
    expect(result.status).toBe(400);
    expect(result.reason).toBe('unsupported_action');
  });

  it('returns status=400 for missing required path params once token is valid', async () => {
    global.fetch = jest.fn().mockResolvedValue(asResponse(200, { scope: '' })) as typeof fetch;

    const catalog: GoogleWorkspaceMethodCatalog = {
      toolId: 'custom_web_google_docs',
      appId: 'google_docs',
      serviceName: 'docs',
      serviceVersion: 'v1',
      discoveryUrl: 'https://docs.googleapis.com/$discovery/rest?version=v1',
      rootUrl: 'https://docs.googleapis.com/',
      servicePath: 'v1/',
      generatedAt: new Date().toISOString(),
      methods: {
        'docs.documents.get': {
          action: 'docs.documents.get',
          httpMethod: 'GET',
          pathTemplate: 'documents/{documentId}',
          scopes: [],
          parameters: {
            path: {
              properties: {
                documentId: { type: 'string' },
              },
              required: ['documentId'],
            },
            query: {
              properties: {},
              required: [],
            },
          },
        },
      },
    };

    const result = await executeGoogleWorkspaceApiAction({
      context: {
        toolId: 'custom_web_google_docs',
        action: 'docs.documents.get',
        input: {
          accessToken: 'fake-token',
          pathParams: {},
        },
      },
      appId: 'google_docs',
      methodCatalog: catalog,
    });

    expect(result.success).toBe(false);
    expect(result.status).toBe(400);
    expect(result.reason).toBe('missing_required_path_params');
  });

  it('falls back to drive-backed doc creation when docs scope is missing but drive.file exists', async () => {
    global.fetch = jest
      .fn()
      .mockResolvedValueOnce(
        asResponse(200, {
          scope: 'email profile https://www.googleapis.com/auth/drive.file',
        })
      )
      .mockResolvedValueOnce(
        asResponse(200, {
          scope: 'email profile https://www.googleapis.com/auth/drive.file',
        })
      )
      .mockResolvedValueOnce(
        asResponse(200, {
          id: 'doc123',
          name: 'RL PRD',
          mimeType: 'application/vnd.google-apps.document',
          webViewLink: 'https://docs.google.com/document/d/doc123/edit',
        })
      ) as typeof fetch;

    const catalog: GoogleWorkspaceMethodCatalog = {
      toolId: 'custom_web_google_docs',
      appId: 'google_docs',
      serviceName: 'docs',
      serviceVersion: 'v1',
      discoveryUrl: 'https://docs.googleapis.com/$discovery/rest?version=v1',
      rootUrl: 'https://docs.googleapis.com/',
      servicePath: 'v1/',
      generatedAt: new Date().toISOString(),
      methods: {
        'docs.documents.create': {
          action: 'docs.documents.create',
          httpMethod: 'POST',
          pathTemplate: 'documents',
          // This fallback requires a method that does not accept Drive as an alternative.
          scopes: ['https://www.googleapis.com/auth/documents'],
          parameters: {
            path: { properties: {}, required: [] },
            query: { properties: {}, required: [] },
          },
        },
      },
    };

    const result = await executeGoogleWorkspaceApiAction({
      context: {
        toolId: 'custom_web_google_docs',
        action: 'docs.documents.create',
        input: {
          accessToken: 'fake-token',
          body: { title: 'RL PRD' },
        },
      },
      appId: 'google_docs',
      methodCatalog: catalog,
    });

    expect(result.success).toBe(true);
    expect(result.data).toMatchObject({
      response: {
        documentId: 'doc123',
        title: 'RL PRD',
        webViewLink: 'https://docs.google.com/document/d/doc123/edit',
      },
      meta: {
        fallbackMode: 'drive_create_google_doc',
      },
    });
  });

  it('accepts top-level query params when query is omitted', async () => {
    global.fetch = jest
      .fn()
      .mockResolvedValueOnce(asResponse(200, { scope: '' }))
      .mockResolvedValueOnce(
        asResponse(200, {
          spreadsheetId: 'sheet123',
          valueRanges: [{ range: 'Prompts!A1:B2', values: [['a', 'b']] }],
        })
      ) as typeof fetch;

    const catalog: GoogleWorkspaceMethodCatalog = {
      toolId: 'custom_web_google_sheets',
      appId: 'google_sheets',
      serviceName: 'sheets',
      serviceVersion: 'v4',
      discoveryUrl: 'https://sheets.googleapis.com/$discovery/rest?version=v4',
      rootUrl: 'https://sheets.googleapis.com/',
      servicePath: 'v4/',
      generatedAt: new Date().toISOString(),
      methods: {
        'sheets.spreadsheets.values.batchGet': {
          action: 'sheets.spreadsheets.values.batchGet',
          httpMethod: 'GET',
          pathTemplate: 'spreadsheets/{spreadsheetId}/values:batchGet',
          scopes: [],
          parameters: {
            path: {
              properties: {
                spreadsheetId: { type: 'string' },
              },
              required: ['spreadsheetId'],
            },
            query: {
              properties: {
                ranges: { type: 'array' },
              },
              required: ['ranges'],
            },
          },
        },
      },
    };

    const result = await executeGoogleWorkspaceApiAction({
      context: {
        toolId: 'custom_web_google_sheets',
        action: 'sheets.spreadsheets.values.batchGet',
        input: {
          accessToken: 'fake-token',
          pathParams: { spreadsheetId: 'sheet123' },
          ranges: ['Prompts!A1:B2'],
        },
      },
      appId: 'google_sheets',
      methodCatalog: catalog,
    });

    expect(result.success).toBe(true);
    expect(global.fetch).toHaveBeenLastCalledWith(
      'https://sheets.googleapis.com/v4/spreadsheets/sheet123/values:batchGet?ranges=Prompts%21A1%3AB2',
      expect.objectContaining({
        method: 'GET',
      })
    );
    expect(result.data).toMatchObject({
      response: {
        spreadsheetId: 'sheet123',
        valueRanges: [{ range: 'Prompts!A1:B2', values: [['a', 'b']] }],
      },
    });
  });
});

describe('Google custom action token failures', () => {
  const originalFetch = global.fetch;
  afterEach(() => {
    global.fetch = originalFetch;
  });
  it('preserves incremental authorization recovery for sharing and image uploads', async () => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        authUrl: 'https://accounts.google.com/o/oauth2/auth?scope=drive.file',
      }),
    }) as typeof fetch;
    const result = await buildGoogleTokenFailureResult({
      action: 'share_sheet',
      appId: 'google_sheets',
      requiredScopes: ['https://www.googleapis.com/auth/drive.file'],
      preferredEmail: 'test@example.com',
      token: {
        ok: false,
        reason: 'google_scope_missing',
        message: 'Drive permission needed',
        needsUserAction: true,
        details: { tokenScopes: ['https://www.googleapis.com/auth/spreadsheets'] },
      },
    });
    expect(result).toMatchObject({
      success: false,
      reason: 'google_scope_missing',
      data: {
        oauthUrl: expect.stringContaining('https://accounts.google.com/'),
        requiredScopes: ['https://www.googleapis.com/auth/drive.file'],
      },
    });
    const url = new URL((global.fetch as jest.Mock).mock.calls[0][0]);
    expect(url.searchParams.get('email')).toBe('test@example.com');
    expect(url.searchParams.get('scopes')).toBe(
      'https://www.googleapis.com/auth/spreadsheets,https://www.googleapis.com/auth/drive.file'
    );
  });
  it('identifies unavailable recovery infrastructure without asking the user to log in', async () => {
    global.fetch = jest.fn().mockResolvedValue({ ok: false }) as typeof fetch;
    const result = await buildScopeMissingResult({
      action: 'share_sheet',
      appId: 'google_sheets',
      message: 'Drive permission needed',
      requiredScopes: ['drive.file'],
      tokenScopes: [],
    });
    expect(result).toMatchObject({
      reason: 'google_oauth_service_unavailable',
      status: 503,
      needsUserAction: false,
    });
  });
});
