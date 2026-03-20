import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  assertToolResultSucceeded,
  composeToolReasonForTest,
  extractToolResultErrorMessage,
  finalizeWebToolOutput,
  resetWebToolRuntimeState,
  resolveBrowserSelectFilePathForTest,
  runTool,
} from './runtime.js';

describe('web tool runtime wrapper', () => {
  const testUserDataPath = path.join(
    os.tmpdir(),
    `aglit-web-tools-runtime-test-${Date.now()}-${Math.random().toString(16).slice(2)}`
  );

  beforeEach(() => {
    resetWebToolRuntimeState();
    process.env.AGLIT_USER_DATA_PATH = testUserDataPath;
    process.env.AGLIT_AGENT_ID = 'root-agent';
    process.env.AGLIT_SESSION_ID = 'runtime-test-session';
  });

  afterEach(() => {
    delete process.env.AGLIT_SDK_IPC_CONFIG_PATH;
    delete process.env.AGLIT_USER_DATA_PATH;
    delete process.env.AGLIT_AGENT_ID;
    delete process.env.AGLIT_SESSION_ID;
    delete process.env.CUSTOM_TOOL_ID;
    delete process.env.CONTEXT;
    resetWebToolRuntimeState();
  });

  it('drops explicit windowId without fabricating tabId', () => {
    const result = finalizeWebToolOutput({
      success: true,
      action: 'open',
      windowId: 'window-123',
    });

    expect((result as any).windowId).toBeUndefined();
    expect(result.tabId).toBeUndefined();
    expect(result.recoveryContextFile).toBeUndefined();
  });

  it('preserves explicit tabId while dropping windowId', () => {
    const result = finalizeWebToolOutput({
      success: true,
      action: 'open',
      windowId: 'window-123',
      tabId: '644907453',
    });

    expect((result as any).windowId).toBeUndefined();
    expect(result.tabId).toBe('644907453');
  });

  it('compacts large payloads by default and writes full output to a file', () => {
    const result = finalizeWebToolOutput({
      success: true,
      action: 'imagine',
      windowId: 'window-123',
      tabId: '644907453',
      data: {
        downloadedResult: { filePath: '/tmp/generated-image.png', fileName: 'generated-image.png' },
        debugArtifacts: {
          huge: 'x'.repeat(6000),
        },
      },
    });

    expect((result as any).windowId).toBeUndefined();
    expect(result.tabId).toBe('644907453');
    expect((result as any).downloadedFilePath).toBe('/tmp/generated-image.png');
    expect((result as any).data).toBeUndefined();
    expect((result as any).outputFile?.absolutePath).toBeTruthy();
    expect(fs.existsSync((result as any).outputFile.absolutePath)).toBe(true);
  });

  it('keeps compacted news payloads with article ids in compact mode', () => {
    const result = finalizeWebToolOutput({
      success: true,
      action: 'get_news_stores',
      data: {
        fetchedAt: '2026-03-12T00:00:00.000Z',
        pageUrl: 'https://example.com',
        headlineCount: 20,
        headlines: Array.from({ length: 20 }, (_, index) => ({
          articleId: `story-${index}`,
          title: `Headline ${index} `.repeat(40),
          url: `https://example.com/news/${index}`,
        })),
      },
    });

    const headlines = (result as any).data?.headlines;
    expect(Array.isArray(headlines)).toBe(true);
    expect(headlines.length).toBe(15);
    expect(headlines[0]?.articleId).toBe('story-0');
    expect(typeof headlines[0]?.title).toBe('string');
    expect((headlines[0]?.title || '').length).toBeLessThanOrEqual(320);
  });

  it('marks partial assistant text as not ready when runtime signals are missing', () => {
    const result = finalizeWebToolOutput({
      success: true,
      action: 'send_message',
      assistantText: 'Here is the first part of the answer',
      response: 'Here is the first part of the answer',
      tabId: 'chatgpt-tab-1',
    });

    expect((result as any).ready).toBe(false);
    expect((result as any).reason).toBe('assistant_response_in_progress');
    expect(String((result as any).continuationHint || '')).toContain('finish the current response');
    expect(String((result as any).nextStepHint || '')).toContain('same ChatGPT tab');
  });

  it('keeps image-edit results ready once a download is present', () => {
    const result = finalizeWebToolOutput({
      success: true,
      action: 'send_message',
      assistantText: 'Working on it now',
      response: 'Working on it now',
      downloadedImagePath: '/tmp/edited-image.png',
      tabId: 'chatgpt-tab-2',
    });

    expect((result as any).ready).toBeUndefined();
    expect((result as any).reason).toBeUndefined();
  });

  it('omits intermediate text from compacted image-edit results once a download is present', () => {
    const result = finalizeWebToolOutput({
      success: true,
      action: 'send_message',
      assistantText: 'Here is an intermediate preview while I finish the edit.',
      response: 'Here is an intermediate preview while I finish the edit.',
      downloadedImagePath: '/tmp/edited-image.png',
      tabId: 'chatgpt-tab-2',
    });

    expect((result as any).downloadedImagePath).toBe('/tmp/edited-image.png');
    expect((result as any).response).toBeUndefined();
  });

  it('does not treat upload-only attachments as completed image-edit output', () => {
    const result = finalizeWebToolOutput({
      success: true,
      action: 'send_message',
      assistantText: 'Working on the edit now',
      response: 'Working on the edit now',
      attachments: ['/tmp/source-image.png'],
      tabId: 'chatgpt-tab-4',
    });

    expect((result as any).ready).toBe(false);
    expect((result as any).reason).toBe('assistant_response_in_progress');
    expect((result as any).response).toBe('');
    expect((result as any).assistantText).toBe('');
  });

  it('keeps explicit idle assistant responses final', () => {
    const result = finalizeWebToolOutput({
      success: true,
      action: 'send_message',
      assistantText: 'Here is the final answer.',
      response: 'Here is the final answer.',
      assistantPending: false,
      generationActive: false,
      tabId: 'chatgpt-tab-3',
    });

    expect((result as any).ready).toBeUndefined();
    expect((result as any).reason).toBeUndefined();
  });

  it('includes child-tool errors and continuation hint on failure', async () => {
    process.env.AGLIT_SDK_IPC_CONFIG_PATH = path.join(
      os.tmpdir(),
      `missing-ipc-${Date.now()}-${Math.random().toString(16).slice(2)}.json`
    );

    await expect(
      runTool({
        toolName: 'p1_browser',
        args: { action: 'navigate', windowId: 'window-abc', reuseWindowId: true },
        reason: 'Test run',
      })
    ).rejects.toThrow();

    const result = finalizeWebToolOutput({
      success: false,
      action: 'open',
      error: 'Navigation failed.',
    });

    expect((result as any).windowId).toBeUndefined();
    expect(result.tabId).toBeUndefined();
    expect(Array.isArray(result.childToolErrors)).toBe(true);
    expect(result.childToolErrors?.[0]?.toolName).toBe('p1_browser');
    expect(String(result.error)).toContain('Child tool failure:');
    expect(result.continuationHint).toContain('current browser page first');
    expect(result.recoveryContextFile?.absolutePath).toBeTruthy();
    const raw = fs.readFileSync(result.recoveryContextFile!.absolutePath, 'utf8');
    const persisted = JSON.parse(raw) as {
      windowId?: string;
      tabId?: string;
      lastFailedCall?: { toolName?: string };
      recentToolCalls?: unknown[];
      observedToolNames?: string[];
      customToolId?: string;
    };
    expect(persisted.windowId).toBeUndefined();
    expect(persisted.tabId).toBeUndefined();
    expect(persisted.lastFailedCall?.toolName).toBe('p1_browser');
    expect((persisted.recentToolCalls || []).length).toBeGreaterThan(0);
    expect(persisted.observedToolNames).toContain('p1_browser');
    expect(persisted.customToolId).toBe('unknown-web-tool');
  });

  it('prefers child reason when parent reason is set', () => {
    expect(composeToolReasonForTest('Child action detail', 'Parent reason')).toBe(
      'Child action detail'
    );
  });

  it('uses child reason when no parent reason is set', () => {
    expect(composeToolReasonForTest('Child action detail')).toBe('Child action detail');
  });

  it('falls back to parent reason when child reason is blank', () => {
    expect(composeToolReasonForTest('   ', 'Parent reason')).toBe('Parent reason');
  });

  it('resolves relative select_file paths from the active session root when available', () => {
    const relativePath = path.join('browsers', '123', 'screenshots', 'input.png');
    const sessionFilePath = path.join(
      testUserDataPath,
      'agents',
      'root-agent',
      'sessions',
      'runtime-test-session',
      relativePath
    );
    fs.mkdirSync(path.dirname(sessionFilePath), { recursive: true });
    fs.writeFileSync(sessionFilePath, Buffer.from('test'));

    const resolved = resolveBrowserSelectFilePathForTest(relativePath);
    expect(resolved).toBe(sessionFilePath);
  });

  it('keeps absolute select_file paths unchanged', () => {
    const absolutePath = path.join(os.tmpdir(), 'aglit-runtime-absolute-input.png');
    const resolved = resolveBrowserSelectFilePathForTest(absolutePath);
    expect(resolved).toBe(absolutePath);
  });

  it('keeps Windows-style absolute select_file paths unchanged', () => {
    const windowsPath = 'C:\\Users\\allen\\Pictures\\input.png';
    const resolved = resolveBrowserSelectFilePathForTest(windowsPath);
    expect(resolved).toBe(windowsPath);
  });

  it('keeps URL-based select_file paths unchanged', () => {
    const urlPath = 'https://example.com/image.webp?token=abc123';
    const resolved = resolveBrowserSelectFilePathForTest(urlPath);
    expect(resolved).toBe(urlPath);
  });

  it('resolves file:// select_file paths into local paths', () => {
    const absolutePath = path.join(os.tmpdir(), `aglit-runtime-file-url-${Date.now()}.png`);
    const fileUrl = `file://${absolutePath}`;
    const resolved = resolveBrowserSelectFilePathForTest(fileUrl);
    expect(resolved).toBe(absolutePath);
  });

  it('does not fabricate synthetic browser windowId for first navigate calls', async () => {
    process.env.CUSTOM_TOOL_ID = 'custom_web_meshy_ai';
    process.env.AGLIT_SDK_IPC_CONFIG_PATH = path.join(
      os.tmpdir(),
      `missing-ipc-${Date.now()}-${Math.random().toString(16).slice(2)}.json`
    );

    await expect(
      runTool({
        toolName: 'p1_browser',
        args: { action: 'navigate', url: 'https://app.meshy.ai' },
        reason: 'Test dedicated browser context',
      })
    ).rejects.toThrow();

    const result = finalizeWebToolOutput({
      success: false,
      action: 'open',
      error: 'Navigation failed.',
    });

    expect((result as any).windowId).toBeUndefined();
    expect(result.tabId).toBeUndefined();
    expect(String(result.continuationHint || '')).not.toContain('web-auto-');
  });

  it('omits browser-uuid windowIds from recovery hints', () => {
    const result = finalizeWebToolOutput({
      success: false,
      action: 'open',
      windowId: 'browser-953f47e9-2de7-45cc-9e6c-0a73e20d7036',
      error: 'Navigation failed.',
    });

    expect((result as any).windowId).toBeUndefined();
    expect(String(result.continuationHint || '')).not.toContain('browser-953f47e9');
  });

  it('does not fallback to caller-provided windowId when not explicitly returned', async () => {
    process.env.CUSTOM_TOOL_ID = 'custom_web_meshy_ai';
    process.env.AGLIT_SDK_IPC_CONFIG_PATH = path.join(
      os.tmpdir(),
      `missing-ipc-${Date.now()}-${Math.random().toString(16).slice(2)}.json`
    );

    await expect(
      runTool({
        toolName: 'p1_browser',
        args: { action: 'navigate', windowId: 'caller-window-1', url: 'https://app.meshy.ai' },
        reason: 'Test no tab hijack',
      })
    ).rejects.toThrow();

    const result = finalizeWebToolOutput({
      success: false,
      action: 'open',
      error: 'Navigation failed.',
    });

    expect((result as any).windowId).toBeUndefined();
  });

  it('does not fallback to caller windowId when reuseWindowId=true and no window is returned', async () => {
    process.env.CUSTOM_TOOL_ID = 'custom_web_meshy_ai';
    process.env.AGLIT_SDK_IPC_CONFIG_PATH = path.join(
      os.tmpdir(),
      `missing-ipc-${Date.now()}-${Math.random().toString(16).slice(2)}.json`
    );

    await expect(
      runTool({
        toolName: 'p1_browser',
        args: {
          action: 'navigate',
          windowId: 'caller-window-2',
          url: 'https://app.meshy.ai',
          reuseWindowId: true,
        },
        reason: 'Test explicit window reuse isolation',
      })
    ).rejects.toThrow();

    const result = finalizeWebToolOutput({
      success: false,
      action: 'open',
      error: 'Navigation failed.',
    });

    expect((result as any).windowId).toBeUndefined();
  });

  it('does not leak seeded tabId from tool input context when tool output has no tabId', async () => {
    process.env.CONTEXT = JSON.stringify({ tabId: 'seed-tab-abc' });
    process.env.AGLIT_SDK_IPC_CONFIG_PATH = path.join(
      os.tmpdir(),
      `missing-ipc-${Date.now()}-${Math.random().toString(16).slice(2)}.json`
    );

    await expect(
      runTool({
        toolName: 'p1_browser',
        args: { action: 'navigate', url: 'https://chatgpt.com' },
        reason: 'Test tab seeding',
      })
    ).rejects.toThrow();

    const result = finalizeWebToolOutput({
      success: false,
      action: 'open',
      error: 'Navigation failed.',
    });

    expect(result.tabId).toBeUndefined();
  });

  it('extracts wrapped MCP tool errors and treats them as failures', () => {
    const wrappedError = {
      result: {
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              error: 'Navigation blocked by browser profile restrictions.',
            }),
          },
        ],
        isError: true,
        _meta: {
          agentToolError: true,
        },
      },
    };

    expect(extractToolResultErrorMessage(wrappedError)).toBe(
      'Navigation blocked by browser profile restrictions.'
    );
    expect(() => assertToolResultSucceeded(wrappedError)).toThrow(
      'Navigation blocked by browser profile restrictions.'
    );
  });

  it('requires tabId for tab-scoped p1_browser actions', async () => {
    await expect(
      runTool({
        toolName: 'p1_browser',
        args: { action: 'execute_javascript', code: '1+1' },
        reason: 'Tab-required action without target',
      })
    ).rejects.toThrow('tabId is required for p1_browser action "execute_javascript"');
  });

  it('requires tabId for the p1_browser type alias action', async () => {
    await expect(
      runTool({
        toolName: 'p1_browser',
        args: { action: 'type', text: 'hello' },
        reason: 'Tab-required type alias without target',
      })
    ).rejects.toThrow('tabId is required for p1_browser action "type"');
  });

  it('does not allow windowId-only fallback for tab-scoped p1_browser actions', async () => {
    process.env.AGLIT_SDK_IPC_CONFIG_PATH = path.join(
      os.tmpdir(),
      `missing-ipc-${Date.now()}-${Math.random().toString(16).slice(2)}.json`
    );

    await expect(
      runTool({
        toolName: 'p1_browser',
        args: { action: 'execute_javascript', windowId: '644943129', code: '1+1' },
        reason: 'Window-only target for tab-scoped action',
      })
    ).rejects.toThrow('tabId is required for p1_browser action "execute_javascript"');
  });
});
