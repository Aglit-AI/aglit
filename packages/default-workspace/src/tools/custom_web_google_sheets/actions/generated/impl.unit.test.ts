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

it('captures the created spreadsheet with a schema-valid exact tab request', async () => {
  await runToolAction({
    toolId: 'custom_web_google_sheets',
    action: 'sheets.spreadsheets.create',
    input: {},
  });
  const capture = (browserCall as jest.Mock).mock.calls.find(call => call[1] === 'view');
  expect(capture).toBeDefined();
  expect(capture![2]).toEqual({ action: 'view', tabId: 77 });
  expect(validateGeneratedToolInput('p1_browser', capture![2])).toEqual({ ok: true });
});
