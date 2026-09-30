import {
  buildDeferredActionResult,
  buildDeferredActionAudit,
} from '../../../../desktop-app/api/src/services/tool/deferred-tool-result-contract';
import { validateGeneratedToolInput } from '../../../../desktop-app/api/src/services/tool/tool-input-schema-validation';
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
} from './runtime';

const ORIGINAL_FETCH = global.fetch;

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
    delete process.env.AGLIT_SDK_HTTP_BASE_URL;
    delete process.env.AGLIT_RUNTIME_SUPERVISOR_PORT;
    delete process.env.AGLIT_SDK_TRANSPORT;
    delete process.env.AGLIT_USER_DATA_PATH;
    delete process.env.AGLIT_AGENT_ID;
    delete process.env.AGLIT_SESSION_ID;
    delete process.env.CUSTOM_TOOL_ID;
    delete process.env.CONTEXT;
    delete process.env.AGLIT_BROWSER_PROFILE_ID;
    global.fetch = ORIGINAL_FETCH;
    resetWebToolRuntimeState();
  });

  it('uses the stable supervisor HTTP transport by default for tool execution', async () => {
    const fetchMock = jest.fn(async () => ({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ success: true, transport: 'http' }),
    }));
    global.fetch = fetchMock as unknown as typeof fetch;
    process.env.AGLIT_RUNTIME_SUPERVISOR_PORT = '49118';
    process.env.AGLIT_SDK_IPC_CONFIG_PATH = path.join(testUserDataPath, 'ipc', 'sdk-ipc.json');
    fs.mkdirSync(path.dirname(process.env.AGLIT_SDK_IPC_CONFIG_PATH), { recursive: true });
    fs.writeFileSync(
      process.env.AGLIT_SDK_IPC_CONFIG_PATH,
      JSON.stringify({ endpoint: '/tmp/unused.sock', token: 'token-http', transport: 'unix' })
    );

    await expect(
      runTool({
        toolName: 'p1_system',
        args: { action: 'set_chat_title', title: 'runtime test' },
        reason: 'Test default local SDK HTTP transport',
      })
    ).resolves.toEqual({ success: true, transport: 'http' });

    expect(fetchMock).toHaveBeenCalledWith(
      'http://127.0.0.1:49118/agents/root-agent/tools/execute',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({
          'content-type': 'application/json',
          'x-aglit-sdk-authorization': 'token-http',
        }),
      })
    );
  });

  it('backgrounds custom-web navigation unless focus is explicitly requested', async () => {
    const fetchMock = jest.fn(async (_url: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as any;
      expect(validateGeneratedToolInput('p1_browser', body.params.arguments)).toEqual({ ok: true });
      expect(body.params.arguments).toMatchObject({
        action: 'navigate',
        url: 'https://example.com/',
        openInBackground: true,
      });
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ success: true, tabId: 77 }),
      };
    });
    global.fetch = fetchMock as unknown as typeof fetch;
    process.env.AGLIT_RUNTIME_SUPERVISOR_PORT = '49118';

    await runTool({
      toolName: 'p1_browser',
      args: { action: 'navigate', url: 'https://example.com/' },
      reason: 'Test background navigation defaults',
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('preserves exact type_text input while keeping the target tab backgrounded', async () => {
    const exactText = '  Period. Question? Exclamation! Colon: semicolon; comma,  ';
    const fetchMock = jest.fn(async (_url: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as any;
      expect(validateGeneratedToolInput('p1_browser', body.params.arguments)).toEqual({ ok: true });
      expect(body.params.arguments).toMatchObject({
        action: 'type_text',
        tabId: 77,
        text: exactText,
      });
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ success: true, tabId: 77 }),
      };
    });
    global.fetch = fetchMock as unknown as typeof fetch;
    process.env.AGLIT_RUNTIME_SUPERVISOR_PORT = '49118';

    await runTool({
      toolName: 'p1_browser',
      args: { action: 'type_text', tabId: 77, text: exactText },
      reason: 'Test exact background typing',
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('sends a schema-valid view through the actual runtime without navigation defaults', async () => {
    let captured: Record<string, unknown> | undefined;
    global.fetch = jest.fn(async (_url: unknown, init?: RequestInit) => {
      captured = JSON.parse(String(init?.body)).params.arguments;
      return { ok: true, status: 200, text: async () => JSON.stringify({ success: true }) };
    }) as unknown as typeof fetch;
    process.env.AGLIT_RUNTIME_SUPERVISOR_PORT = '49118';
    process.env.AGLIT_BROWSER_PROFILE_ID = 'configured-profile';
    await runTool({
      toolName: 'p1_browser',
      args: { action: 'view', tabId: 77 },
      reason: 'View an existing tab',
    });
    expect(captured).toBeDefined();
    expect(validateGeneratedToolInput('p1_browser', captured!)).toEqual({ ok: true });
    expect(captured).not.toHaveProperty('openInBackground');
    expect(captured).not.toHaveProperty('background');
    expect(captured).not.toHaveProperty('active');
    expect(captured).not.toHaveProperty('browserProfileId');
  });

  it.each([
    { overrides: {}, expectedAgent: 'root-agent', expectedSession: 'runtime-test-session' },
    {
      overrides: { agentId: 'aglit-milly-agent', sessionId: 'delegated-session' },
      expectedAgent: 'aglit-milly-agent',
      expectedSession: 'delegated-session',
    },
  ])(
    'preserves screenshot ownership in the SDK envelope: $expectedSession',
    async ({ overrides, expectedAgent, expectedSession }) => {
      let captured:
        | { context: Record<string, unknown>; params: { arguments: Record<string, unknown> } }
        | undefined;
      let requestUrl: unknown;
      global.fetch = jest.fn(async (url: unknown, init?: RequestInit) => {
        requestUrl = url;
        captured = JSON.parse(String(init?.body));
        return { ok: true, status: 200, text: async () => JSON.stringify({ success: true }) };
      }) as unknown as typeof fetch;
      process.env.AGLIT_RUNTIME_SUPERVISOR_PORT = '49118';
      await runTool({
        toolName: 'p1_browser',
        args: { action: 'view', tabId: 77 },
        reason: 'Capture evidence in caller session',
        ...overrides,
      });
      expect(requestUrl).toBe(`http://127.0.0.1:49118/agents/${expectedAgent}/tools/execute`);
      expect(captured?.context).toEqual({ agentId: expectedAgent, sessionId: expectedSession });
      expect(captured?.params.arguments).not.toHaveProperty('assetAgentId');
      expect(captured?.params.arguments).not.toHaveProperty('assetSessionId');
      expect(validateGeneratedToolInput('p1_browser', captured!.params.arguments)).toEqual({
        ok: true,
      });
    }
  );

  it('recovers a deferred child through the declared view_tool_result contract', async () => {
    const requests: Array<{ name: string; arguments: Record<string, unknown> }> = [];
    const completed = { content: [{ type: 'text', text: 'done' }], isError: false };
    global.fetch = jest.fn(async (_url: unknown, init?: RequestInit) => {
      const request = JSON.parse(String(init?.body)).params;
      requests.push(request);
      const result =
        requests.length === 1
          ? { isExecuting: true, executionId: 'deferred-test' }
          : (() => {
              const payload = buildDeferredActionResult({
                status: 'completed',
                toolExecutionId: 'deferred-test',
                toolName: 'p1_browser',
                isExecuting: false,
                isError: false,
                response: completed,
              });
              return {
                content: [{ type: 'text', text: JSON.stringify(payload) }],
                _meta: { result: buildDeferredActionAudit(payload) },
              };
            })();
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ jsonrpc: '2.0', id: 'test', result }),
      };
    }) as unknown as typeof fetch;
    process.env.AGLIT_RUNTIME_SUPERVISOR_PORT = '49118';
    const result = await runTool({
      toolName: 'p1_browser',
      args: { action: 'view', tabId: 77 },
      reason: 'Capture deferred proof',
      timeoutMs: 2000,
    });
    expect(requests).toHaveLength(2);
    expect(requests[1].arguments).toMatchObject({
      action: 'view_tool_result',
      toolExecutionId: 'deferred-test',
    });
    expect(validateGeneratedToolInput('p1_system', requests[1].arguments)).toEqual({ ok: true });
    expect(result).toMatchObject({ data: { result: completed } });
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

  it('preserves a bounded authored preview through compact output', () => {
    const previewPayload = {
      previewMode: 'message',
      text: 'Read Values',
      fields: [{ name: 'url', type: 'link', label: 'Open Sheet', value: 'https://docs.google.com/spreadsheets/d/sheet-1/edit' }],
    };
    const result = finalizeWebToolOutput({
      success: true,
      action: 'get_values',
      url: 'https://docs.google.com/spreadsheets/d/sheet-1/edit',
      previewPayload,
      data: { verbose: 'x'.repeat(6_000) },
    });
    expect((result as any).previewPayload).toEqual(previewPayload);
    expect((result as any).data).toBeUndefined();
  });

  it('omits oversized inline previews while retaining the full output file', () => {
    const result = finalizeWebToolOutput({
      success: true,
      action: 'get_values',
      previewPayload: { previewMode: 'message', text: 'x'.repeat(17_000) },
    });
    expect((result as any).previewPayload).toBeUndefined();
    expect((result as any).outputFile?.absolutePath).toBeTruthy();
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
    expect(result.continuationHint).toBe('Fix the error; retry.');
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
