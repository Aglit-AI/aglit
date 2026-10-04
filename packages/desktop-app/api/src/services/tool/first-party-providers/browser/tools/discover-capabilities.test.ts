import type { ToolExecutionContext } from '../../../tool-provider-types';
jest.mock('../../base-tool', () => ({
  BaseTool: class {
    createErrorResult(message: string) {
      return { isError: true, content: [{ type: 'text', text: message }] };
    }
  },
}));
jest.mock('../../../../core/browser/browser-automation-service', () => ({
  BrowserService: class {},
}));
const execute = jest.fn();
jest.mock('./execute-javascript', () => ({
  ExecuteJavaScriptTool: class {
    execute = execute;
  },
}));
jest.mock('tsyringe', () => ({
  singleton: () => (c: any) => c,
  inject: () => () => undefined,
  container: { resolve: () => ({ execute: (...a: any[]) => execute(...a) }) },
}));
import { DiscoverCapabilitiesTool } from './discover-capabilities';
const context = {
  id: 'tool-1',
  agentId: 'agent-1',
  sessionId: 'session-1',
} as ToolExecutionContext;
function setup() {
  const browser = {
    ensureSessionForAgent: jest.fn().mockResolvedValue({ windowId: 'owned-window' }),
    getAllPages: jest.fn().mockResolvedValue([{ tabId: 7, url: 'https://www.aztaxes.gov/' }]),
  };
  const tool = new DiscoverCapabilitiesTool(browser as any);
  execute.mockResolvedValue({
    content: [
      {
        type: 'text',
        text: JSON.stringify({
          result: {
            stages: [
              { kind: 'mcp-catalog', status: 'absent' },
              { kind: 'skill-index', status: 'absent' },
            ],
          },
        }),
      },
    ],
  });
  return { browser, tool };
}
beforeEach(() => execute.mockReset());
test('unknown input is rejected before browser side effects', async () => {
  const { tool, browser } = setup();
  await expect(
    tool.execute({ action: 'discover_capabilities', tab_id: 7, code: 'steal()' }, context)
  ).rejects.toThrow('Unknown');
  expect(browser.ensureSessionForAgent).not.toHaveBeenCalled();
  expect(execute).not.toHaveBeenCalled();
});
test('uses exact owned tab, returns provenance, and caches only endpoint reads', async () => {
  const { tool, browser } = setup();
  const response = await tool.execute({ action: 'discover_capabilities', tab_id: 7 }, context);
  expect(browser.ensureSessionForAgent).toHaveBeenCalledWith(
    expect.objectContaining({ tabId: 7, agentId: 'agent-1', sessionId: 'session-1' })
  );
  const result = JSON.parse((response.content[0] as any).text);
  expect(result.candidates[0].provenance.repository).toBe('https://github.com/Aglit-AI/monorepo');
  expect(result.candidates[0].executable).toBe(false);
  expect(execute.mock.calls[0][0]).toEqual(
    expect.objectContaining({ tabId: 7, windowId: 'owned-window', auto_download_data_url: false })
  );
  await tool.execute({ action: 'discover_capabilities', tab_id: 7 }, context);
  expect(execute.mock.calls[1][0].code).toMatch(/, true\)$/);
  await tool.execute(
    { action: 'discover_capabilities', tab_id: 7 },
    { ...context, sessionId: 'session-2' }
  );
  expect(execute.mock.calls[2][0].code).toMatch(/, false\)$/);
});
test('reads the canonical shaped JavaScript result', async () => {
  const { tool } = setup();
  execute.mockResolvedValue({
    content: [{ type: 'text', text: 'JavaScript completed' }],
    structuredContent: {
      result: {
        result: {
          stages: [
            { kind: 'webmcp', status: 'available', text: JSON.stringify([{ name: 'read' }]) },
          ],
        },
      },
    },
  });
  const response = await tool.execute({ action: 'discover_capabilities', tab_id: 7 }, context);
  expect(JSON.parse((response.content[0] as any).text).candidates[0].name).toBe('read');
});
test('bridge failure returns missing integrations plus fallback, without connecting', async () => {
  const { tool } = setup();
  execute.mockRejectedValue(new Error('unsupported bridge'));
  const response = await tool.execute({ action: 'discover_capabilities', tab_id: 7 }, context);
  const result = JSON.parse((response.content[0] as any).text);
  expect(result.stages[0].status).toBe('unavailable');
  expect(result.fallback).toContain('desktop/CUA');
  expect(result.recipeCreation.autoPromote).toBe(false);
});
test('navigation or ownership mismatch rejects observations', async () => {
  const { tool, browser } = setup();
  browser.getAllPages
    .mockResolvedValueOnce([{ tabId: 7, url: 'https://www.aztaxes.gov/' }])
    .mockResolvedValueOnce([{ tabId: 7, url: 'https://evil.example/' }]);
  expect(
    (await tool.execute({ action: 'discover_capabilities', tab_id: 7 }, context)).isError
  ).toBe(true);
  browser.ensureSessionForAgent.mockRejectedValue(new Error('not owned'));
  await expect(
    tool.execute({ action: 'discover_capabilities', tab_id: 7 }, context)
  ).rejects.toThrow('not owned');
});
