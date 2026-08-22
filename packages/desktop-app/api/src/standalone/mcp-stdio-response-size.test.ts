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
    expect(compacted.content?.[0]).toMatchObject({ type: 'text' });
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
