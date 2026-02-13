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

import 'reflect-metadata';

import { createDesktopAppTestHarness } from '../../testing/ipc-test-harness';
import type { ProviderTool } from '../tool/tool-provider-types';
import { PausedToolService } from './paused-tool-service';

jest.setTimeout(20000);

const buildMockResponse = () => {
  const state: { statusCode?: number; payload?: any } = {};
  const res: any = {
    status: jest.fn().mockImplementation((code: number) => {
      state.statusCode = code;
      return res;
    }),
    json: jest.fn().mockImplementation((payload: any) => {
      state.payload = payload;
      return res;
    }),
  };
  return { res, state };
};

describe('AgentManagementService - custom tool pre-approval validation', () => {
  it('returns schema validation error before approval flow when invoke payload is missing required params', async () => {
    const harness = await createDesktopAppTestHarness();
    const pausedToolService = (harness.agentManagementService as any)
      .toolApprovalService as PausedToolService;
    const registerPendingApprovalSpy = jest.spyOn(pausedToolService, 'registerPendingApproval');

    const p1CustomTool: ProviderTool = {
      id: 'p1_custom',
      name: 'p1_custom',
      providerId: 'p1',
      providerName: 'custom',
      providerType: 'first-party',
      description: 'Custom tool router',
      inputSchema: {
        type: 'object',
        properties: {
          action: { type: 'string' },
        },
        required: ['action'],
      },
    } as ProviderTool;

    const targetCustomTool: ProviderTool = {
      id: 'custom_web_chatgpt',
      name: 'custom_web_chatgpt',
      providerId: 'local',
      providerName: 'browser',
      providerType: 'local',
      description: 'ChatGPT web tool',
      inputSchema: {
        type: 'object',
        properties: {
          imagePath: { type: 'string' },
        },
        required: ['imagePath'],
      },
    } as ProviderTool;

    jest.spyOn(harness.toolsProviderService, 'findTool').mockImplementation(async identifier => {
      if (identifier === 'p1_custom') {
        return p1CustomTool;
      }
      if (identifier === 'custom_web_chatgpt') {
        return targetCustomTool;
      }
      return undefined;
    });

    const req: any = {
      params: { agentId: 'root-agent' },
      body: {
        id: 'rpc-test-1',
        params: {
          name: 'p1_custom',
          arguments: {
            action: 'invoke',
            x_aglit_tool_name: 'custom_web_chatgpt',
            payload: {},
            requires_approval: true,
          },
        },
        _meta: {
          useDesktopApprovals: true,
        },
      },
      get: jest.fn().mockReturnValue(undefined),
    };

    const { res, state } = buildMockResponse();
    await harness.agentManagementService.executeAgentTool(req, res);

    expect(state.statusCode).toBe(200);
    expect(registerPendingApprovalSpy).not.toHaveBeenCalled();
    expect(state.payload?.error).toBeUndefined();
    expect(state.payload?.result?.isError).toBe(true);
    const resultText = state.payload?.result?.content?.[0]?.text ?? '';
    expect(resultText).toContain('SCHEMA_VALIDATION_FAILED');
    expect(resultText).toContain('imagePath');
  });

  it('returns missing x_aglit_tool_name before approval flow', async () => {
    const harness = await createDesktopAppTestHarness();
    const pausedToolService = (harness.agentManagementService as any)
      .toolApprovalService as PausedToolService;
    const registerPendingApprovalSpy = jest.spyOn(pausedToolService, 'registerPendingApproval');

    const p1CustomTool: ProviderTool = {
      id: 'p1_custom',
      name: 'p1_custom',
      providerId: 'p1',
      providerName: 'custom',
      providerType: 'first-party',
      description: 'Custom tool router',
      inputSchema: {
        type: 'object',
        properties: {
          action: { type: 'string' },
        },
        required: ['action'],
      },
    } as ProviderTool;

    jest.spyOn(harness.toolsProviderService, 'findTool').mockImplementation(async identifier => {
      if (identifier === 'p1_custom') {
        return p1CustomTool;
      }
      return undefined;
    });

    const req: any = {
      params: { agentId: 'root-agent' },
      body: {
        id: 'rpc-test-2',
        params: {
          name: 'p1_custom',
          arguments: {
            action: 'invoke',
            payload: {},
            requires_approval: true,
          },
        },
        _meta: {
          useDesktopApprovals: true,
        },
      },
      get: jest.fn().mockReturnValue(undefined),
    };

    const { res, state } = buildMockResponse();
    await harness.agentManagementService.executeAgentTool(req, res);

    expect(state.statusCode).toBe(200);
    expect(registerPendingApprovalSpy).not.toHaveBeenCalled();
    expect(state.payload?.error).toBeUndefined();
    expect(state.payload?.result?.isError).toBe(true);
    const resultText = state.payload?.result?.content?.[0]?.text ?? '';
    expect(resultText).toContain('SCHEMA_VALIDATION_FAILED');
    expect(resultText).toContain('x_aglit_tool_name');
    expect(resultText).not.toContain('x_aglit_ai_approval_request');
  });
});
