import * as os from 'os';
import * as path from 'path';
import {
  composeToolReasonForTest,
  finalizeWebToolOutput,
  resetWebToolRuntimeState,
  runTool,
} from './runtime.js';

describe('web tool runtime wrapper', () => {
  beforeEach(() => {
    resetWebToolRuntimeState();
  });

  afterEach(() => {
    delete process.env.AGLIT_SDK_IPC_CONFIG_PATH;
    resetWebToolRuntimeState();
  });

  it('adds tabId from windowId for normalized outputs', () => {
    const result = finalizeWebToolOutput({
      success: true,
      action: 'open',
      windowId: 'window-123',
    });

    expect(result.windowId).toBe('window-123');
    expect(result.tabId).toBe('window-123');
  });

  it('includes child-tool errors and continuation hint on failure', async () => {
    process.env.AGLIT_SDK_IPC_CONFIG_PATH = path.join(
      os.tmpdir(),
      `missing-ipc-${Date.now()}-${Math.random().toString(16).slice(2)}.json`
    );

    await expect(
      runTool({
        toolName: 'p1_browser',
        args: { action: 'navigate', windowId: 'window-abc' },
        reason: 'Test run',
      })
    ).rejects.toThrow();

    const result = finalizeWebToolOutput({
      success: false,
      action: 'open',
      error: 'Navigation failed.',
    });

    expect((result as any).windowId).toBe('window-abc');
    expect(result.tabId).toBe('window-abc');
    expect(Array.isArray(result.childToolErrors)).toBe(true);
    expect(result.childToolErrors?.[0]?.toolName).toBe('p1_browser');
    expect(String(result.error)).toContain('Child tool failure:');
    expect(result.continuationHint).toContain('windowId="window-abc"');
  });

  it('uses parent reason for child tool calls when provided', () => {
    expect(composeToolReasonForTest('Child action detail', 'Parent reason')).toBe('Parent reason');
  });

  it('uses child reason when no parent reason is set', () => {
    expect(composeToolReasonForTest('Child action detail')).toBe('Child action detail');
  });
});
