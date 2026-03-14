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

  it('dispatches tools in fire-and-forget mode by default and returns toolExecutionIds', async () => {
    const handleApiRequestSpy = jest
      .spyOn(BaseRouter, 'handleApiRequest')
      .mockResolvedValue({ statusCode: 200, body: { result: { isError: false } } } as any);

    const tool = new ExecuteToolsTool();
    const result = await tool.execute(
      {
        tools: [
          {
            toolName: 'custom_web_chatgpt',
            parameters: { action: 'check_login' },
            toolExecutionId: 'exec-chatgpt-1',
          },
          {
            toolName: 'custom_web_grok',
            parameters: { action: 'check_login' },
            toolExecutionId: 'exec-grok-1',
          },
        ],
      },
      { agentId: 'agent-1', sessionId: 'session-1' } as any
    );

    expect(result.isError).toBe(false);
    expect((result as any)._meta?.result?.mode).toBe('fire_and_forget');
    expect((result as any)._meta?.result?.dispatchedCount).toBe(2);
    expect((result as any)._meta?.result?.results).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          toolName: 'custom_web_chatgpt',
          dispatched: true,
          toolExecutionId: 'exec-chatgpt-1',
        }),
        expect.objectContaining({
          toolName: 'custom_web_grok',
          dispatched: true,
          toolExecutionId: 'exec-grok-1',
        }),
      ])
    );

    expect(handleApiRequestSpy).toHaveBeenCalledTimes(2);
    const firstCall = handleApiRequestSpy.mock.calls[0]?.[0] as any;
    const secondCall = handleApiRequestSpy.mock.calls[1]?.[0] as any;
    expect(firstCall?.body?._meta?.requestedToolExecutionId).toBe('exec-chatgpt-1');
    expect(secondCall?.body?._meta?.requestedToolExecutionId).toBe('exec-grok-1');
    expect(firstCall?.body?._meta?.useDesktopApprovals).toBe(true);
    expect(secondCall?.body?._meta?.useDesktopApprovals).toBe(true);
  });

  it('supports waitForResults mode for synchronous result collection', async () => {
    jest
      .spyOn(BaseRouter, 'handleApiRequest')
      .mockResolvedValueOnce({
        statusCode: 200,
        body: {
          result: {
            isError: false,
            _meta: { executionId: 'exec-ok-1' },
          },
        },
      } as any)
      .mockResolvedValueOnce({
        statusCode: 403,
        body: { error: { message: 'not allowed' } },
      } as any);

    const tool = new ExecuteToolsTool();
    const result = await tool.execute(
      {
        waitForResults: true,
        tools: [
          { toolName: 'custom_web_chatgpt', parameters: { action: 'check_login' } },
          { toolName: 'custom_web_grok', parameters: { action: 'check_login' } },
        ],
      },
      { agentId: 'agent-1', sessionId: 'session-1' } as any
    );

    expect(result.isError).toBe(false);
    expect((result as any)._meta?.result?.mode).toBe('await_results');
    expect((result as any)._meta?.result?.successCount).toBe(1);
    expect((result as any)._meta?.result?.errorCount).toBe(1);
    expect((result as any)._meta?.result?.results).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ toolName: 'custom_web_chatgpt', success: true }),
        expect.objectContaining({
          toolName: 'custom_web_grok',
          success: false,
          error: 'not allowed',
        }),
      ])
    );
  });

  it('forwards child approval fields from child payload parameters when dispatching child tools', async () => {
    const handleApiRequestSpy = jest
      .spyOn(BaseRouter, 'handleApiRequest')
      .mockResolvedValue({ statusCode: 200, body: { result: { isError: false } } } as any);

    const tool = new ExecuteToolsTool();
    await tool.execute(
      {
        waitForResults: true,
        tools: [
          {
            toolName: 'p1_browser',
            x_aglit_ai_tool_reason: 'open the account settings',
            parameters: {
              action: 'navigate',
              url: 'https://example.com/account',
              x_aglit_ai_approval_request: 'Can I open the account settings?',
            },
          },
        ],
      },
      { agentId: 'agent-1', sessionId: 'session-1' } as any
    );

    expect(handleApiRequestSpy).toHaveBeenCalledTimes(1);
    const call = handleApiRequestSpy.mock.calls[0]?.[0] as any;
    expect(call?.body?._meta?.useDesktopApprovals).toBe(true);
    expect(call?.body?.params?.arguments?.x_aglit_ai_approval_request).toBe(
      'Can I open the account settings?'
    );
    expect(call?.body?.params?.arguments?.x_aglit_approval_request).toBeUndefined();
  });

  it('forwards wrapper approval field to children that omit child approval fields', async () => {
    const handleApiRequestSpy = jest
      .spyOn(BaseRouter, 'handleApiRequest')
      .mockResolvedValue({ statusCode: 200, body: { result: { isError: false } } } as any);

    const tool = new ExecuteToolsTool();
    await tool.execute(
      {
        waitForResults: true,
        x_aglit_ai_approval_request: 'Can I run these parallel lookups?',
        tools: [
          {
            toolName: 'p1_file',
            parameters: {
              action: 'search_paths',
              file_pattern: 'AGENTS.md',
            },
          },
          {
            toolName: 'p1_browser',
            parameters: {
              action: 'navigate',
              url: 'https://example.com',
            },
          },
        ],
      },
      { agentId: 'agent-1', sessionId: 'session-1' } as any
    );

    expect(handleApiRequestSpy).toHaveBeenCalledTimes(2);
    const firstCall = handleApiRequestSpy.mock.calls[0]?.[0] as any;
    const secondCall = handleApiRequestSpy.mock.calls[1]?.[0] as any;
    expect(firstCall?.body?.params?.arguments?.x_aglit_ai_approval_request).toBe(
      'Can I run these parallel lookups?'
    );
    expect(secondCall?.body?.params?.arguments?.x_aglit_ai_approval_request).toBe(
      'Can I run these parallel lookups?'
    );
  });

  it('fails early when a child call does not match the target tool schema', async () => {
    const handleApiRequestSpy = jest.spyOn(BaseRouter, 'handleApiRequest');

    const tool = new ExecuteToolsTool();
    const result = await tool.execute(
      {
        tools: [
          {
            toolName: 'p1_file',
            parameters: { action: 'not_a_real_action' },
          },
          {
            toolName: 'p1_memory',
            parameters: { action: 'search', query: 'release checklist' },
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

  it('propagates approved batch context to child tool dispatches', async () => {
    const handleApiRequestSpy = jest
      .spyOn(BaseRouter, 'handleApiRequest')
      .mockResolvedValue({ statusCode: 200, body: { result: { isError: false } } } as any);

    const tool = new ExecuteToolsTool();
    await tool.execute(
      {
        __executeToolsBatchApproved: true,
        tools: [
          {
            toolName: 'custom_web_chatgpt',
            parameters: { action: 'check_login' },
            toolExecutionId: 'exec-chatgpt-1',
          },
        ],
      },
      { agentId: 'agent-1', sessionId: 'session-1', id: 'wrapper-exec-1' } as any
    );

    const firstCall = handleApiRequestSpy.mock.calls[0]?.[0] as any;
    expect(firstCall?.body?._meta?.executeToolsBatchApproved).toBe(true);
    expect(firstCall?.body?._meta?.executeToolsParentExecutionId).toBe('wrapper-exec-1');
  });

  it('returns wrapper-level pending_approval before dispatching any child tool', async () => {
    const handleApiRequestSpy = jest.spyOn(BaseRouter, 'handleApiRequest');

    const tool = new ExecuteToolsTool();
    tool.setDependencies(
      {
        findTool: jest.fn().mockImplementation(async (toolName: string) => ({
          id: toolName,
          name: toolName,
          displayName: toolName === 'p1_photos' ? 'Photos' : 'Memory',
          providerId: 'test-provider',
          providerName: 'Test Provider',
          providerType: 'test',
        })),
      } as any,
      {
        getAgent: jest.fn().mockResolvedValue({ id: 'agent-1', toolIdToAgentSpecificToolContext: {} }),
        toolRequiresApproval: jest
          .fn()
          .mockImplementation((_agentConfig: unknown, _tool: unknown, requestedToolName: string) => {
            return requestedToolName === 'p1_photos';
          }),
        getToolOperation: jest.fn().mockImplementation((args?: Record<string, unknown>) => {
          return typeof args?.action === 'string' ? args.action : null;
        }),
        isNeverApprovalToolAction: jest.fn().mockReturnValue(false),
        systemSettingsService: {
          getToolApprovalMode: jest.fn().mockResolvedValue('read_only'),
        },
      } as any
    );

    const result = await tool.execute(
      {
        waitForResults: true,
        tools: [
          {
            toolName: 'p1_memory',
            parameters: { action: 'search', query: 'vacation' },
          },
          {
            toolName: 'p1_photos',
            parameters: { action: 'get_recent_photos' },
          },
        ],
      },
      { agentId: 'agent-1', sessionId: 'session-1' } as any
    );

    expect(result.isError).toBe(false);
    expect((result as any)._meta?.approvalRequired).toBe(true);
    expect((result as any)._meta?.result?.status).toBe('pending_approval');
    expect((result as any)._meta?.result?.blockingTools).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          index: 1,
          toolName: 'p1_photos',
          displayName: 'Photos',
        }),
      ])
    );
    expect(handleApiRequestSpy).not.toHaveBeenCalled();
  });
});
