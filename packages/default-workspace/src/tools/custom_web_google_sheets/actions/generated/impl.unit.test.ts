import { validateGeneratedToolInput } from '../../../../../../desktop-app/api/src/services/tool/tool-input-schema-validation';
import { runToolAction } from './impl';
import { browserCall } from './runtime';

jest.mock('../../../web-sdk', () => ({
  runTool: jest.fn(),
  sleep: jest.fn(),
  unwrapToolResult: (v: unknown) => v,
}));
jest.mock('../../../shared/google-workspace-api', () => ({
  executeGoogleWorkspaceApiAction: jest.fn(async () => ({
    success: true,
    data: {
      response: {
        spreadsheetId: 'sheet-1',
        properties: { title: 'Tax evidence' },
        spreadsheetUrl: 'https://docs.google.com/spreadsheets/d/sheet-1/edit',
      },
    },
  })),
}));
jest.mock('../../../shared/google-workspace-oauth-recovery', () => ({
  recoverGoogleWorkspaceOauth: jest.fn(async (p: any) => ({ apiResult: p.initialResult })),
}));
jest.mock('./runtime', () => ({
  browserCall: jest.fn(async (_runtime: unknown, action: string) =>
    action === 'navigate' ? { success: true, tabId: 77 } : { success: true }
  ),
  buildSuccessResult: (_context: unknown, _app: unknown, _target: unknown, payload: unknown) =>
    payload,
  buildFailureResult: jest.fn(),
  parseWaitMs: () => 0,
  resolveNavigationOverrides: () => ({}),
  resolveTargetFromInput: () => ({ appId: 'google_sheets' }),
  runSimpleNavigation: jest.fn(),
  toNonEmptyString: (v: unknown) => (typeof v === 'string' && v.trim() ? v : undefined),
  toTabId: (v: unknown) => v,
}));

it.each(['sheets.spreadsheets.create', 'sheets.spreadsheets.get'])(
  'returns %s API result without an implicit browser round trip',
  async action => {
    (browserCall as jest.Mock).mockClear();
    const result = await runToolAction({
      toolId: 'custom_web_google_sheets',
      action,
      input: {},
    });
    expect(result.data?.openedVia).toBe('google_workspace_api');
    expect(result.url).toBe('https://docs.google.com/spreadsheets/d/sheet-1/edit');
    expect(result.previewPayload).toMatchObject({
      previewMode: 'message',
      fields: expect.arrayContaining([
        expect.objectContaining({ name: 'title', value: 'Tax evidence' }),
        expect.objectContaining({
          name: 'url',
          type: 'link',
          value: 'https://docs.google.com/spreadsheets/d/sheet-1/edit',
        }),
      ]),
    });
    expect(result.previewPayload.asset).toBeUndefined();
    expect(browserCall).not.toHaveBeenCalled();
  }
);

it('presents values reads as a message with a sheet link, not a file attachment', async () => {
  (browserCall as jest.Mock).mockClear();
  const result = await runToolAction({
    toolId: 'custom_web_google_sheets',
    action: 'sheets.spreadsheets.values.get',
    input: {},
  });
  expect(result.previewPayload).toMatchObject({
    previewMode: 'message',
    text: 'Read Values: Tax evidence',
    fields: expect.arrayContaining([
      expect.objectContaining({
        name: 'url',
        type: 'link',
        value: 'https://docs.google.com/spreadsheets/d/sheet-1/edit',
      }),
    ]),
  });
  expect(result.previewPayload.asset).toBeUndefined();
  expect(browserCall).not.toHaveBeenCalled();
});

it('captures the created spreadsheet when live view is explicitly requested', async () => {
  (browserCall as jest.Mock).mockClear();
  await runToolAction({
    toolId: 'custom_web_google_sheets',
    action: 'sheets.spreadsheets.create',
    input: { openLiveView: true },
  });
  const capture = (browserCall as jest.Mock).mock.calls.find(call => call[1] === 'view');
  expect(capture).toBeDefined();
  expect(capture![2]).toEqual({ action: 'view', tabId: 77 });
  expect(validateGeneratedToolInput('p1_browser', capture![2])).toEqual({ ok: true });
});
