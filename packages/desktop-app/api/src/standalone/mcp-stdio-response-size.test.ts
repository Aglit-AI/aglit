/// <reference types="jest" />
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import sharp from 'sharp';

import {
  compactToolResultForModel,
  materializeLocalImageResourceLinks,
  McpStdioResponseSizeLimiter,
} from './mcp-stdio-response-size';

const getResultContent = (result: unknown): Array<Record<string, unknown>> => {
  const content = (result as { content?: unknown })?.content;
  return Array.isArray(content) ? content : [];
};

describe('compactToolResultForModel', () => {
  it('keeps model routing data and drops UI-only blobs', () => {
    const stdout = 'total 8\n-rw-r--r--  1 admin  staff  100 file.txt\n';
    const frame = { path: '/session-assets/frame.ansi', timestamp: 1, streamId: 'term-1' };
    const apps = [{ name: 'Terminal', appId: 'com.apple.Terminal', windows: [{ id: '1' }] }];
    const compacted = compactToolResultForModel({
      content: [{ type: 'text', text: `**Output**\n\`\`\`\n${stdout}\`\`\`` }],
      isError: false,
      metadata: { giantPreview: 'Y'.repeat(1000) },
      _meta: {
        windowId: 'term-1',
        command: 'ls',
        processStatus: 'idle',
        commandForExecution: 'env PAGER=cat ls',
        displayName: 'Terminal',
        actionLabel: 'Listing files',
        toolReason: 'Listing files',
        result: { windowId: 'term-1', output: stdout, apps, processStatus: 'idle' },
        apps,
        data: { applications: apps, apps, timestamp: 'now' },
        afterFrame: frame,
        latestFrame: frame,
        assetEvent: {
          title: 'Viewed file',
          metadata: { snapshotText: stdout, filePath: '/tmp/file.txt' },
        },
        x_aglit_ai_hint: 'keep-this-hint',
      },
    } as any);

    expect(compacted._meta?.windowId).toBe('term-1');
    expect(compacted._meta?.command).toBe('ls');
    expect(compacted._meta?.processStatus).toBe('idle');
    expect(compacted._meta?.apps).toEqual(apps);
    expect(compacted._meta?.x_aglit_ai_hint).toBe('keep-this-hint');
    expect(compacted._meta?.latestFrame).toEqual(frame);
    expect(compacted._meta?.result).toBeUndefined();
    expect(compacted._meta?.data).toBeUndefined();
    expect(compacted._meta?.assetEvent).toBeUndefined();
    expect(compacted._meta?.afterFrame).toBeUndefined();
    expect(compacted._meta?.commandForExecution).toBeUndefined();
    expect(compacted._meta?.displayName).toBeUndefined();
    expect(compacted._meta?.actionLabel).toBeUndefined();
    expect((compacted as { metadata?: unknown }).metadata).toBeUndefined();
    expect(getResultContent(compacted)[0]).toMatchObject({ type: 'text' });
  });

  it('removes a duplicate business payload without losing text, structured data, or follow-ups', () => {
    const business = {
      employees: [
        {
          employee_id: 'worker',
          device_id: 'device',
          tasks: [{ task_id: 'task', status: 'running' }],
        },
      ],
    };
    const suffix = '\n\n[Tool Execution ID: execution]';
    const input = {
      content: [
        {
          type: 'text',
          text: `Tool execution successful:\n\n${JSON.stringify(business, null, 2)}${suffix}`,
        },
        { type: 'text', text: '[AGENT COORDINATION] Review the existing task.' },
      ],
      isError: false,
      structuredContent: business,
      _meta: {
        result: business,
        executionId: 'execution',
        x_aglit_agent_messages: ['Review the existing task.'],
      },
    };
    const compacted = compactToolResultForModel(input as any);
    expect(compacted._meta?.result).toBeUndefined();
    expect(compacted.structuredContent).toEqual(business);
    expect(getResultContent(compacted)[0]).toEqual({
      type: 'text',
      text: JSON.stringify(business) + suffix,
    });
    expect(getResultContent(compacted)[1]).toEqual(input.content[1]);
    expect(compacted._meta?.x_aglit_agent_messages).toEqual(input._meta.x_aglit_agent_messages);
    expect(JSON.stringify(compacted).length).toBeLessThan(JSON.stringify(input).length);
    expect(input._meta.result).toEqual(business);
  });

  it('retains distinct metadata when structured content is only a partial result', () => {
    const result = compactToolResultForModel({
      content: [{ type: 'text', text: 'Work is still running.' }],
      structuredContent: { task_id: 'task' },
      _meta: { result: { task_id: 'task', pendingExecution: 'poll-this' } },
    } as any);
    expect(result._meta?.result).toEqual({ task_id: 'task', pendingExecution: 'poll-this' });
  });

  it('keeps structured _meta.result when that is the model payload', () => {
    const compacted = compactToolResultForModel({
      content: [{ type: 'text', text: 'OK' }],
      isError: false,
      _meta: {
        result: {
          messages: [{ role: 'user', text: 'hello' }],
        },
      },
    } as any);

    expect(compacted._meta?.result).toEqual({
      messages: [{ role: 'user', text: 'hello' }],
    });
  });

  it('preserves the completed browser outcome, proof, and target without resummarizing', () => {
    const proofUri = '/session-assets/root-agent/session-123/browsers/tab-42/frame.png';
    const result = {
      content: [
        { type: 'text', text: 'Opened browser tab 42.' },
        { type: 'resource_link', name: 'Browser proof', uri: proofUri },
      ],
      isError: false,
      structuredContent: { action: 'open_tab', success: true, target: { tabId: 42 } },
      _meta: { action: 'open_tab', tabId: 42, windowId: 'window-1', appIcon: 'large' },
    };
    const compacted = compactToolResultForModel(result as any, {
      toolId: 'p1_browser',
      action: 'open_tab',
    });
    expect(compacted.content).toEqual(result.content);
    expect(compacted.structuredContent).toEqual(result.structuredContent);
    expect(compacted._meta).toEqual({ action: 'open_tab', tabId: 42, windowId: 'window-1' });
  });

  it('preserves native-host timeout failure even when a tab may have opened', () => {
    const result = {
      content: [
        {
          type: 'text',
          text: 'Failed to create new tab for windowId "694853751": Native host request timeout',
        },
      ],
      isError: true,
      structuredContent: {
        action: 'open_tab',
        success: false,
        target: { sessionId: 'codex-cli-aglit', windowId: '694853751' },
      },
      _meta: {
        action: 'open_tab',
        success: false,
        windowId: '694853751',
        executionId: 'execution-1',
      },
    };
    const compacted = compactToolResultForModel(result as any, {
      toolId: 'p1_browser',
      action: 'open_tab',
    });
    expect(compacted).toEqual(result);
    expect(JSON.stringify(compacted)).not.toContain('Opened browser tab');
  });

  it('preserves deferred browser state and its polling handle', () => {
    const pending = {
      status: 'pending',
      toolExecutionId: 'execution-1',
      toolName: 'p1_browser',
      nextAction: { tool: 'p1_system', action: 'wait', tool_execution_id: 'execution-1' },
    };
    const result = { content: [{ type: 'text', text: JSON.stringify(pending) }], isError: false };
    const compacted = compactToolResultForModel(result as any, {
      toolId: 'p1_browser',
      action: 'open_tab',
    });
    expect(compacted).toEqual(result);
    expect(JSON.parse(String(getResultContent(compacted)[0].text))).toEqual(pending);
  });

  it('restores the explicit execution-layer error bit', () => {
    const result = {
      content: [{ type: 'text', text: 'Native host request timeout' }],
      isError: false,
      _meta: { agentToolError: true, executionId: 'execution-1', windowId: 'window-1' },
    };
    expect(
      compactToolResultForModel(result as any, { toolId: 'p1_browser', action: 'open_tab' })
    ).toEqual({ ...result, isError: true });
  });
});

