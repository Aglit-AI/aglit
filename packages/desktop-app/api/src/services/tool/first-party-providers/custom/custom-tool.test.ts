/// <reference types="jest" />

import { CustomTool } from './custom-tool';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

describe('CustomTool describe ranking', () => {
  const mockMetricsService = {
    getAllMetrics: jest.fn().mockResolvedValue([]),
  };

  const buildTool = (customTools: any[]) => {
    const mockLocalToolsProviderService = {
      getCustomTools: jest.fn().mockResolvedValue(customTools),
    };
    return new CustomTool(mockLocalToolsProviderService as any, mockMetricsService as any);
  };

  const parseFirstResult = (result: any) => {
    const first = Array.isArray(result.content) ? result.content[0] : null;
    if (!first || first.type !== 'text' || typeof first.text !== 'string') {
      throw new Error('Expected text result payload');
    }
    return JSON.parse(first.text);
  };

  beforeEach(() => {
    delete process.env.AGLIT_DISABLE_CUSTOM_TOOLS;
    delete process.env.AGLIT_ENABLE_CUSTOM_TOOLS;
    jest.clearAllMocks();
  });

  afterEach(() => {
    delete process.env.AGLIT_DISABLE_CUSTOM_TOOLS;
    delete process.env.AGLIT_ENABLE_CUSTOM_TOOLS;
  });

  it('ignores the legacy disable flag so custom tools stay enabled', async () => {
    process.env.AGLIT_ENABLE_CUSTOM_TOOLS = '0';
    const tool = buildTool([
      {
        id: 'custom_web_google',
        tool: {
          id: 'custom_web_google',
          name: 'Google',
          description: 'Search the web',
          categories: ['Web'],
        },
      },
    ]);

    const result = await tool.execute({ action: 'describe', search: 'google' });
    const payload = parseFirstResult(result);

    expect(result.isError).not.toBe(true);
    expect(payload.tools.map((t: any) => t.id)).toContain('custom_web_google');
  });

  it('fails closed only when the explicit custom tool disable flag is set', async () => {
    process.env.AGLIT_DISABLE_CUSTOM_TOOLS = '1';
    const tool = buildTool([]);

    const result = await tool.execute({ action: 'describe', search: 'google' });
    const first = Array.isArray(result.content) ? result.content[0] : null;

    expect(result.isError).toBe(true);
    expect(first?.type).toBe('text');
    expect(first?.text).toContain('Custom tools are temporarily disabled');
  });

  it('ranks 3D tools from their own metadata without forcing ChatGPT into the workflow', async () => {
    const tool = buildTool([
      {
        id: 'custom_web_chatgpt',
        tool: {
          id: 'custom_web_chatgpt',
          name: 'ChatGPT',
          description: 'General assistant',
          categories: ['Web'],
          sampleUtterances: [{ utterance: 'open chatgpt' }],
        },
      },
      {
        id: 'custom_web_meshy_ai',
        tool: {
          id: 'custom_web_meshy_ai',
          name: 'Meshy',
          description: '3d model generation',
          categories: ['Web', '3D'],
          sampleUtterances: [{ utterance: 'open meshy' }],
        },
      },
      {
        id: 'custom_web_datadog',
        tool: {
          id: 'custom_web_datadog',
          name: 'Datadog',
          description: 'Monitor infrastructure',
          categories: ['Web', 'DevOps'],
          sampleUtterances: [{ utterance: 'check logs' }],
        },
      },
    ]);

    const result = await tool.execute({ action: 'describe', search: '3D', limit: 5 });
    const payload = parseFirstResult(result);
    const ids = payload.tools.map((t: any) => t.id);

    expect(ids[0]).toBe('custom_web_meshy_ai');
    expect(ids).not.toContain('custom_web_chatgpt');
    expect(payload.description).not.toContain('custom_web_chatgpt edit_image first');
  });

  it('prioritizes the matching 3D tool for query-based 3D requests', async () => {
    const tool = buildTool([
      {
        id: 'custom_web_meshy_ai',
        tool: {
          id: 'custom_web_meshy_ai',
          name: 'Meshy',
          description: '3d generation tool',
          categories: ['Web', '3D'],
          sampleUtterances: [{ utterance: 'create 3d model' }],
        },
      },
      {
        id: 'custom_web_chatgpt',
        tool: {
          id: 'custom_web_chatgpt',
          name: 'ChatGPT',
          description: 'General assistant',
          categories: ['Web'],
          sampleUtterances: [{ utterance: 'open chatgpt' }],
        },
      },
    ]);

    const result = await tool.execute({
      action: 'describe',
      query: 'make this three-dimensional for printing',
      limit: 5,
    });
    const payload = parseFirstResult(result);
    const ids = payload.tools.map((t: any) => t.id);

    expect(ids[0]).toBe('custom_web_meshy_ai');
  });

  it('returns the exact nested contract for a selected custom action', async () => {
    const toolDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-action-schema-'));
    try {
      const inputSchema = {
        type: 'object',
        required: ['action', 'body'],
        properties: {
          action: { const: 'custom_web_google_sheets.import_workbook' },
          body: {
            type: 'object',
            required: ['filePath'],
            properties: { filePath: { type: 'string' } },
          },
        },
      };
      fs.writeFileSync(
        path.join(toolDirectory, 'action-schemas.generated.json'),
        JSON.stringify({
          inputSchema: {
            properties: {
              action: {
                x_aglit_ai_action_aliases: {
                  import_workbook: 'custom_web_google_sheets.import_workbook',
                },
              },
            },
          },
          inputSchemasByAction: { 'custom_web_google_sheets.import_workbook': inputSchema },
        })
      );
      const provider = {
        getCustomTool: jest.fn().mockResolvedValue({
          id: 'custom_web_google_sheets',
          tool: {
            name: 'Google Sheets',
            inputSchema: { properties: { action: { type: 'string' } } },
          },
        }),
        getActionToolDirectory: jest.fn().mockReturnValue(toolDirectory),
      };
      const tool = new CustomTool(provider as any, mockMetricsService as any);
      const result = await tool.execute({
        action: 'get_schema',
        x_aglit_tool_name: 'custom_web_google_sheets',
        tool_action: 'import_workbook',
      });
      expect(parseFirstResult(result)).toMatchObject({
        success: true,
        canonicalAction: 'custom_web_google_sheets.import_workbook',
        inputSchema,
      });
    } finally {
      fs.rmSync(toolDirectory, { recursive: true, force: true });
    }
  });

  it('normalizes shorthand invoke action for custom tools', async () => {
    const mockLocalToolsProviderService = {
      getCustomTools: jest.fn().mockResolvedValue([]),
      getCustomTool: jest.fn().mockResolvedValue({
        id: 'custom_web_google_analytics',
        tool: { name: 'Google Analytics' },
      }),
      executeTool: jest.fn().mockResolvedValue({
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              success: true,
              action: 'ask',
              query: 'new users',
            }),
          },
        ],
        isError: false,
      }),
    };
    const tool = new CustomTool(mockLocalToolsProviderService as any, mockMetricsService as any);

    const result = await tool.execute(
      {
        action: 'ask',
        x_aglit_tool_name: 'custom_web_google_analytics',
        payload: { prompt: 'new users in the past 24 hours' },
      },
      { agentId: 'root-agent', sessionId: 'session-1' } as any
    );
    const payload = parseFirstResult(result);

    expect(mockLocalToolsProviderService.executeTool).toHaveBeenCalledWith(
      'custom',
      'custom_web_google_analytics',
      expect.objectContaining({
        action: 'ask',
        prompt: 'new users in the past 24 hours',
      }),
      expect.anything()
    );
    expect(payload.action).toBe('invoke');
    expect(payload.success).toBe(true);
    expect(payload.toolId).toBe('custom_web_google_analytics');
  });

  it('treats success payloads recovered from non-zero exit as successful invokes', async () => {
    const mockLocalToolsProviderService = {
      getCustomTools: jest.fn().mockResolvedValue([]),
      getCustomTool: jest.fn().mockResolvedValue({
        id: 'custom_web_chatgpt',
        tool: { name: 'ChatGPT' },
      }),
      executeTool: jest.fn().mockResolvedValue({
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              success: true,
              downloadedImagePath: '/tmp/chatgpt-edit.png',
            }),
          },
        ],
        isError: false,
        _meta: {
          exitCode: 130,
          recoveredFromNonZeroExit: true,
        },
      }),
    };
    const tool = new CustomTool(mockLocalToolsProviderService as any, mockMetricsService as any);

    const result = await tool.execute(
      {
        action: 'invoke',
        x_aglit_tool_name: 'custom_web_chatgpt',
        payload: { action: 'edit_image' },
      },
      { agentId: 'root-agent', sessionId: 'session-1' } as any
    );
    const payload = parseFirstResult(result);

    expect(payload.action).toBe('invoke');
    expect(payload.success).toBe(true);
    expect(payload.toolId).toBe('custom_web_chatgpt');
    expect(payload.result).toEqual(
      expect.objectContaining({
        success: true,
        downloadedImagePath: '/tmp/chatgpt-edit.png',
      })
    );
    expect(result.isError).toBe(false);
  });

  it('retains asset lists when invoke output is compacted', async () => {
    const attachmentPath = '/tmp/chatgpt-generated-image.png';
    const mockLocalToolsProviderService = {
      getCustomTools: jest.fn().mockResolvedValue([]),
      getCustomTool: jest.fn().mockResolvedValue({
        id: 'custom_web_chatgpt',
        tool: { name: 'ChatGPT' },
      }),
      executeTool: jest.fn().mockResolvedValue({
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              success: true,
              response: 'x'.repeat(20_000),
              tabId: 694851765,
              windowId: '694851740',
              attachments: [attachmentPath],
            }),
          },
        ],
        isError: false,
      }),
    };
    const tool = new CustomTool(mockLocalToolsProviderService as any, mockMetricsService as any);

    const result = await tool.execute({
      action: 'invoke',
      x_aglit_tool_name: 'custom_web_chatgpt',
      payload: { action: 'send_message' },
    });
    const payload = parseFirstResult(result);

    expect(payload.resultTruncated).toBe(true);
    expect(payload.assets).toEqual([attachmentPath]);
    expect(payload.result).toEqual(
      expect.objectContaining({
        tabId: 694851765,
        windowId: '694851740',
        attachments: [attachmentPath],
        assets: [attachmentPath],
      })
    );
    expect(result._meta).toEqual(
      expect.objectContaining({
        tabId: '694851765',
        windowId: '694851740',
      })
    );
  });

  it('keeps tabId before oversized response text in compacted invoke output', async () => {
    const mockLocalToolsProviderService = {
      getCustomTools: jest.fn().mockResolvedValue([]),
      getCustomTool: jest.fn().mockResolvedValue({
        id: 'custom_web_chatgpt',
        tool: { name: 'ChatGPT' },
      }),
      executeTool: jest.fn().mockResolvedValue({
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              success: true,
              response: 'x'.repeat(20_000),
              tabId: 694851765,
              windowId: '694851740',
            }),
          },
        ],
        isError: false,
      }),
    };
    const tool = new CustomTool(mockLocalToolsProviderService as any, mockMetricsService as any);

    const result = await tool.execute({
      action: 'invoke',
      x_aglit_tool_name: 'custom_web_chatgpt',
      payload: { action: 'send_message' },
    });
    const compactText = String((result as any).content?.[0]?.text ?? '');
    const payload = parseFirstResult(result);

    expect(payload.resultTruncated).toBe(true);
    expect(payload.result).toEqual(
      expect.objectContaining({
        tabId: 694851765,
        windowId: '694851740',
      })
    );
    expect(result._meta).toEqual(
      expect.objectContaining({
        tabId: '694851765',
        windowId: '694851740',
      })
    );
    expect(compactText.indexOf('"tabId"')).toBeGreaterThan(-1);
    expect(compactText.indexOf('"tabId"')).toBeLessThan(compactText.indexOf('"response"'));
  });

  it('omits intermediate text when compacting asset-ready image edit results', async () => {
    const attachmentPath = '/tmp/chatgpt-edited-image.png';
    const mockLocalToolsProviderService = {
      getCustomTools: jest.fn().mockResolvedValue([]),
      getCustomTool: jest.fn().mockResolvedValue({
        id: 'custom_web_chatgpt',
        tool: { name: 'ChatGPT' },
      }),
      executeTool: jest.fn().mockResolvedValue({
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              success: true,
              response: 'Here is an intermediate preview while I finish the edit.'.repeat(400),
              attachments: [attachmentPath],
              downloadedImagePath: attachmentPath,
            }),
          },
        ],
        isError: false,
      }),
    };
    const tool = new CustomTool(mockLocalToolsProviderService as any, mockMetricsService as any);

    const result = await tool.execute({
      action: 'invoke',
      x_aglit_tool_name: 'custom_web_chatgpt',
      payload: { action: 'send_message' },
    });
    const payload = parseFirstResult(result);

    expect(payload.resultTruncated).toBe(true);
    expect(payload.assets).toEqual([attachmentPath]);
    expect(payload.result).toEqual(
      expect.objectContaining({
        attachments: [attachmentPath],
        assets: [attachmentPath],
        downloadedImagePath: attachmentPath,
      })
    );
    expect(payload.result.response).toBeUndefined();
  });
});
