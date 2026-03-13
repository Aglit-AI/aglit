/// <reference types="jest" />
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { McpStdioResponseSizeLimiter } from './mcp-stdio-response-size';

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
    expect((result.content?.[0] as any)?.text).toContain('Use p1_file action="search_content"');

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

    expect(result).toBe(original);
    expect(fs.existsSync(path.join(tempDir, 'tool-use', 'full-response'))).toBe(false);
  });
});