describe('McpStdioResponseSizeLimiter', () => {
  let limiter: McpStdioResponseSizeLimiter;
  let tempDir: string;

  beforeEach(() => {
    limiter = new McpStdioResponseSizeLimiter();
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-stdio-response-size-'));
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('returns a live managed credential without a contradictory redacted structured field', async () => {
    const credential = {
      success: true,
      website: 'google',
      username: 'allen@aglit.ai',
      password: 'example-managed-secret',
    };
    const result = await limiter.apply(
      {
        content: [{ type: 'text', text: JSON.stringify(credential) }],
        structuredContent: credential,
        isError: false,
        _meta: { sensitive: true, result: credential },
      } as any,
      { toolId: 'p1_passwords', maxToolResponseSize: null }
    );

    expect(getResultContent(result)[0]?.text).toBe(JSON.stringify(credential));
    expect(result.structuredContent).toBeUndefined();
    expect(result._meta?.result).not.toEqual(credential);
  });

  it('truncates oversized stdio results and persists the full payload', async () => {
    const result = await limiter.apply(
      {
        content: [{ type: 'text', text: 'visible text' }],
        isError: false,
        _meta: {
          executionId: 'exec-123',
          action: 'chat_history',
          giantBlob: 'X'.repeat(150_000),
        },
        metadata: {
          giantPreview: 'Y'.repeat(150_000),
        },
      } as any,
      {
        agentId: 'root-agent',
        sessionId: 'session-123',
        sessionPath: tempDir,
        toolId: 'p1_chat',
      }
    );

    expect(Buffer.byteLength(JSON.stringify(result), 'utf8')).toBeLessThanOrEqual(20480);
    expect(result._meta?.x_aglit_ai_tool_response_truncated).toBe(true);
    expect(result._meta?.x_aglit_ai_tool_response_full_path).toContain('full-response');
    expect(getResultContent(result)[0]?.text).toContain('Use p1_file action="search_content"');

    const storedPath = String(result._meta?.x_aglit_ai_tool_response_full_path);
    const stored = JSON.parse(fs.readFileSync(storedPath, 'utf8'));
    expect(stored.executionId).toBe('exec-123');
    expect(stored.toolId).toBe('p1_chat');
    expect(stored.result.metadata.giantPreview).toBe('Y'.repeat(150_000));
  });

  it.each([20480, 2048])(
    'keeps the source execution ID visible after truncation at %s bytes',
    async maxToolResponseSize => {
      const executionId = 'earlier-source-execution';
      const result = await limiter.apply(
        {
          content: [
            {
              type: 'text',
              text: 'Audited output.\n'.repeat(10_000) + `\n\n[Tool Execution ID: ${executionId}]`,
            },
          ],
          isError: false,
          _meta: { executionId },
        } as any,
        { maxToolResponseSize }
      );
      const text = getResultContent(result)
        .filter(item => item.type === 'text')
        .map(item => item.text)
        .join('\n');
      expect(text).toContain(`[Tool Execution ID: ${executionId}]`);
      expect(result._meta?.executionId).toBe(executionId);
      expect(result._meta?.x_aglit_ai_tool_response_truncated).toBe(true);
      expect(Buffer.byteLength(JSON.stringify(result), 'utf8')).toBeLessThanOrEqual(
        maxToolResponseSize
      );
    }
  );

  it('keeps a context execution ID visible when a response has no metadata ID', async () => {
    const result = await limiter.apply(
      { content: [{ type: 'text', text: 'X'.repeat(50_000) }] } as any,
      { executionId: 'context-source-execution', maxToolResponseSize: 20480 }
    );
    expect(getResultContent(result)[0]?.text).toContain(
      '[Tool Execution ID: context-source-execution]'
    );
  });

  it('preserves browser routing ids when truncating oversized navigate results', async () => {
    const result = await limiter.apply(
      {
        content: [
          {
            type: 'text',
            text: 'Navigated to https://example.com/',
          },
        ],
        isError: false,
        structuredContent: {
          action: 'navigate',
          target: { tabId: '694851765', windowId: '694851740', streamId: '694851765' },
        },
        _meta: {
          action: 'navigate',
          tabId: '694851765',
          windowId: '694851740',
          targetTabId: '694851765',
          streamId: '694851765',
          giantBlob: 'X'.repeat(150_000),
        },
      } as any,
      {
        agentId: 'root-agent',
        sessionId: 'session-123',
        sessionPath: tempDir,
        toolId: 'p1_browser',
        action: 'navigate',
      }
    );

    const text = String(getResultContent(result)[0]?.text ?? '');
    expect(text).toContain('tabId=694851765');
    expect(text).toContain('windowId=694851740');
    expect(result._meta?.tabId).toBe('694851765');
    expect(result._meta?.windowId).toBe('694851740');
    expect(result._meta?.targetTabId).toBe('694851765');
    expect(result._meta?.streamId).toBe('694851765');
    expect(
      (result as { structuredContent?: { target?: Record<string, string> } }).structuredContent
        ?.target
    ).toEqual({
      tabId: '694851765',
      targetTabId: '694851765',
      windowId: '694851740',
      streamId: '694851765',
    });
    expect(Buffer.byteLength(JSON.stringify(result), 'utf8')).toBeLessThanOrEqual(20480);
  });

  it('preserves nested custom-tool routing ids when truncating oversized JSON results', async () => {
    const tabId = '694851765';
    const windowId = '694851740';
    const result = await limiter.apply(
      {
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              action: 'invoke',
              success: true,
              toolId: 'custom_web_chatgpt',
              result: {
                success: true,
                response: 'X'.repeat(150_000),
                tabId,
                windowId,
              },
            }),
          },
        ],
        isError: false,
        _meta: {
          action: 'invoke',
          giantBlob: 'Y'.repeat(10_000),
        },
      } as any,
      {
        agentId: 'root-agent',
        sessionId: 'session-123',
        sessionPath: tempDir,
        toolId: 'p1_custom',
        action: 'invoke',
      }
    );

    const text = String(getResultContent(result)[0]?.text ?? '');
    expect(text).toContain(`tabId=${tabId}`);
    expect(text).toContain(`windowId=${windowId}`);
    expect(result._meta?.tabId).toBe(tabId);
    expect(result._meta?.windowId).toBe(windowId);
    expect(Buffer.byteLength(JSON.stringify(result), 'utf8')).toBeLessThanOrEqual(20480);
  });

  it('preserves desktop window and app ids when truncating oversized accessibility results', async () => {
    const result = await limiter.apply(
      {
        content: [
          {
            type: 'text',
            text: 'Accessibility tree for Chrome',
          },
          {
            type: 'text',
            text: JSON.stringify({ nodes: 'X'.repeat(150_000) }),
          },
        ],
        isError: false,
        _meta: {
          action: 'accessibility-tree',
          appId: 'com.google.Chrome',
          windowId: '101',
        },
      } as any,
      {
        agentId: 'root-agent',
        sessionId: 'session-123',
        sessionPath: tempDir,
        toolId: 'p1_desktop',
        action: 'accessibility',
      }
    );

    const text = String(getResultContent(result)[0]?.text ?? '');
    expect(text).toContain('windowId=101');
    expect(text).toContain('appId=com.google.Chrome');
    expect(result._meta?.windowId).toBe('101');
    expect(result._meta?.appId).toBe('com.google.Chrome');
    expect(Buffer.byteLength(JSON.stringify(result), 'utf8')).toBeLessThanOrEqual(20480);
  });

  it('preserves terminal window ids when truncating oversized view results', async () => {
    const result = await limiter.apply(
      {
        content: [{ type: 'text', text: `**Output**\n${'line\n'.repeat(20_000)}` }],
        isError: false,
        _meta: {
          action: 'view',
          windowId: 'term-42',
          sessionId: 'session-123',
        },
      } as any,
      {
        agentId: 'root-agent',
        sessionId: 'session-123',
        sessionPath: tempDir,
        toolId: 'p1_terminal',
        action: 'view',
      }
    );

    const text = String(getResultContent(result)[0]?.text ?? '');
    expect(text).toContain('windowId=term-42');
    expect(result._meta?.windowId).toBe('term-42');
    expect(result._meta?.sessionId).toBe('session-123');
    expect(Buffer.byteLength(JSON.stringify(result), 'utf8')).toBeLessThanOrEqual(20480);
  });

  it('preserves camera stream ids when truncating oversized capture results', async () => {
    const result = await limiter.apply(
      {
        content: [{ type: 'text', text: `Captured frames\n${'frame\n'.repeat(20_000)}` }],
        isError: false,
        _meta: {
          action: 'capture',
          streamId: 'camera-7',
        },
      } as any,
      {
        agentId: 'root-agent',
        sessionId: 'session-123',
        sessionPath: tempDir,
        toolId: 'p1_camera',
        action: 'capture',
      }
    );

    const text = String(getResultContent(result)[0]?.text ?? '');
    expect(text).toContain('streamId=camera-7');
    expect(result._meta?.streamId).toBe('camera-7');
    expect(Buffer.byteLength(JSON.stringify(result), 'utf8')).toBeLessThanOrEqual(20480);
  });

  it('returns the original result when stdio size limiting is disabled', async () => {
    const original = {
      content: [{ type: 'text', text: 'hello' }],
      isError: false,
      _meta: {
        executionId: 'exec-456',
      },
      metadata: {
        giantPreview: 'Z'.repeat(150_000),
      },
    } as any;

    const result = await limiter.apply(original, {
      sessionPath: tempDir,
      maxToolResponseSize: null,
    });

    expect(result.content).toEqual(original.content);
    expect(result._meta).toEqual({ executionId: 'exec-456' });
    expect((result as { metadata?: unknown }).metadata).toBeUndefined();
    expect(fs.existsSync(path.join(tempDir, 'tool-use', 'full-response'))).toBe(false);
  });
});

