/// <reference types="jest" />
/** @jest-environment node */

import { ReadableStream } from 'node:stream/web';
import { MessageChannel, MessagePort } from 'node:worker_threads';

if (!(globalThis as any).ReadableStream) {
  (globalThis as any).ReadableStream = ReadableStream;
}
if (!(globalThis as any).MessagePort) {
  (globalThis as any).MessagePort = MessagePort;
}
if (!(globalThis as any).MessageChannel) {
  (globalThis as any).MessageChannel = MessageChannel;
}

import { BaseRouter } from '../../../../../utils/base-router';
import { ExecuteToolsTool } from './execute-tools';

describe('ExecuteToolsTool', () => {
  beforeEach(() => {
    jest.restoreAllMocks();
  });

  it('does not preflight-fail when child arguments include extra metadata fields', async () => {
    const handleApiRequestSpy = jest
      .spyOn(BaseRouter, 'handleApiRequest')
      .mockResolvedValue({ statusCode: 200, body: { result: { isError: false } } } as any);

    const tool = new ExecuteToolsTool();
    const result = await tool.execute(
      {
        calls: [
          {
            name: 'custom_web_chatgpt',
            arguments: {
              action: 'check_login',
              x_aglit_ai_approval_request: 'Can I run this?',
              extra_flag: true,
            },
          },
        ],
      },
      { agentId: 'agent-1', sessionId: 'session-1' } as any
    );

    expect(result.isError).toBe(false);
    expect((result as any)._meta?.result?.status).toBeUndefined();
    expect((result as any)._meta?.result?.mode).toBe('await_results');
    expect(handleApiRequestSpy).toHaveBeenCalledTimes(1);
  });

  it('executes tools in parallel and returns ordered child results by default', async () => {
    const handleApiRequestSpy = jest
      .spyOn(BaseRouter, 'handleApiRequest')
      .mockResolvedValue({ statusCode: 200, body: { result: { isError: false } } } as any);

    const tool = new ExecuteToolsTool();
    const result = await tool.execute(
      {
        calls: [
          {
            name: 'custom_web_chatgpt',
            arguments: { action: 'check_login' },
            callId: 'exec-chatgpt-1',
          },
          {
            name: 'custom_web_grok',
            arguments: { action: 'check_login' },
            callId: 'exec-grok-1',
          },
        ],
      },
      { agentId: 'agent-1', sessionId: 'session-1' } as any
    );

    expect(result.isError).toBe(false);
    expect((result as any)._meta?.result?.mode).toBe('await_results');
    expect((result as any)._meta?.result?.toolExecutionIds).toEqual([
      'exec-chatgpt-1',
      'exec-grok-1',
    ]);
    expect((result as any)._meta?.result?.results).toHaveLength(2);
    expect((result as any)._meta?.result?.successCount).toBe(2);
    expect((result as any)._meta?.result?.failureCount).toBe(0);
    expect((result as any)._meta?.result?.deferredResults).toEqual([]);
    expect((result as any)._meta?.result?.nextStep).toContain('All child results are complete');

    expect(handleApiRequestSpy).toHaveBeenCalledTimes(2);
    const firstCall = handleApiRequestSpy.mock.calls[0]?.[0] as any;
    const secondCall = handleApiRequestSpy.mock.calls[1]?.[0] as any;
    expect(firstCall?.body?._meta?.requestedToolExecutionId).toBe('exec-chatgpt-1');
    expect(secondCall?.body?._meta?.requestedToolExecutionId).toBe('exec-grok-1');
    expect(firstCall?.body?._meta?.executeToolsChildCall).toBe(true);
    expect(secondCall?.body?._meta?.executeToolsChildCall).toBe(true);
  });

  it('propagates MCP stdio source to child executions for soft timeout handling', async () => {
    const handleApiRequestSpy = jest
      .spyOn(BaseRouter, 'handleApiRequest')
      .mockResolvedValue({ statusCode: 200, body: { result: { isError: false } } } as any);

    const tool = new ExecuteToolsTool();
    await tool.execute(
      {
        waitForResults: false,
        calls: [{ name: 'custom_web_chatgpt', arguments: { action: 'check_login' } }],
      },
      { agentId: 'agent-1', sessionId: 'session-1', source: 'mcp_stdio' } as any
    );

    expect(handleApiRequestSpy).toHaveBeenCalledTimes(1);
    const call = handleApiRequestSpy.mock.calls[0]?.[0] as any;
    expect(call?.body?._meta?.source).toBe('mcp_stdio');
    expect(call?.body?._meta?.executeToolsChildCall).toBe(true);
  });

  it('waits for child results when waitForResults=true', async () => {
    const handleApiRequestSpy = jest
      .spyOn(BaseRouter, 'handleApiRequest')
      .mockResolvedValue({ statusCode: 200, body: { result: { isError: false } } } as any);

    const tool = new ExecuteToolsTool();
    const result = await tool.execute(
      {
        waitForResults: true,
        calls: [{ name: 'custom_web_chatgpt', arguments: { action: 'check_login' } }],
      },
      { agentId: 'agent-1', sessionId: 'session-1' } as any
    );

    expect(result.isError).toBe(false);
    expect((result as any)._meta?.result?.mode).toBe('await_results');
    expect((result as any)._meta?.result?.toolExecutionIds).toHaveLength(1);
    expect((result as any)._meta?.result?.successCount).toBe(1);
    expect((result as any)._meta?.result?.failureCount).toBe(0);
    expect(handleApiRequestSpy).toHaveBeenCalledTimes(1);
  });

  it('returns a deferred child result instead of hanging when a child endpoint stalls', async () => {
    const handleApiRequestSpy = jest
      .spyOn(BaseRouter, 'handleApiRequest')
      .mockImplementation(() => new Promise(() => {}) as any);

    const tool = new ExecuteToolsTool();
    const result = await tool.execute(
      {
        waitForResults: true,
        childWaitTimeoutMs: 1000,
        calls: [
          {
            name: 'custom_web_chatgpt',
            arguments: { action: 'check_login' },
            callId: 'stalled-child-1',
          },
        ],
      },
      { agentId: 'agent-1', sessionId: 'session-1' } as any
    );

    const metaResult = (result as any)._meta?.result;
    expect(result.isError).toBe(false);
    expect(metaResult?.mode).toBe('await_results');
    expect(metaResult?.deferredCount).toBe(1);
    expect(metaResult?.deferredResults).toHaveLength(1);
    expect(metaResult?.nextStep).toContain('Only call p1_system wait/view_tool_result');
    expect(metaResult?.results?.[0]).toMatchObject({
      toolExecutionId: 'stalled-child-1',
      isError: false,
      status: 'deferred',
    });
    expect(metaResult?.results?.[0]?.result?._meta).toMatchObject({
      executionId: 'stalled-child-1',
      deferred: true,
      timedOut: true,
      isExecuting: true,
    });
    expect(handleApiRequestSpy).toHaveBeenCalledTimes(1);
  });

  it('supports explicit fire-and-forget when waitForResults=false', async () => {
    const handleApiRequestSpy = jest
      .spyOn(BaseRouter, 'handleApiRequest')
      .mockResolvedValue({ statusCode: 200, body: { result: { isError: false } } } as any);

    const tool = new ExecuteToolsTool();
    const result = await tool.execute(
      {
        waitForResults: false,
        calls: [{ name: 'custom_web_chatgpt', arguments: { action: 'check_login' } }],
      },
      { agentId: 'agent-1', sessionId: 'session-1' } as any
    );

    expect(result.isError).toBe(false);
    expect((result as any)._meta?.result?.mode).toBe('fire_and_forget');
    expect((result as any)._meta?.result?.toolExecutionIds).toHaveLength(1);
    expect((result as any)._meta?.result?.results).toBeUndefined();
    expect(handleApiRequestSpy).toHaveBeenCalledTimes(1);
  });

  it('preserves child tool reason/approval and strips only wrapper shape keys', async () => {
    const handleApiRequestSpy = jest
      .spyOn(BaseRouter, 'handleApiRequest')
      .mockResolvedValue({ statusCode: 200, body: { result: { isError: false } } } as any);

    const tool = new ExecuteToolsTool();
    await tool.execute(
      {
        calls: [
          {
            name: 'p1_browser',
            arguments: {
              action: 'navigate',
              url: 'https://example.com/account',
              x_aglit_ai_tool_reason: 'open settings',
              x_aglit_ai_approval_request: 'Can I open settings?',
              name: 'p1_browser',
            },
          },
        ],
      },
      { agentId: 'agent-1', sessionId: 'session-1' } as any
    );

    expect(handleApiRequestSpy).toHaveBeenCalledTimes(1);
    const call = handleApiRequestSpy.mock.calls[0]?.[0] as any;
    expect(call?.body?.params?.arguments?.action).toBe('navigate');
    expect(call?.body?.params?.arguments?.url).toBe('https://example.com/account');
    expect(call?.body?.params?.arguments?.x_aglit_ai_tool_reason).toBe('open settings');
    expect(call?.body?.params?.arguments?.x_aglit_ai_approval_request).toBe('Can I open settings?');
    expect(call?.body?.params?.arguments?.name).toBeUndefined();
    expect(call?.body?.params?.arguments?.toolName).toBeUndefined();
  });

  it('falls back to parent execute_tools reason when child reason is missing', async () => {
    const handleApiRequestSpy = jest
      .spyOn(BaseRouter, 'handleApiRequest')
      .mockResolvedValue({ statusCode: 200, body: { result: { isError: false } } } as any);

    const tool = new ExecuteToolsTool();
    await tool.execute(
      {
        x_aglit_ai_tool_reason: 'Running parallel repo discovery',
        calls: [
          {
            name: 'p1_file',
            arguments: {
              action: 'search_paths',
              path: '/Users/allen/Projects/aglit-ai',
              file_pattern: 'AGENTS.md',
            },
          },
        ],
      },
      { agentId: 'agent-1', sessionId: 'session-1' } as any
    );

    expect(handleApiRequestSpy).toHaveBeenCalledTimes(1);
    const call = handleApiRequestSpy.mock.calls[0]?.[0] as any;
    expect(call?.body?.params?.arguments?.x_aglit_ai_tool_reason).toBe(
      'Running parallel repo discovery'
    );
  });

  it('preserves child action arguments named toolExecutionId', async () => {
    const handleApiRequestSpy = jest
      .spyOn(BaseRouter, 'handleApiRequest')
      .mockResolvedValue({ statusCode: 200, body: { result: { isError: false } } } as any);

    const tool = new ExecuteToolsTool();
    await tool.execute(
      {
        calls: [
          {
            name: 'p1_system',
            callId: 'dispatch-id-1',
            arguments: {
              action: 'view_tool_result',
              toolExecutionId: 'target-id-1',
            },
          },
        ],
      },
      { agentId: 'agent-1', sessionId: 'session-1' } as any
    );

    expect(handleApiRequestSpy).toHaveBeenCalledTimes(1);
    const call = handleApiRequestSpy.mock.calls[0]?.[0] as any;
    expect(call?.body?._meta?.requestedToolExecutionId).toBe('dispatch-id-1');
    expect(call?.body?.params?.arguments?.action).toBe('view_tool_result');
    expect(call?.body?.params?.arguments?.toolExecutionId).toBe('target-id-1');
  });

  it('fails early when a child call does not match the target tool schema', async () => {
    const handleApiRequestSpy = jest.spyOn(BaseRouter, 'handleApiRequest');

    const tool = new ExecuteToolsTool();
    const result = await tool.execute(
      {
        calls: [
          {
            name: 'p1_file',
            arguments: { action: 'not_a_real_action' },
          },
          {
            name: 'p1_memory',
            arguments: { action: 'search', query: 'release checklist' },
          },
        ],
      },
      { agentId: 'agent-1', sessionId: 'session-1' } as any
    );

    expect(result.isError).toBe(false);
    expect((result as any)._meta?.result?.status).toBe('preflight_failed');
    expect((result as any)._meta?.result?.errorCount).toBe(1);
    expect((result as any)._meta?.result?.results).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          index: 0,
          toolName: 'p1_file',
          error: expect.stringContaining('Input does not match p1_file schema'),
        }),
      ])
    );
    expect(handleApiRequestSpy).not.toHaveBeenCalled();
  });

  it('normalizes invalid enum fields in suggestedCall hints', async () => {
    const handleApiRequestSpy = jest.spyOn(BaseRouter, 'handleApiRequest');

    const tool = new ExecuteToolsTool();
    const result = await tool.execute(
      {
        calls: [
          {
            name: 'p1_photos',
            arguments: {
              action: 'get_recent_photos',
              limit: 5,
              include_asset_url: true,
              asset_mode: 'original',
            },
          },
        ],
      },
      { agentId: 'agent-1', sessionId: 'session-1' } as any
    );

    expect(result.isError).toBe(false);
    expect((result as any)._meta?.result?.status).toBe('preflight_failed');
    expect((result as any)._meta?.result?.results).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          index: 0,
          toolName: 'p1_photos',
          suggestedCall: expect.stringContaining('"asset_mode":"auto"'),
        }),
      ])
    );
    expect(handleApiRequestSpy).not.toHaveBeenCalled();
  });

  it('fails preflight when child action is not in the agent-allowed action subset', async () => {
    const handleApiRequestSpy = jest.spyOn(BaseRouter, 'handleApiRequest');

    const tool = new ExecuteToolsTool();
    tool.setDependencies(undefined, {
      executeToolsChildAllowedActions: jest.fn().mockResolvedValue(['view']),
    } as any);

    const result = await tool.execute(
      {
        calls: [
          {
            name: 'p1_file',
            arguments: { action: 'search_paths', file_pattern: 'AGENTS.md' },
          },
        ],
      },
      { agentId: 'agent-1', sessionId: 'session-1' } as any
    );

    expect(result.isError).toBe(false);
    expect((result as any)._meta?.result?.status).toBe('preflight_failed');
    expect((result as any)._meta?.result?.results).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          index: 0,
          toolName: 'p1_file',
          error: expect.stringContaining('is not allowed'),
          suggestedCall: expect.stringContaining('"name":"p1_file"'),
        }),
      ])
    );
    expect(String((result as any).content?.[0]?.text)).toContain('Example child:');
    expect(handleApiRequestSpy).not.toHaveBeenCalled();
  });

  it('injects agent defaults for p1_memory children before dispatch', async () => {
    const handleApiRequestSpy = jest
      .spyOn(BaseRouter, 'handleApiRequest')
      .mockResolvedValue({ statusCode: 200, body: { result: { isError: false } } } as any);

    const tool = new ExecuteToolsTool();
    await tool.execute(
      {
        calls: [
          {
            name: 'p1_memory',
            arguments: { action: 'search', query: 'test memory lookup' },
          },
        ],
      },
      { agentId: 'agent-1', sessionId: 'session-1' } as any
    );

    expect(handleApiRequestSpy).toHaveBeenCalledTimes(1);
    const call = handleApiRequestSpy.mock.calls[0]?.[0] as any;
    expect(call?.body?.params?.arguments?.agentId).toBe('agent-1');
    expect(call?.body?.params?.arguments?.sessionId).toBeUndefined();
  });

  it('marks child as failed when response metadata indicates agentToolError', async () => {
    jest.spyOn(BaseRouter, 'handleApiRequest').mockResolvedValue({
      statusCode: 200,
      body: {
        result: {
          isError: false,
          _meta: { agentToolError: true, exitCode: 1 },
          content: [{ type: 'text', text: '{"success": false, "error":"blocked"}' }],
        },
      },
    } as any);

    const tool = new ExecuteToolsTool();
    const result = await tool.execute(
      {
        calls: [{ name: 'custom_web_chatgpt', arguments: { action: 'check_login' } }],
      },
      { agentId: 'agent-1', sessionId: 'session-1' } as any
    );

    expect(result.isError).toBe(false);
    expect((result as any)._meta?.result?.failureCount).toBe(1);
    expect((result as any)._meta?.result?.successCount).toBe(0);
    expect((result as any)._meta?.result?.results?.[0]?.status).toBe('failed');
    expect((result as any)._meta?.result?.results?.[0]?.isError).toBe(true);
  });

  it('returns wrapper-level pending_approval when a child needs approval and wrapper is not approved', async () => {
    const handleApiRequestSpy = jest.spyOn(BaseRouter, 'handleApiRequest');
    const tool = new ExecuteToolsTool();
    tool.setDependencies(undefined, {
      executeToolsChildRequiresApproval: jest.fn().mockResolvedValue(true),
    } as any);

    const result = await tool.execute(
      {
        calls: [
          {
            name: 'p1_file',
            arguments: { action: 'view', file_path: 'AGENTS.md' },
          },
        ],
      },
      { agentId: 'agent-1', sessionId: 'session-1' } as any
    );

    expect(result.isError).toBe(false);
    expect((result as any)._meta?.approvalRequired).toBe(true);
    expect((result as any)._meta?.result?.status).toBe('pending_approval');
    expect((result as any)._meta?.result?.pendingApprovalCount).toBe(1);
    expect(handleApiRequestSpy).not.toHaveBeenCalled();
  });

  it('dispatches when wrapper approval context is present even if children are approval-gated', async () => {
    const handleApiRequestSpy = jest
      .spyOn(BaseRouter, 'handleApiRequest')
      .mockResolvedValue({ statusCode: 200, body: { result: { isError: false } } } as any);
    const tool = new ExecuteToolsTool();
    tool.setDependencies(undefined, {
      executeToolsChildRequiresApproval: jest.fn().mockResolvedValue(true),
    } as any);

    const result = await tool.execute(
      {
        calls: [
          {
            name: 'p1_file',
            arguments: { action: 'view', file_path: 'AGENTS.md' },
          },
        ],
      },
      {
        agentId: 'agent-1',
        sessionId: 'session-1',
        toolContext: { executeToolsWrapperApproved: true },
      } as any
    );

    expect(result.isError).toBe(false);
    expect((result as any)._meta?.result?.status).toBeUndefined();
    expect((result as any)._meta?.result?.mode).toBe('await_results');
    expect(handleApiRequestSpy).toHaveBeenCalledTimes(1);
  });

  it('propagates wrapper execution id to child dispatch metadata', async () => {
    const handleApiRequestSpy = jest
      .spyOn(BaseRouter, 'handleApiRequest')
      .mockResolvedValue({ statusCode: 200, body: { result: { isError: false } } } as any);

    const tool = new ExecuteToolsTool();
    await tool.execute(
      {
        calls: [
          {
            name: 'custom_web_chatgpt',
            arguments: { action: 'check_login' },
            callId: 'exec-chatgpt-1',
          },
        ],
      },
      { agentId: 'agent-1', sessionId: 'session-1', id: 'wrapper-exec-1' } as any
    );

    const firstCall = handleApiRequestSpy.mock.calls[0]?.[0] as any;
    expect(firstCall?.body?._meta?.executeToolsChildCall).toBe(true);
    expect(firstCall?.body?._meta?.executeToolsParentExecutionId).toBe('wrapper-exec-1');
  });

  it('generates random child execution ids when omitted and preserves order', async () => {
    jest.spyOn(BaseRouter, 'handleApiRequest').mockResolvedValue({
      statusCode: 200,
      body: { result: { isError: false } },
    } as any);

    const tool = new ExecuteToolsTool();
    const result = await tool.execute(
      {
        calls: [
          { name: 'custom_web_chatgpt', arguments: { action: 'check_login' } },
          { name: 'custom_web_grok', arguments: { action: 'check_login' } },
        ],
      },
      { agentId: 'agent-1', sessionId: 'session-1' } as any
    );

    const toolExecutionIds = (result as any)._meta?.result?.toolExecutionIds as string[];
    expect(Array.isArray(toolExecutionIds)).toBe(true);
    expect(toolExecutionIds).toHaveLength(2);
    expect(toolExecutionIds[0]).toEqual(expect.any(String));
    expect(toolExecutionIds[1]).toEqual(expect.any(String));
    expect(toolExecutionIds[0]).not.toBe(toolExecutionIds[1]);
  });

  it('resolves MCP-prefixed child tool names to registered tool ids during preflight', async () => {
    const handleApiRequestSpy = jest
      .spyOn(BaseRouter, 'handleApiRequest')
      .mockResolvedValue({ statusCode: 200, body: { result: { isError: false } } } as any);

    const tool = new ExecuteToolsTool();
    const findToolSpy = jest
      .spyOn(tool as any, 'findTool')
      .mockImplementation(async (identifier: string) => {
        if (identifier === 'mcp__test-provider__p1_memory' || identifier === 'p1_memory') {
          return {
            id: 'p1_memory',
            name: 'p1_memory',
            providerId: 'test',
            providerName: 'Test',
            providerType: 'test',
          };
        }
        return undefined;
      });

    const result = await tool.execute(
      {
        calls: [
          {
            name: 'mcp__test-provider__p1_memory',
            arguments: { action: 'search', query: 'release checklist' },
          },
        ],
      },
      { agentId: 'agent-1', sessionId: 'session-1' } as any
    );

    expect(result.isError).toBe(false);
    expect(handleApiRequestSpy).toHaveBeenCalledTimes(1);
    const call = handleApiRequestSpy.mock.calls[0]?.[0] as any;
    expect(call?.body?.params?.name).toBe('p1_memory');
    expect(findToolSpy).toHaveBeenCalledWith('mcp__test-provider__p1_memory');
  });

  it('resolves MCP provider-prefix child names to a concrete tool id during preflight', async () => {
    const handleApiRequestSpy = jest
      .spyOn(BaseRouter, 'handleApiRequest')
      .mockResolvedValue({ statusCode: 200, body: { result: { isError: false } } } as any);

    const tool = new ExecuteToolsTool();
    const toolsProviderStub = {
      findTool: jest.fn().mockResolvedValue(undefined),
      getAllProviderTools: jest.fn().mockResolvedValue([
        {
          id: 'mcp__aglit-importabc123__custom_web_chatgpt',
          name: 'mcp__aglit-importabc123__custom_web_chatgpt',
          providerId: 'mcp-3p:aglit-importabc123',
          providerName: 'mcp',
          providerType: 'third-party',
          displayName: 'ChatGPT',
          inputSchema: {
            type: 'object',
            properties: {
              action: { type: 'string', const: 'send_message' },
              prompt: { type: 'string' },
            },
          },
        },
      ]),
    };
    tool.setDependencies(toolsProviderStub as any);

    const result = await tool.execute(
      {
        calls: [
          {
            name: 'mcp__aglit-importabc123',
            arguments: { action: 'send_message', prompt: 'schema probe' },
          },
        ],
      },
      { agentId: 'agent-1', sessionId: 'session-1' } as any
    );

    expect(result.isError).toBe(false);
    expect(handleApiRequestSpy).toHaveBeenCalledTimes(1);
    const call = handleApiRequestSpy.mock.calls[0]?.[0] as any;
    expect(call?.body?.params?.name).toBe('mcp__aglit-importabc123__custom_web_chatgpt');
    expect(toolsProviderStub.getAllProviderTools).toHaveBeenCalledTimes(1);
  });

  it('rejects legacy execute_tools child shape that uses tools/toolName/parameters', async () => {
    const handleApiRequestSpy = jest.spyOn(BaseRouter, 'handleApiRequest');

    const tool = new ExecuteToolsTool();
    const result = await tool.execute(
      {
        tools: [{ toolName: 'custom_web_chatgpt', parameters: { action: 'check_login' } }],
      },
      { agentId: 'agent-1', sessionId: 'session-1' } as any
    );

    expect(result.isError).toBe(true);
    expect(String(result.content?.[0]?.text)).toContain('Legacy execute_tools child array `tools`');
    expect(handleApiRequestSpy).not.toHaveBeenCalled();
  });

  it('ignores extra top-level child fields when required keys are valid', async () => {
    const handleApiRequestSpy = jest
      .spyOn(BaseRouter, 'handleApiRequest')
      .mockResolvedValue({ statusCode: 200, body: { result: { isError: false } } } as any);

    const tool = new ExecuteToolsTool();
    const result = await tool.execute(
      {
        calls: [
          {
            name: 'p1_file',
            arguments: { action: 'view', file_path: 'AGENTS.md' },
            x_aglit_ai_tool_reason: 'read file',
          } as any,
        ],
      },
      { agentId: 'agent-1', sessionId: 'session-1' } as any
    );

    expect(result.isError).toBe(false);
    expect((result as any)._meta?.result?.mode).toBe('await_results');
    expect(handleApiRequestSpy).toHaveBeenCalledTimes(1);
  });

  it('rejects snake_case wait_for_results and requires waitForResults', async () => {
    const handleApiRequestSpy = jest.spyOn(BaseRouter, 'handleApiRequest');

    const tool = new ExecuteToolsTool();
    const result = await tool.execute(
      {
        wait_for_results: false,
        calls: [
          { name: 'p1_file', arguments: { action: 'search_paths', file_pattern: 'AGENTS.md' } },
        ],
      } as any,
      { agentId: 'agent-1', sessionId: 'session-1' } as any
    );

    expect(result.isError).toBe(true);
    expect(String(result.content?.[0]?.text)).toContain('wait_for_results is not supported');
    expect(handleApiRequestSpy).not.toHaveBeenCalled();
  });
});
