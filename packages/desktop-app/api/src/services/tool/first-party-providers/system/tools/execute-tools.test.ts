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

  it('injects fallback approval requests so approval-gated child tools can pause correctly', async () => {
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
            parameters: { action: 'navigate', url: 'https://example.com/account' },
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
        ],
      },
      { agentId: 'agent-1', sessionId: 'session-1' } as any
    );

    expect(result.isError).toBe(false);
    expect((result as any)._meta?.result?.errorCount).toBe(1);
    expect((result as any)._meta?.result?.results).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          toolName: 'p1_file',
          dispatched: false,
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
});