describe('materializeLocalImageResourceLinks', () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-stdio-local-image-'));
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('converts a local screenshot resource link into MCP image content', async () => {
    const screenshotPath = path.join(tempDir, 'proof.png');
    fs.writeFileSync(screenshotPath, Buffer.from('proof-image'));

    const result = await materializeLocalImageResourceLinks({
      content: [
        { type: 'text', text: `Screenshot: ${screenshotPath}` },
        {
          type: 'resource_link',
          name: 'Screenshot',
          uri: screenshotPath,
          _meta: { 'x-type-subtype': 'image', screenshotPath },
        },
      ],
      isError: false,
    } as any);

    expect(result.content).toHaveLength(2);
    expect(getResultContent(result)[1]).toMatchObject({
      type: 'image',
      data: Buffer.from('proof-image').toString('base64'),
      mimeType: 'image/png',
    });
  });

  it('drops an unresolved local image link without dropping textual proof', async () => {
    const result = await materializeLocalImageResourceLinks({
      content: [
        { type: 'text', text: 'Screenshot unavailable at /missing/proof.png' },
        {
          type: 'resource_link',
          name: 'Screenshot',
          uri: '/missing/proof.png',
          _meta: { 'x-type-subtype': 'image' },
        },
      ],
      isError: false,
    } as any);

    expect(result.content).toEqual([
      { type: 'text', text: 'Screenshot unavailable at /missing/proof.png' },
    ]);
  });

  it('preserves remote image resource links', async () => {
    const remote = {
      type: 'resource_link',
      name: 'Remote image',
      uri: 'https://example.com/proof.png',
      _meta: { 'x-type-subtype': 'image' },
    };
    const result = await materializeLocalImageResourceLinks({
      content: [remote],
      isError: false,
    } as any);

    expect(result.content).toEqual([remote]);
  });

  it('compresses a large screenshot before making it model-visible', async () => {
    const screenshotPath = path.join(tempDir, 'large-proof.png');
    await sharp({
      create: {
        width: 2200,
        height: 1600,
        channels: 4,
        background: { r: 28, g: 90, b: 180, alpha: 1 },
      },
    })
      .png({ compressionLevel: 0 })
      .toFile(screenshotPath);

    const sourceByteLength = fs.statSync(screenshotPath).size;
    const result = await materializeLocalImageResourceLinks({
      content: [
        { type: 'text', text: `Screenshot: ${screenshotPath}` },
        {
          type: 'resource_link',
          name: 'Screenshot',
          uri: screenshotPath,
          _meta: { 'x-type-subtype': 'image', screenshotPath },
        },
      ],
      isError: false,
    } as any);

    const image = getResultContent(result)[1] as any;
    expect(image.type).toBe('image');
    expect(image.mimeType).toBe('image/webp');
    expect(Buffer.from(image.data, 'base64').byteLength).toBeLessThanOrEqual(256 * 1024);
    expect(image._meta.sourceByteLength).toBe(sourceByteLength);
    expect(image._meta.inlineByteLength).toBeLessThan(sourceByteLength);
    expect(image._meta.width).toBeLessThanOrEqual(1280);
    expect(image._meta.height).toBeLessThanOrEqual(1280);
  });

  it('keeps only the newest local screenshot model-visible', async () => {
    const olderPath = path.join(tempDir, 'older.png');
    const newestPath = path.join(tempDir, 'newest.png');
    fs.writeFileSync(olderPath, Buffer.from('older-image'));
    fs.writeFileSync(newestPath, Buffer.from('newest-image'));

    const result = await materializeLocalImageResourceLinks({
      content: [
        {
          type: 'resource_link',
          name: 'Older screenshot',
          uri: olderPath,
          _meta: { 'x-type-subtype': 'image', screenshotPath: olderPath },
        },
        { type: 'text', text: 'Both durable artifact paths remain available in textual proof.' },
        {
          type: 'resource_link',
          name: 'Newest screenshot',
          uri: newestPath,
          _meta: { 'x-type-subtype': 'image', screenshotPath: newestPath },
        },
      ],
      isError: false,
    } as any);

    const content = getResultContent(result);
    expect(content).toHaveLength(2);
    expect(content[0]).toMatchObject({ type: 'text' });
    expect(content[1]).toMatchObject({
      type: 'image',
      data: Buffer.from('newest-image').toString('base64'),
    });
  });
});

describe('barge-in delivery through response cleanup', () => {
  it('retains the exact user message and acknowledgment hint when oversized output is truncated', async () => {
    const message = 'Stop this task and explain why you did not delegate.';
    const hint = 'Acknowledge this user follow-up immediately before continuing tools.';
    const limiter = new McpStdioResponseSizeLimiter();
    const result = await limiter.apply(
      {
        content: [{ type: 'text', text: 'large browser output '.repeat(20000) }],
        structuredContent: { page: 'large browser output '.repeat(20000) },
        _meta: { x_aglit_user_msg: message, x_aglit_ai_hint: hint },
      },
      { maxToolResponseSize: 4096 }
    );
    const visible = JSON.stringify(result.content);
    expect(visible).toContain(message);
    expect(visible).toContain(hint);
    expect(visible).toContain('x_aglit_user_msg');
    expect(result.structuredContent).toBeUndefined();
  });
});
