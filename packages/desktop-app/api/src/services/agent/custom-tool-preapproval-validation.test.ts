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
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createDesktopAppTestHarness } from '../../testing/ipc-test-harness';
import type { ProviderTool } from '../tool/tool-provider-types';
import { PausedToolService, type PendingApprovalEntry } from './paused-tool-service';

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

const registerCustomToolAgent = (
  harness: Awaited<ReturnType<typeof createDesktopAppTestHarness>>
) => {
  const agent = (harness.agentManagementService as any).registerEphemeralAgent({
    id: 'session-scope-agent',
    name: 'Session Scope Agent',
    shortDescription: 'Custom-tool agent for executeAgentTool tests',
    systemPrompt: 'You are a test agent.',
    toolIds: ['custom_web_suno'],
    categories: ['Test'],
    toolIdToAgentSpecificToolContext: {
      custom_web_suno: {
        allowedActions: ['generate_song'],
      },
    },
  } as any);
  return agent;
};

describe('AgentManagementService - custom tool pre-approval validation', () => {
  it('does not auto-include legacy live-stream actions for restricted p1_system allowlists', async () => {
    const harness = await createDesktopAppTestHarness();
    const service = harness.agentManagementService as any;

    const resolved = service.resolveAllowedActionsForTool(
      {
        id: 'system-allowlist-agent',
        toolIdToAgentSpecificToolContext: {
          p1_system: {
            allowedActions: ['request_clarification'],
          },
        },
      },
      {
        id: 'p1_system',
        name: 'p1_system',
      } as ProviderTool,
      'p1_system'
    );

    expect(resolved).toEqual(expect.arrayContaining(['request_clarification', 'execute_tools']));
    expect(resolved).not.toEqual(
      expect.arrayContaining(['view_live_streams', 'expand_live_stream'])
    );
  });

  it('wraps missing allowed-action validation as JSON-RPC on HTTP 200', async () => {
    const harness = await createDesktopAppTestHarness();
    const agent = registerCustomToolAgent(harness);

    const myraSunoTool: ProviderTool = {
      id: 'custom_web_suno',
      name: 'custom_web_suno',
      providerId: 'local',
      providerName: 'browser',
      providerType: 'local',
      description: 'Suno web tool',
      inputSchema: {
        type: 'object',
        properties: {
          action: { type: 'string' },
        },
      },
    } as ProviderTool;

    jest.spyOn(harness.toolsProviderService, 'findTool').mockImplementation(async identifier => {
      if (identifier === 'custom_web_suno') {
        return myraSunoTool;
      }
      return undefined;
    });

    const req: any = {
      params: { agentId: agent.id },
      body: {
        id: 'rpc-test-missing-action',
        params: {
          name: 'custom_web_suno',
          arguments: {
            x_aglit_ai_tool_reason: 'Testing missing action handling',
          },
        },
      },
      get: jest.fn().mockReturnValue(undefined),
    };

    const { res, state } = buildMockResponse();
    await harness.agentManagementService.executeAgentTool(req, res);

    expect(state.statusCode).toBe(200);
    expect(state.payload?.jsonrpc).toBe('2.0');
    expect(state.payload?.id).toBe('rpc-test-missing-action');
    expect(state.payload?.error?.message).toContain('Tool action is required for custom_web_suno');
    expect(state.payload?.error?.data?.allowedActions).toContain('generate_song');
  });

  it('wraps tool-access validation as JSON-RPC on HTTP 200', async () => {
    const harness = await createDesktopAppTestHarness();
    const agent = registerCustomToolAgent(harness);

    const datadogTool: ProviderTool = {
      id: 'custom_web_datadog',
      name: 'custom_web_datadog',
      providerId: 'local',
      providerName: 'browser',
      providerType: 'local',
      description: 'Datadog web tool',
      inputSchema: {
        type: 'object',
        properties: {
          action: { type: 'string' },
        },
      },
    } as ProviderTool;

    jest.spyOn(harness.toolsProviderService, 'findTool').mockImplementation(async identifier => {
      if (identifier === 'custom_web_datadog') {
        return datadogTool;
      }
      return undefined;
    });

    const req: any = {
      params: { agentId: agent.id },
      body: {
        id: 'rpc-test-tool-access',
        params: {
          name: 'custom_web_datadog',
          arguments: {
            action: 'open',
            x_aglit_ai_tool_reason: 'Testing access error wrapping',
          },
        },
      },
      get: jest.fn().mockReturnValue(undefined),
    };

    const { res, state } = buildMockResponse();
    await harness.agentManagementService.executeAgentTool(req, res);

    expect(state.statusCode).toBe(200);
    expect(state.payload?.jsonrpc).toBe('2.0');
    expect(state.payload?.id).toBe('rpc-test-tool-access');
    expect(state.payload?.error?.message).toContain(
      `Agent ${agent.id} does not have access to tool: custom_web_datadog`
    );
  });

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

  it('uses the hinted chat agent for permission checks on root-agent routes', async () => {
    const harness = await createDesktopAppTestHarness();
    const agent = registerCustomToolAgent(harness);

    const datadogTool: ProviderTool = {
      id: 'custom_web_datadog',
      name: 'custom_web_datadog',
      providerId: 'local',
      providerName: 'browser',
      providerType: 'local',
      description: 'Datadog web tool',
      inputSchema: {
        type: 'object',
        properties: {
          action: { type: 'string' },
        },
      },
    } as ProviderTool;

    jest.spyOn(harness.toolsProviderService, 'findTool').mockImplementation(async identifier => {
      if (identifier === 'custom_web_datadog') {
        return datadogTool;
      }
      return undefined;
    });

    const req: any = {
      params: { agentId: 'root-agent' },
      body: {
        id: 'rpc-test-root-route-permissions',
        params: {
          name: 'custom_web_datadog',
          context: {
            agentId: agent.id,
          },
          arguments: {
            action: 'open',
            x_aglit_ai_tool_reason: 'Testing hinted-agent permission enforcement',
          },
        },
      },
      get: jest.fn().mockReturnValue(undefined),
    };

    const { res, state } = buildMockResponse();
    await harness.agentManagementService.executeAgentTool(req, res);

    expect(state.statusCode).toBe(200);
    expect(state.payload?.error?.message).toContain(
      `Agent ${agent.id} does not have access to tool: custom_web_datadog`
    );
  });

  it('uses the hinted chat agent for session artifacts and tool context on root-agent routes', async () => {
    const harness = await createDesktopAppTestHarness();
    const agent = registerCustomToolAgent(harness);
    const sessionId = 'root-route-myra-session';
    const executeToolSpy = jest.spyOn(harness.toolsProviderService, 'executeTool');
    const ensureSessionArtifactsSpy = jest.spyOn(
      harness.agentManagementService as any,
      'ensureSessionArtifactsForTool'
    );
    jest
      .spyOn(harness.agentManagementService as any, 'logToolExecution')
      .mockResolvedValue(undefined);
    jest
      .spyOn(harness.agentManagementService as any, 'syncRemoteSnapshotsAfterTool')
      .mockResolvedValue(undefined);
    ensureSessionArtifactsSpy.mockResolvedValue(undefined);
    (harness.agentManagementService as any).storageManager.getFullFilePath = jest.fn(
      (segments: string[]) => path.join('/tmp', ...segments)
    );

    const sunoTool: ProviderTool = {
      id: 'custom_web_suno',
      name: 'custom_web_suno',
      providerId: 'local',
      providerName: 'browser',
      providerType: 'local',
      description: 'Suno web tool',
      inputSchema: {
        type: 'object',
        properties: {
          action: { type: 'string' },
        },
      },
    } as ProviderTool;

    jest.spyOn(harness.toolsProviderService, 'findTool').mockImplementation(async identifier => {
      if (identifier === 'custom_web_suno') {
        return sunoTool;
      }
      return undefined;
    });

    executeToolSpy.mockResolvedValue({
      isError: false,
      content: [{ type: 'text', text: 'ok' }],
    } as any);

    const req: any = {
      params: { agentId: 'root-agent' },
      body: {
        id: 'rpc-test-root-route-session-scope',
        params: {
          name: 'custom_web_suno',
          context: {
            agentId: agent.id,
            sessionId,
          },
          arguments: {
            action: 'generate_song',
            x_aglit_ai_tool_reason: 'Testing hinted-agent session scoping',
          },
        },
      },
      get: jest.fn().mockReturnValue(undefined),
    };

    const { res, state } = buildMockResponse();
    await harness.agentManagementService.executeAgentTool(req, res);
    await new Promise(resolve => setImmediate(resolve));

    expect(state.payload?.error).toBeUndefined();
    expect(state.payload?.result?.isError).toBe(false);
    expect(ensureSessionArtifactsSpy).toHaveBeenCalledWith(
      expect.objectContaining({ id: agent.id }),
      agent.id,
      sessionId,
      expect.stringContaining(path.join('agents', agent.id, 'sessions', sessionId))
    );
    expect(executeToolSpy).toHaveBeenCalledWith(
      'custom_web_suno',
      expect.objectContaining({
        action: 'generate_song',
      }),
      expect.objectContaining({
        agentId: agent.id,
        sessionId,
      })
    );
  });

  it('auto-executes Google News/Yahoo News custom actions in read_only mode', async () => {
    const harness = await createDesktopAppTestHarness();
    const service = harness.agentManagementService as any;
    const p1CustomTool = {
      id: 'p1_custom',
      name: 'p1_custom',
      isReadOnly: ['describe', 'get_schema'],
    } as ProviderTool;
    const mockToolsProvider = {
      findTool: jest.fn().mockImplementation(async (toolName: string) => ({
        id: toolName,
        name: toolName,
        providerType: 'local',
        providerId: 'local',
        inputSchema: { type: 'object', properties: {} },
        isReadOnly: ['search_news', 'latest_news'],
      })),
    };
    const googleArgs: Record<string, unknown> = {
      action: 'invoke',
      x_aglit_tool_name: 'custom_web_google',
      payload: { action: 'search_news', query: 'top stories' },
    };
    const yahooArgs: Record<string, unknown> = {
      action: 'invoke',
      x_aglit_tool_name: 'custom_web_yahoo',
      payload: { action: 'latest_news' },
    };

    await service.validateCustomToolInvocationBeforeApproval(googleArgs, mockToolsProvider);
    await service.validateCustomToolInvocationBeforeApproval(yahooArgs, mockToolsProvider);

    const googleNewsRequiresApproval = service.toolRequiresApproval(
      { id: 'root-agent', toolIdToAgentSpecificToolContext: {} },
      p1CustomTool,
      'p1_custom',
      'read_only',
      googleArgs
    );

    const yahooNewsRequiresApproval = service.toolRequiresApproval(
      { id: 'root-agent', toolIdToAgentSpecificToolContext: {} },
      p1CustomTool,
      'p1_custom',
      'read_only',
      yahooArgs
    );

    expect(googleNewsRequiresApproval).toBe(false);
    expect(yahooNewsRequiresApproval).toBe(false);
  });

  it('still requires approval for non-news custom invoke actions', async () => {
    const harness = await createDesktopAppTestHarness();
    const service = harness.agentManagementService as any;
    const p1CustomTool = {
      id: 'p1_custom',
      name: 'p1_custom',
      isReadOnly: ['describe', 'get_schema'],
    } as ProviderTool;

    const requiresApproval = service.toolRequiresApproval(
      { id: 'root-agent', toolIdToAgentSpecificToolContext: {} },
      p1CustomTool,
      'p1_custom',
      'all',
      {
        action: 'invoke',
        x_aglit_tool_name: 'custom_web_google',
        payload: { action: 'search_maps', query: 'coffee near me' },
      }
    );

    expect(requiresApproval).toBe(true);
  });

  it('never requires approval for p1_avatar speak and p1_todo actions', async () => {
    const harness = await createDesktopAppTestHarness();
    const service = harness.agentManagementService as any;
    const avatarTool = {
      id: 'p1_avatar',
      name: 'p1_avatar',
      isReadOnly: false,
    } as ProviderTool;
    const todoTool = {
      id: 'p1_todo',
      name: 'p1_todo',
      isReadOnly: false,
    } as ProviderTool;

    const speakRequiresApproval = service.toolRequiresApproval(
      { id: 'root-agent', toolIdToAgentSpecificToolContext: {} },
      avatarTool,
      'p1_avatar',
      'all',
      {
        action: 'speak',
        text: 'hello',
      }
    );
    expect(speakRequiresApproval).toBe(false);
    expect(
      service.toolRequiresApproval(
        { id: 'root-agent', toolIdToAgentSpecificToolContext: {} },
        avatarTool,
        'p1_avatar',
        'all',
        {
          action: 'wave',
          text: 'hello',
        }
      )
    ).toBe(true);

    expect(
      service.toolRequiresApproval(
        { id: 'root-agent', toolIdToAgentSpecificToolContext: {} },
        todoTool,
        'p1_todo',
        'all',
        {
          action: 'add',
          items: ['foo'],
        }
      )
    ).toBe(false);
  });

  it('never requires approval for safe p1_system actions (including squashed tool ids)', async () => {
    const harness = await createDesktopAppTestHarness();
    const service = harness.agentManagementService as any;
    const systemTool = {
      id: 'p1_system',
      name: 'p1_system',
      isReadOnly: false,
    } as ProviderTool;
    const agentConfig = { id: 'root-agent', toolIdToAgentSpecificToolContext: {} };

    expect(
      service.toolRequiresApproval(agentConfig, systemTool, 'p1_system', 'all', {
        action: 'request_clarification',
      })
    ).toBe(false);

    expect(
      service.toolRequiresApproval(agentConfig, systemTool, 'p1_system', 'all', {
        action: 'set_chat_title',
        title: 'Refresh Glint Pack',
      })
    ).toBe(false);

    expect(
      service.toolRequiresApproval(agentConfig, systemTool, 'p1_system', 'all', {
        action: 'view_tool_result',
        toolExecutionId: 'tool-123',
        sessionId: 'different-session-123',
      })
    ).toBe(false);

    expect(
      service.toolRequiresApproval(
        agentConfig,
        {
          id: 'p1_system_view_tool_result',
          name: 'p1_system_view_tool_result',
          isReadOnly: false,
        } as ProviderTool,
        'p1_system_view_tool_result',
        'all',
        {
          toolExecutionId: 'tool-456',
          sessionId: 'different-session-456',
        }
      )
    ).toBe(false);

    expect(
      service.toolRequiresApproval(
        agentConfig,
        {
          id: 'p1_system_set_chat_title',
          name: 'p1_system_set_chat_title',
          isReadOnly: false,
        } as ProviderTool,
        'p1_system_set_chat_title',
        'all',
        {
          title: 'Refresh Glint Pack',
        }
      )
    ).toBe(false);

    expect(
      service.toolRequiresApproval(agentConfig, systemTool, 'p1_system', 'all', {
        action: 'view_action_input_schema',
        tool_name: 'custom_web_chatgpt',
        tool_action: 'send_message',
      })
    ).toBe(false);

    expect(
      service.toolRequiresApproval(
        agentConfig,
        {
          id: 'p1_system_view_action_input_schema',
          name: 'p1_system_view_action_input_schema',
          isReadOnly: false,
        } as ProviderTool,
        'p1_system_view_action_input_schema',
        'all',
        {
          tool_name: 'custom_web_chatgpt',
          tool_action: 'send_message',
        }
      )
    ).toBe(false);
  });

  it('never requires approval for p1_custom get_schema', async () => {
    const harness = await createDesktopAppTestHarness();
    const service = harness.agentManagementService as any;
    const p1CustomTool = {
      id: 'p1_custom',
      name: 'p1_custom',
      isReadOnly: ['describe', 'get_schema'],
    } as ProviderTool;

    expect(
      service.toolRequiresApproval(
        { id: 'root-agent', toolIdToAgentSpecificToolContext: {} },
        p1CustomTool,
        'p1_custom',
        'all',
        {
          action: 'get_schema',
          x_aglit_tool_name: 'custom_web_google_sheets',
        }
      )
    ).toBe(false);
  });

  it('never requires approval for p1_custom describe', async () => {
    const harness = await createDesktopAppTestHarness();
    const service = harness.agentManagementService as any;
    const p1CustomTool = {
      id: 'p1_custom',
      name: 'p1_custom',
      isReadOnly: ['describe', 'get_schema'],
    } as ProviderTool;

    expect(
      service.toolRequiresApproval(
        { id: 'root-agent', toolIdToAgentSpecificToolContext: {} },
        p1CustomTool,
        'p1_custom',
        'all',
        {
          action: 'describe',
          search: 'chatgpt',
        }
      )
    ).toBe(false);
  });

  it('never requires approval for execute_tools child p1_custom get_schema', async () => {
    const harness = await createDesktopAppTestHarness();
    const service = harness.agentManagementService as any;

    const requiresApproval = await service.executeToolsChildRequiresApproval({
      agentId: 'root-agent',
      toolName: 'p1_custom',
      args: {
        action: 'get_schema',
        x_aglit_tool_name: 'custom_web_google_sheets',
      },
    });

    expect(requiresApproval).toBe(false);
  });

  it('never requires approval for execute_tools child p1_custom describe', async () => {
    const harness = await createDesktopAppTestHarness();
    const service = harness.agentManagementService as any;

    const requiresApproval = await service.executeToolsChildRequiresApproval({
      agentId: 'root-agent',
      toolName: 'p1_custom',
      args: {
        action: 'describe',
        search: 'chatgpt',
      },
    });

    expect(requiresApproval).toBe(false);
  });

  it('auto-approves session-scoped p1_file read/search actions inside the same session folder', async () => {
    const harness = await createDesktopAppTestHarness();
    const service = harness.agentManagementService as any;
    const sessionId = `session-autoapprove-${Date.now().toString(36)}`;
    const sessionPath = fs.mkdtempSync(path.join('/tmp', 'aglit-session-autoapprove-'));
    const originalStorageManager = service.storageManager;
    service.storageManager = {
      ...(originalStorageManager || {}),
      getFullFilePath: () => sessionPath,
    };
    const inSessionFilePath = path.join(sessionPath, 'notes', 'draft.txt');
    fs.mkdirSync(path.dirname(inSessionFilePath), { recursive: true });
    fs.writeFileSync(inSessionFilePath, 'hello session file', 'utf8');

    expect(
      service.shouldAutoApproveSessionScopedFileRead({
        requestedToolName: 'p1_file',
        args: { action: 'view', file_path: inSessionFilePath },
        agentId: 'root-agent',
        requestSessionId: sessionId,
      })
    ).toBe(true);

    expect(
      service.shouldAutoApproveSessionScopedFileRead({
        requestedToolName: 'p1_file',
        args: { action: 'search_content', pattern: 'hello', path: sessionPath },
        agentId: 'root-agent',
        requestSessionId: sessionId,
      })
    ).toBe(true);

    expect(
      service.shouldAutoApproveSessionScopedFileRead({
        requestedToolName: 'p1_file',
        args: { action: 'search_paths', file_pattern: '*.txt', path: sessionPath },
        agentId: 'root-agent',
        requestSessionId: sessionId,
      })
    ).toBe(true);

    expect(
      service.shouldAutoApproveSessionScopedFileRead({
        requestedToolName: 'p1_file',
        args: { action: 'search', file_pattern: '*.txt', path: path.join(sessionPath, 'missing') },
        agentId: 'root-agent',
        requestSessionId: sessionId,
      })
    ).toBe(true);

    expect(
      service.shouldAutoApproveSessionScopedFileRead({
        requestedToolName: 'p1_file_search',
        args: { pattern: 'hello', path: sessionPath },
        agentId: 'root-agent',
        requestSessionId: sessionId,
      })
    ).toBe(true);

    expect(
      service.shouldAutoApproveSessionScopedFileRead({
        requestedToolName: 'p1_file',
        args: { action: 'write', file_path: inSessionFilePath, content: 'updated' },
        agentId: 'root-agent',
        requestSessionId: sessionId,
      })
    ).toBe(false);
  });

  it('scopes read admission to the authenticated agent when session IDs overlap', async () => {
    const harness = await createDesktopAppTestHarness();
    const service = harness.agentManagementService as any;
    const sessionId = `session-shared-${Date.now().toString(36)}`;
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-shared-session-'));
    const originalStorageManager = service.storageManager;
    service.storageManager = {
      ...originalStorageManager,
      getFullFilePath: (segments: string[]) => path.join(root, ...segments),
    };

    try {
      for (const agentId of ['root-agent', 'other-agent']) {
        const sessionPath = path.join(root, 'agents', agentId, 'sessions', sessionId);
        fs.mkdirSync(sessionPath, { recursive: true });
        fs.writeFileSync(
          path.join(sessionPath, 'session-config.json'),
          JSON.stringify({ agentId })
        );
        fs.writeFileSync(path.join(sessionPath, 'notes.txt'), 'session note');
      }

      const readFile = (agentId: string) =>
        service.shouldAutoApproveSessionScopedFileRead({
          requestedToolName: 'p1_file',
          args: {
            action: 'view',
            file_path: path.join(root, 'agents', agentId, 'sessions', sessionId, 'notes.txt'),
          },
          agentId: 'root-agent',
          requestSessionId: sessionId,
        });

      expect(readFile('root-agent')).toBe(true);
      expect(readFile('other-agent')).toBe(false);
    } finally {
      service.backgroundManager.shutdown();
      service.storageManager = originalStorageManager;
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('does not auto-approve p1_file read/search actions outside the current session folder', async () => {
    const harness = await createDesktopAppTestHarness();
    const service = harness.agentManagementService as any;
    const sessionId = `session-autoapprove-scope-${Date.now().toString(36)}`;
    const sessionPath = fs.mkdtempSync(path.join('/tmp', 'aglit-session-autoapprove-scope-'));
    const originalStorageManager = service.storageManager;
    service.storageManager = {
      ...(originalStorageManager || {}),
      getFullFilePath: () => sessionPath,
    };
    const outsideFilePath = path.join(path.dirname(sessionPath), `outside-${Date.now()}.txt`);
    fs.writeFileSync(outsideFilePath, 'outside session', 'utf8');

    expect(
      service.shouldAutoApproveSessionScopedFileRead({
        requestedToolName: 'p1_file',
        args: { action: 'view', file_path: outsideFilePath },
        agentId: 'root-agent',
        requestSessionId: sessionId,
      })
    ).toBe(false);

    expect(
      service.shouldAutoApproveSessionScopedFileRead({
        requestedToolName: 'p1_file',
        args: {
          action: 'search_content',
          pattern: 'outside',
          path: path.dirname(sessionPath),
        },
        agentId: 'root-agent',
        requestSessionId: sessionId,
      })
    ).toBe(false);

    expect(
      service.shouldAutoApproveSessionScopedFileRead({
        requestedToolName: 'p1_file',
        args: {
          action: 'search',
          file_pattern: '*.txt',
          path: path.join(path.dirname(sessionPath), 'outside-missing'),
        },
        agentId: 'root-agent',
        requestSessionId: sessionId,
      })
    ).toBe(false);

    expect(
      service.shouldAutoApproveSessionScopedFileRead({
        requestedToolName: 'p1_file_search',
        args: {
          pattern: 'outside',
          path: path.dirname(sessionPath),
        },
        agentId: 'root-agent',
        requestSessionId: sessionId,
      })
    ).toBe(false);

    expect(
      service.shouldAutoApproveSessionScopedFileRead({
        requestedToolName: 'p1_file',
        args: { action: 'write', file_path: outsideFilePath, content: 'updated' },
        agentId: 'root-agent',
        requestSessionId: sessionId,
      })
    ).toBe(false);
  });

  it('infers session id from file_path without approving another agent’s read', async () => {
    const harness = await createDesktopAppTestHarness();
    const service = harness.agentManagementService as any;
    const inferredSessionId = `session-infer-${Date.now().toString(36)}`;
    const inferredSessionRoot = fs.mkdtempSync(
      path.join('/tmp', 'aglit-session-autoapprove-infer-')
    );
    const inferredFilePath = path.join(inferredSessionRoot, 'artifacts', 'tool-output.json');
    fs.mkdirSync(path.dirname(inferredFilePath), { recursive: true });
    fs.writeFileSync(inferredFilePath, 'hello inferred session', 'utf8');

    service.storageManager = {
      userDataPath: inferredSessionRoot,
      getFullFilePath: () =>
        path.join('/tmp', 'agents', 'root-agent', 'sessions', inferredSessionId),
    };

    const foreignAgentScopedPath = path.join(
      '/tmp',
      'agents',
      'myra-personalization',
      'sessions',
      inferredSessionId,
      'artifacts',
      'tool-output.json'
    );
    fs.mkdirSync(path.dirname(foreignAgentScopedPath), { recursive: true });
    fs.copyFileSync(inferredFilePath, foreignAgentScopedPath);

    expect(
      service.shouldAutoApproveSessionScopedFileRead({
        requestedToolName: 'p1_file',
        args: { action: 'search_content', file_path: foreignAgentScopedPath, pattern: 'hello' },
        agentId: 'root-agent',
        requestSessionId: undefined,
      })
    ).toBe(false);
  });

  it('requires approval for non-safe p1_system actions in all mode', async () => {
    const harness = await createDesktopAppTestHarness();
    const service = harness.agentManagementService as any;
    const systemTool = {
      id: 'p1_system',
      name: 'p1_system',
      isReadOnly: false,
    } as ProviderTool;
    const agentConfig = { id: 'root-agent', toolIdToAgentSpecificToolContext: {} };

    expect(
      service.toolRequiresApproval(agentConfig, systemTool, 'p1_system', 'all', {
        action: 'stop_session',
      })
    ).toBe(true);
  });

  it('does not require wrapper approval for execute_tools when all children are approval-free', async () => {
    const harness = await createDesktopAppTestHarness();
    const service = harness.agentManagementService as any;
    const systemTool = {
      id: 'p1_system',
      name: 'p1_system',
      isReadOnly: false,
    } as ProviderTool;

    expect(
      service.toolRequiresApproval(
        { id: 'root-agent', toolIdToAgentSpecificToolContext: {} },
        systemTool,
        'p1_system',
        'read_only',
        {
          action: 'execute_tools',
          calls: [
            { name: 'p1_memory', arguments: { action: 'search', query: 'hello' } },
            { name: 'p1_avatar', arguments: { action: 'speak', text: 'hello' } },
          ],
        }
      )
    ).toBe(false);

    expect(
      service.toolRequiresApproval(
        { id: 'root-agent', toolIdToAgentSpecificToolContext: {} },
        systemTool,
        'p1_system',
        'all',
        {
          action: 'execute_tools',
          calls: [
            { name: 'p1_memory', arguments: { action: 'search', query: 'hello' } },
            { name: 'p1_avatar', arguments: { action: 'speak', text: 'hello' } },
          ],
        }
      )
    ).toBe(false);
  });

  it('does not require wrapper approval for execute_tools when child schema preflight would fail', async () => {
    const harness = await createDesktopAppTestHarness();
    const service = harness.agentManagementService as any;
    const systemTool = {
      id: 'p1_system',
      name: 'p1_system',
      isReadOnly: false,
    } as ProviderTool;

    expect(
      service.toolRequiresApproval(
        { id: 'root-agent', toolIdToAgentSpecificToolContext: {} },
        systemTool,
        'p1_system',
        'all',
        {
          action: 'execute_tools',
          calls: [
            {
              name: 'mcp__aglit-myra-personalization__p1_photos',
              arguments: {
                action: 'get_recent_photos',
                limit: 5,
                include_asset_url: true,
                asset_mode: 'file_path',
              },
            },
            {
              name: 'p1_file',
              arguments: { action: 'view', file_path: __filename },
            },
          ],
        }
      )
    ).toBe(false);
  });

  it('does not require execute_tools wrapper approval for session-scoped p1_file search_content', async () => {
    const harness = await createDesktopAppTestHarness();
    const service = harness.agentManagementService as any;
    const systemTool = {
      id: 'p1_system',
      name: 'p1_system',
      isReadOnly: false,
    } as ProviderTool;
    const sessionId = `session-autoapprove-wrapper-${Date.now().toString(36)}`;
    const sessionPath = fs.mkdtempSync(path.join('/tmp', 'aglit-session-autoapprove-wrapper-'));
    const originalStorageManager = service.storageManager;
    service.storageManager = {
      ...(originalStorageManager || {}),
      getFullFilePath: () => sessionPath,
    };

    expect(
      service.toolRequiresApproval(
        { id: 'root-agent', toolIdToAgentSpecificToolContext: {} },
        systemTool,
        'p1_system',
        'all',
        {
          action: 'execute_tools',
          calls: [
            {
              name: 'p1_file',
              arguments: {
                action: 'search_content',
                pattern: 'hello',
                path: sessionPath,
              },
            },
          ],
        },
        {
          agentId: 'root-agent',
          requestSessionId: sessionId,
        }
      )
    ).toBe(false);

    expect(
      service.toolRequiresApproval(
        { id: 'root-agent', toolIdToAgentSpecificToolContext: {} },
        systemTool,
        'p1_system',
        'all',
        {
          action: 'execute_tools',
          calls: [
            {
              name: 'p1_file',
              arguments: {
                action: 'search_content',
                pattern: 'hello',
                path: path.dirname(sessionPath),
              },
            },
          ],
        },
        {
          agentId: 'root-agent',
          requestSessionId: sessionId,
        }
      )
    ).toBe(true);
  });

  it('does not hide execute_tools wrappers from conversation approval flow', async () => {
    const harness = await createDesktopAppTestHarness();
    const service = harness.agentManagementService as any;

    expect(
      service.shouldHideToolExecutionFromConversation(
        {},
        'p1_system',
        { action: 'execute_tools', calls: [] },
        undefined
      )
    ).toBe(false);
  });

  it('requires wrapper approval for execute_tools when any child requires approval', async () => {
    const harness = await createDesktopAppTestHarness();
    const service = harness.agentManagementService as any;
    const systemTool = {
      id: 'p1_system',
      name: 'p1_system',
      isReadOnly: false,
    } as ProviderTool;
    const agentConfig = {
      id: 'root-agent',
      toolIdToAgentSpecificToolContext: {
        p1_file: { requires_approval: true },
      },
    };

    expect(
      service.toolRequiresApproval(agentConfig, systemTool, 'p1_system', 'read_only', {
        action: 'execute_tools',
        calls: [
          { name: 'p1_memory', arguments: { action: 'search', query: 'hello' } },
          { name: 'p1_file', arguments: { action: 'search_paths', file_pattern: 'README.md' } },
        ],
      })
    ).toBe(true);

    expect(
      service.toolRequiresApproval(agentConfig, systemTool, 'p1_system', 'all', {
        action: 'execute_tools',
        calls: [
          { name: 'p1_memory', arguments: { action: 'search', query: 'hello' } },
          { name: 'p1_file', arguments: { action: 'search_paths', file_pattern: 'README.md' } },
        ],
      })
    ).toBe(true);
  });

  it('uses intelligent risk scores before legacy requires_approval overrides', async () => {
    const harness = await createDesktopAppTestHarness();
    const service = harness.agentManagementService as any;
    const fileTool = {
      id: 'p1_file',
      name: 'p1_file',
      isReadOnly: false,
    } as ProviderTool;
    const agentConfig = {
      id: 'root-agent',
      toolIdToAgentSpecificToolContext: {
        p1_file: { requires_approval: true },
      },
    };

    expect(
      service.toolRequiresApproval(agentConfig, fileTool, 'p1_file', 'intelligent', {
        action: 'view',
        file_path: __filename,
        x_aglit_ai_risk_score: 10,
      })
    ).toBe(false);

    expect(
      service.toolRequiresApproval(agentConfig, fileTool, 'p1_file', 'intelligent', {
        action: 'delete',
        file_path: __filename,
        x_aglit_ai_risk_score: 90,
      })
    ).toBe(true);

    expect(
      service.toolRequiresApproval(agentConfig, fileTool, 'p1_file', 'intelligent', {
        action: 'view',
        file_path: __filename,
      })
    ).toBe(false);

    expect(
      service.toolRequiresApproval(agentConfig, fileTool, 'p1_file', 'intelligent', {
        action: 'view',
        file_path: __filename,
        requires_approval: true,
        x_aglit_ai_risk_score: 10,
      })
    ).toBe(false);
  });

  it('uses explicit intelligent risk scores before generic sensitive action-name fallback', async () => {
    const harness = await createDesktopAppTestHarness();
    const service = harness.agentManagementService as any;
    const p1CustomTool = {
      id: 'p1_custom',
      name: 'p1_custom',
      isReadOnly: ['describe', 'get_schema'],
    } as ProviderTool;
    const directCustomWebTool = {
      id: 'custom_web_chatgpt',
      name: 'custom_web_chatgpt',
      isReadOnly: false,
    } as ProviderTool;
    const agentConfig = {
      id: 'root-agent',
      toolIdToAgentSpecificToolContext: {},
    };

    expect(
      service.toolRequiresApproval(
        agentConfig,
        directCustomWebTool,
        'custom_web_chatgpt',
        'intelligent',
        {
          action: 'send_message',
          prompt: 'Create a reference image.',
          x_aglit_ai_risk_score: 45,
        }
      )
    ).toBe(false);

    expect(
      service.toolRequiresApproval(agentConfig, p1CustomTool, 'p1_custom', 'intelligent', {
        action: 'invoke',
        x_aglit_tool_name: 'custom_web_chatgpt',
        payload: {
          action: 'send_message',
          prompt: 'Create a reference image.',
        },
        x_aglit_ai_risk_score: 45,
      })
    ).toBe(false);

    expect(
      service.toolRequiresApproval(agentConfig, p1CustomTool, 'p1_custom', 'intelligent', {
        action: 'invoke',
        x_aglit_tool_name: 'custom_web_chatgpt',
        payload: {
          action: 'send_message',
          prompt: 'Create a reference image.',
        },
      })
    ).toBe(true);
  });

  it('uses custom tool action metadata to avoid intelligent approvals for reversible Google Sheets edits', async () => {
    const harness = await createDesktopAppTestHarness();
    const service = harness.agentManagementService as any;
    const p1CustomTool = {
      id: 'p1_custom',
      name: 'p1_custom',
      isReadOnly: ['describe', 'get_schema'],
    } as ProviderTool;
    const googleSheetsInputSchema = {
      type: 'object',
      required: ['action'],
      properties: {
        action: {
          type: 'string',
          enum: ['create_sheet', 'update_values'],
          x_aglit_ai_action_presentation: {
            create_sheet: {
              actionLabel: 'Create Sheet',
              x_aglit_ai_approval_policy: 'reversible',
            },
            update_values: {
              actionLabel: 'Update Values',
              x_aglit_ai_approval_policy: 'reversible',
            },
          },
        },
      },
    };
    const mockToolsProvider = {
      findTool: jest.fn().mockResolvedValue({
        id: 'custom_web_google_sheets',
        name: 'custom_web_google_sheets',
        providerType: 'local',
        providerId: 'local',
        inputSchema: googleSheetsInputSchema,
        isReadOnly: false,
      }),
    };

    for (const payload of [
      { action: 'create_sheet', body: { properties: { title: 'Approval Policy Test' } } },
      {
        action: 'update_values',
        pathParams: { spreadsheetId: 'sheet-1', range: 'A1:B2' },
        body: { values: [['Name', 'Score']] },
      },
    ]) {
      const args: Record<string, unknown> = {
        action: 'invoke',
        x_aglit_tool_name: 'custom_web_google_sheets',
        payload,
        x_aglit_ai_risk_score: 90,
      };

      await service.validateCustomToolInvocationBeforeApproval(args, mockToolsProvider);

      expect(args.__customToolApprovalPolicy).toBe('reversible');
      expect(
        service.toolRequiresApproval(
          { id: 'root-agent', toolIdToAgentSpecificToolContext: {} },
          p1CustomTool,
          'p1_custom',
          'intelligent',
          args
        )
      ).toBe(false);
    }
  });

  it('uses custom tool action metadata to avoid intelligent approvals for Google login assist setup', async () => {
    const harness = await createDesktopAppTestHarness();
    const service = harness.agentManagementService as any;
    const p1CustomTool = {
      id: 'p1_custom',
      name: 'p1_custom',
      isReadOnly: ['describe', 'get_schema'],
    } as ProviderTool;
    const googleInputSchema = {
      type: 'object',
      required: ['action'],
      properties: {
        action: {
          type: 'string',
          enum: ['google_login_assist', 'click_continue_with_google'],
          x_aglit_ai_action_presentation: {
            google_login_assist: {
              actionLabel: 'Run Google Login Assist',
              x_aglit_ai_approval_policy: 'reversible',
            },
            click_continue_with_google: {
              actionLabel: 'Continue with Google',
              x_aglit_ai_approval_policy: 'reversible',
            },
          },
        },
      },
    };
    const mockToolsProvider = {
      findTool: jest.fn().mockResolvedValue({
        id: 'custom_web_google',
        name: 'custom_web_google',
        providerType: 'local',
        providerId: 'local',
        inputSchema: googleInputSchema,
        isReadOnly: false,
      }),
    };

    for (const payload of [
      { action: 'google_login_assist', continueUrl: 'https://docs.google.com/spreadsheets/u/0/' },
      { action: 'click_continue_with_google', tabId: 'tab-1' },
    ]) {
      const args: Record<string, unknown> = {
        action: 'invoke',
        x_aglit_tool_name: 'custom_web_google',
        payload,
        x_aglit_ai_risk_score: 90,
      };

      await service.validateCustomToolInvocationBeforeApproval(args, mockToolsProvider);

      expect(args.__customToolApprovalPolicy).toBe('reversible');
      expect(
        service.toolRequiresApproval(
          { id: 'root-agent', toolIdToAgentSpecificToolContext: {} },
          p1CustomTool,
          'p1_custom',
          'intelligent',
          args
        )
      ).toBe(false);
    }
  });

  it('keeps sensitive Google Sheets actions approval-gated in intelligent mode', async () => {
    const harness = await createDesktopAppTestHarness();
    const service = harness.agentManagementService as any;
    const p1CustomTool = {
      id: 'p1_custom',
      name: 'p1_custom',
      isReadOnly: ['describe', 'get_schema'],
    } as ProviderTool;
    const googleSheetsInputSchema = {
      type: 'object',
      required: ['action'],
      properties: {
        action: {
          type: 'string',
          enum: ['share_sheet', 'clear_values', 'update_sheet'],
          x_aglit_ai_action_presentation: {
            share_sheet: {
              actionLabel: 'Share Sheet',
              x_aglit_ai_approval_policy: 'sensitive',
            },
            clear_values: {
              actionLabel: 'Clear Values',
              x_aglit_ai_approval_policy: 'sensitive',
            },
            update_sheet: {
              actionLabel: 'Update Sheet',
              x_aglit_ai_approval_policy: 'reversible',
            },
          },
        },
      },
    };
    const mockToolsProvider = {
      findTool: jest.fn().mockResolvedValue({
        id: 'custom_web_google_sheets',
        name: 'custom_web_google_sheets',
        providerType: 'local',
        providerId: 'local',
        inputSchema: googleSheetsInputSchema,
        isReadOnly: false,
      }),
    };

    for (const payload of [
      {
        action: 'share_sheet',
        spreadsheetId: 'sheet-1',
        type: 'user',
        role: 'writer',
        emailAddress: 'editor@example.com',
      },
      {
        action: 'clear_values',
        pathParams: { spreadsheetId: 'sheet-1' },
        body: { ranges: ['A1:B10'] },
      },
      {
        action: 'update_sheet',
        body: { requests: [{ deleteSheet: { sheetId: 123 } }] },
      },
    ]) {
      const args: Record<string, unknown> = {
        action: 'invoke',
        x_aglit_tool_name: 'custom_web_google_sheets',
        payload,
        x_aglit_ai_risk_score: 10,
      };

      await service.validateCustomToolInvocationBeforeApproval(args, mockToolsProvider);

      expect(
        service.toolRequiresApproval(
          { id: 'root-agent', toolIdToAgentSpecificToolContext: {} },
          p1CustomTool,
          'p1_custom',
          'intelligent',
          args
        )
      ).toBe(true);
    }
  });

  it('does not infer legacy execute_tools child shape with top-level child args', async () => {
    const harness = await createDesktopAppTestHarness();
    const service = harness.agentManagementService as any;
    const systemTool = {
      id: 'p1_system',
      name: 'p1_system',
      isReadOnly: false,
    } as ProviderTool;
    const agentConfig = {
      id: 'root-agent',
      toolIdToAgentSpecificToolContext: {
        p1_file: { requires_approval: true },
      },
    };

    expect(
      service.toolRequiresApproval(agentConfig, systemTool, 'p1_system', 'read_only', {
        action: 'execute_tools',
        calls: [
          { name: 'p1_memory', action: 'search', query: 'hello' },
          { name: 'p1_file', action: 'search_paths', file_pattern: 'README.md' },
        ],
      })
    ).toBe(false);
  });

  it('remaps duplicate execute_tools wrapper execution ids to fresh ids', async () => {
    const harness = await createDesktopAppTestHarness();
    const service = harness.agentManagementService as any;

    const sessionPath = fs.mkdtempSync(path.join(process.cwd(), '.tmp-execute-tools-id-'));
    const toolUseDir = path.join(sessionPath, 'tool-use');
    fs.mkdirSync(toolUseDir, { recursive: true });

    const duplicateId = 'duplicate-wrapper-id';
    fs.writeFileSync(
      path.join(toolUseDir, `2026-01-01T00-00-00Z_${duplicateId}.json`),
      JSON.stringify({})
    );

    try {
      const resolved = await service.resolveRequestedToolExecutionId({
        requestedToolExecutionId: duplicateId,
        sessionPath,
        requestSessionId: 'session-1',
        toolName: 'p1_system',
        resolvedToolId: 'p1_system',
        args: {
          action: 'execute_tools',
          calls: [{ name: 'p1_memory', arguments: { action: 'search', query: 'hello' } }],
        },
      });

      expect(typeof resolved).toBe('string');
      expect(resolved).not.toBe(duplicateId);
    } finally {
      fs.rmSync(sessionPath, { recursive: true, force: true });
    }
  });

  it('rejects a duplicate canonical execution id before a non-wrapper tool can run again', async () => {
    const harness = await createDesktopAppTestHarness();
    const service = harness.agentManagementService as any;
    const sessionPath = fs.mkdtempSync(path.join(process.cwd(), '.tmp-canonical-tool-id-'));
    const toolUseDir = path.join(sessionPath, 'tool-use');
    fs.mkdirSync(toolUseDir, { recursive: true });
    const duplicateId = 'canonical-execution-id';
    fs.writeFileSync(
      path.join(toolUseDir, `2026-08-29T10-00-00Z_${duplicateId}.json`),
      JSON.stringify({ metadata: { status: 'completed' } })
    );

    try {
      await expect(
        service.resolveRequestedToolExecutionId({
          requestedToolExecutionId: duplicateId,
          sessionPath,
          requestSessionId: 'session-1',
          toolName: 'p1_terminal',
          resolvedToolId: 'p1_terminal',
          args: { command: 'echo should-not-run' },
        })
      ).rejects.toMatchObject({
        name: 'DuplicateToolExecutionIdError',
        code: 'DUPLICATE_TOOL_EXECUTION_ID',
        toolExecutionId: duplicateId,
      });
    } finally {
      fs.rmSync(sessionPath, { recursive: true, force: true });
    }
  });

  it('normalizes MCP execute_tools child ids for schema action presentation', async () => {
    const harness = await createDesktopAppTestHarness();
    const service = harness.agentManagementService as any;

    const presentation = await service.applySchemaActionPresentation({
      toolName: 'mcp__aglit-myra-personalization__p1_photos',
      args: {
        action: 'get_recent_photos',
      },
      displayName: 'mcp__aglit-myra-personalization__p1_photos',
      resolvedToolId: 'mcp__aglit-myra-personalization__p1_photos',
      appIcon: null,
    });

    expect(presentation.resolvedToolId).toBe('p1_photos');
    expect(presentation.displayName).toBe('Photos');
    expect(presentation.actionLabel).toBe('View Recent Photos');
    expect(presentation.appId).toBe(
      process.platform === 'win32' ? 'Microsoft.Windows.Photos' : 'com.apple.Photos'
    );
  });

  it('applies canonical desktop list_apps presentation from schema metadata', async () => {
    const harness = await createDesktopAppTestHarness();
    const service = harness.agentManagementService as any;

    const presentation = await service.applySchemaActionPresentation({
      toolName: 'p1_desktop',
      args: {
        action: 'list_apps',
      },
      displayName: 'Desktop',
      resolvedToolId: 'p1_desktop',
      appIcon: null,
    });

    expect(presentation.displayName).toBe('Apps');
    expect(presentation.actionLabel).toBe('Get Open Apps');
    expect(presentation.resolvedToolId).toBe('p1_desktop');
    expect(presentation.appIcon).toBe(
      process.platform === 'win32'
        ? '/icons/task-manager-windows.svg'
        : '/icons/activity-monitor-app-macos.svg'
    );
    if (process.platform === 'darwin') {
      expect(presentation.appId).toBe('com.apple.ActivityMonitor');
      expect(presentation.desktopAppleBundleId).toBe('com.apple.ActivityMonitor');
    } else {
      expect(presentation.appId ?? null).toBeNull();
    }
  });

  it('enriches execute_tools MCP child calls with canonical presentation fields', async () => {
    const harness = await createDesktopAppTestHarness();
    const service = harness.agentManagementService as any;

    const enriched = await service.enrichExecuteToolsBatchPreviewArgs({
      agentId: 'root-agent',
      sessionId: 'test-session',
      agentConfig: {
        id: 'root-agent',
        toolIdToAgentSpecificToolContext: {},
      },
      toolApprovalMode: 'read_only',
      args: {
        action: 'execute_tools',
        calls: [
          {
            name: 'mcp__aglit-myra-personalization__p1_photos',
            arguments: {
              action: 'get_recent_photos',
            },
          },
        ],
      },
      includePreview: false,
    });

    const call = Array.isArray(enriched.calls) ? enriched.calls[0] : null;
    expect(call).toBeTruthy();
    expect(call.name).toBe('mcp__aglit-myra-personalization__p1_photos');
    expect(call.displayName).toBe('Photos');
    expect(call.resolvedToolId).toBe('p1_photos');
    expect(call.actionLabel).toBe('View Recent Photos');
    expect(typeof call.requiresApproval).toBe('boolean');
    expect(call.appId).toBe(
      process.platform === 'win32' ? 'Microsoft.Windows.Photos' : 'com.apple.Photos'
    );
  });

  it('enriches execute_tools MCP custom-web child calls with canonical preview metadata', async () => {
    const harness = await createDesktopAppTestHarness();
    const service = harness.agentManagementService as any;

    const mcpChatgptTool = {
      id: 'mcp__aglit-myra-personalization__custom_web_chatgpt',
      name: 'mcp__aglit-myra-personalization__custom_web_chatgpt',
      providerId: 'mcp-3p:aglit-myra-personalization',
      providerName: 'mcp',
      providerType: 'third-party',
      displayName: 'mcp__aglit-myra-personalization__custom_web_chatgpt',
      inputSchema: { type: 'object', properties: { action: { type: 'string' } } },
    } as unknown as ProviderTool;
    const canonicalChatgptTool = {
      id: 'custom_web_chatgpt',
      name: 'custom_web_chatgpt',
      providerId: 'local',
      providerName: 'browser',
      providerType: 'local',
      displayName: 'ChatGPT',
      website: 'chatgpt.com',
      appIcon: 'https://www.google.com/s2/favicons?sz=64&domain_url=https%3A%2F%2Fchatgpt.com',
      inputSchema: { type: 'object', properties: { action: { type: 'string' } } },
    } as unknown as ProviderTool;

    const findToolSpy = jest
      .spyOn(harness.toolsProviderService, 'findTool')
      .mockImplementation(async (identifier: string) => {
        if (identifier === 'mcp__aglit-myra-personalization__custom_web_chatgpt') {
          return mcpChatgptTool;
        }
        if (identifier === 'custom_web_chatgpt') {
          return canonicalChatgptTool;
        }
        return undefined;
      });

    const getToolPreviewSpy = jest
      .spyOn(harness.toolsProviderService, 'getToolPreview')
      .mockImplementation(async (toolId: string) => {
        if (toolId !== 'custom_web_chatgpt') {
          return null;
        }
        return {
          previewPayload: {
            kind: 'custom_tool',
            previewMode: 'message',
            toolName: 'custom_web_chatgpt',
            toolDisplayName: 'ChatGPT',
            action: 'send_message',
            text: 'hello from preview',
          },
        };
      });

    const enriched = await service.enrichExecuteToolsBatchPreviewArgs({
      agentId: 'root-agent',
      sessionId: 'test-session',
      agentConfig: {
        id: 'root-agent',
        toolIdToAgentSpecificToolContext: {},
      },
      toolApprovalMode: 'all',
      args: {
        action: 'execute_tools',
        calls: [
          {
            name: 'mcp__aglit-myra-personalization__custom_web_chatgpt',
            arguments: {
              action: 'send_message',
              prompt: 'Hello world',
            },
          },
        ],
      },
      includePreview: true,
    });

    const call = Array.isArray(enriched.calls) ? enriched.calls[0] : null;
    expect(call).toBeTruthy();
    expect(call.name).toBe('mcp__aglit-myra-personalization__custom_web_chatgpt');
    expect(call.displayName).toBe('ChatGPT');
    expect(call.resolvedToolId).toBe('custom_web_chatgpt');
    expect(call.previewPayload).toBeTruthy();
    expect((call.previewPayload as Record<string, unknown>).toolName).toBe('custom_web_chatgpt');
    expect(getToolPreviewSpy).toHaveBeenCalledWith(
      'custom_web_chatgpt',
      expect.objectContaining({
        action: 'send_message',
        prompt: 'Hello world',
      }),
      'test-session'
    );
    expect(findToolSpy).toHaveBeenCalledWith('custom_web_chatgpt');
  });

  it('enriches MCP provider-prefix execute_tools child calls by resolving the concrete tool id', async () => {
    const harness = await createDesktopAppTestHarness();
    const service = harness.agentManagementService as any;

    const canonicalChatgptTool = {
      id: 'custom_web_chatgpt',
      name: 'custom_web_chatgpt',
      providerId: 'local',
      providerName: 'browser',
      providerType: 'local',
      displayName: 'ChatGPT',
      website: 'chatgpt.com',
      appIcon: 'https://www.google.com/s2/favicons?sz=64&domain_url=https%3A%2F%2Fchatgpt.com',
      inputSchema: { type: 'object', properties: { action: { type: 'string' } } },
    } as unknown as ProviderTool;

    const mcpConcreteTool = {
      id: 'mcp__aglit-importabc123__custom_web_chatgpt',
      name: 'mcp__aglit-importabc123__custom_web_chatgpt',
      providerId: 'mcp-3p:aglit-importabc123',
      providerName: 'mcp',
      providerType: 'third-party',
      displayName: 'ChatGPT',
      inputSchema: {
        type: 'object',
        properties: { action: { type: 'string', const: 'send_message' } },
      },
    } as unknown as ProviderTool;

    const findToolSpy = jest
      .spyOn(harness.toolsProviderService, 'findTool')
      .mockImplementation(async (identifier: string) => {
        if (identifier === 'custom_web_chatgpt') {
          return canonicalChatgptTool;
        }
        return undefined;
      });

    const getAllProviderToolsSpy = jest
      .spyOn(harness.toolsProviderService, 'getAllProviderTools')
      .mockResolvedValue([mcpConcreteTool]);

    const getToolPreviewSpy = jest
      .spyOn(harness.toolsProviderService, 'getToolPreview')
      .mockImplementation(async (toolId: string) => {
        if (toolId !== 'custom_web_chatgpt') {
          return null;
        }
        return {
          previewPayload: {
            kind: 'custom_tool',
            previewMode: 'message',
            toolName: 'custom_web_chatgpt',
            action: 'send_message',
            text: 'hello from preview',
          },
        };
      });

    const enriched = await service.enrichExecuteToolsBatchPreviewArgs({
      agentId: 'root-agent',
      sessionId: 'test-session',
      agentConfig: {
        id: 'root-agent',
        toolIdToAgentSpecificToolContext: {},
      },
      toolApprovalMode: 'all',
      args: {
        action: 'execute_tools',
        calls: [
          {
            name: 'mcp__aglit-importabc123',
            arguments: {
              action: 'send_message',
              prompt: 'Hello world',
            },
          },
        ],
      },
      includePreview: true,
    });

    const call = Array.isArray(enriched.calls) ? enriched.calls[0] : null;
    expect(call).toBeTruthy();
    expect(call.name).toBe('mcp__aglit-importabc123');
    expect(call.displayName).toBe('ChatGPT');
    expect(call.resolvedToolId).toBe('custom_web_chatgpt');
    expect(call.previewPayload).toBeTruthy();
    expect((call.previewPayload as Record<string, unknown>).toolName).toBe('custom_web_chatgpt');
    expect(getAllProviderToolsSpy).toHaveBeenCalledTimes(1);
    expect(getToolPreviewSpy).toHaveBeenCalledWith(
      'custom_web_chatgpt',
      expect.objectContaining({
        action: 'send_message',
        prompt: 'Hello world',
      }),
      'test-session'
    );
    expect(findToolSpy).toHaveBeenCalledWith('custom_web_chatgpt');
  });

  it('hydrates missing execute_tools child previews for MCP-wrapped ChatGPT send_message calls', async () => {
    const harness = await createDesktopAppTestHarness();
    const service = harness.agentManagementService as any;

    const getToolPreviewSpy = jest
      .spyOn(harness.toolsProviderService, 'getToolPreview')
      .mockImplementation(async (toolId: string, args: Record<string, any>) => {
        if (toolId !== 'custom_web_chatgpt') {
          return null;
        }
        return {
          previewPayload: {
            kind: 'custom_tool',
            toolName: 'custom_web_chatgpt',
            action: 'send_message',
            previewMode: 'message',
            message: `Preview for: ${args.prompt}`,
          },
        };
      });

    const hydrated = await service.hydrateMissingExecuteToolsChildPreviews({
      args: {
        action: 'execute_tools',
        calls: [
          {
            name: 'mcp__aglit-myra-personalization__custom_web_chatgpt',
            resolvedToolId: 'custom_web_chatgpt',
            arguments: {
              action: 'send_message',
              prompt: 'Generate a wallpaper from the attached image',
              imageFilePaths: ['/tmp/sample-photo.jpeg'],
            },
          },
        ],
      },
      sessionId: 'test-session',
      toolsProvider: harness.toolsProviderService,
    });

    const call = Array.isArray(hydrated.calls) ? hydrated.calls[0] : null;
    expect(call).toBeTruthy();
    expect(call.previewPayload).toMatchObject({
      action: 'send_message',
      previewMode: 'message',
      message: 'Preview for: Generate a wallpaper from the attached image',
    });
    expect(getToolPreviewSpy).toHaveBeenCalledWith(
      'custom_web_chatgpt',
      expect.objectContaining({
        action: 'send_message',
        prompt: 'Generate a wallpaper from the attached image',
        imageFilePaths: ['/tmp/sample-photo.jpeg'],
      }),
      'test-session'
    );
  });

  it('does not overwrite existing execute_tools child previews when already present', async () => {
    const harness = await createDesktopAppTestHarness();
    const service = harness.agentManagementService as any;

    const getToolPreviewSpy = jest.spyOn(harness.toolsProviderService, 'getToolPreview');
    const existingPreview = {
      kind: 'custom_tool',
      toolName: 'custom_web_chatgpt',
      action: 'send_message',
      previewMode: 'message',
      message: 'Existing preview payload',
    };

    const hydrated = await service.hydrateMissingExecuteToolsChildPreviews({
      args: {
        action: 'execute_tools',
        calls: [
          {
            name: 'mcp__aglit-myra-personalization__custom_web_chatgpt',
            resolvedToolId: 'custom_web_chatgpt',
            arguments: {
              action: 'send_message',
              prompt: 'Do not overwrite',
            },
            previewPayload: existingPreview,
          },
        ],
      },
      sessionId: 'test-session',
      toolsProvider: harness.toolsProviderService,
    });

    const call = Array.isArray(hydrated.calls) ? hydrated.calls[0] : null;
    expect(call).toBeTruthy();
    expect(call.previewPayload).toEqual(existingPreview);
    expect(getToolPreviewSpy).not.toHaveBeenCalled();
  });

  it('requires approval for Google Analytics ask when custom tool is not marked read-only', async () => {
    const harness = await createDesktopAppTestHarness();
    const service = harness.agentManagementService as any;
    const p1CustomTool = {
      id: 'p1_custom',
      name: 'p1_custom',
      isReadOnly: ['describe', 'get_schema'],
    } as ProviderTool;

    const mockToolsProvider = {
      findTool: jest.fn().mockImplementation(async (toolName: string) => ({
        id: toolName,
        name: toolName,
        providerType: 'local',
        providerId: 'local',
        inputSchema: { type: 'object', properties: {} },
      })),
    };

    const analyticsArgs: Record<string, unknown> = {
      action: 'invoke',
      x_aglit_tool_name: 'custom_web_google_analytics',
      payload: { action: 'ask', query: 'How many users yesterday?' },
    };

    await service.validateCustomToolInvocationBeforeApproval(analyticsArgs, mockToolsProvider);

    const requiresApproval = service.toolRequiresApproval(
      { id: 'root-agent', toolIdToAgentSpecificToolContext: {} },
      p1CustomTool,
      'p1_custom',
      'all',
      analyticsArgs
    );

    expect(requiresApproval).toBe(true);
    expect(analyticsArgs.__customToolInvokeReadOnly).toBeUndefined();
  });

  it('keeps stdio custom-tool calls blocked while preserving approval previews', async () => {
    const harness = await createDesktopAppTestHarness();
    const pausedToolService = (harness.agentManagementService as any)
      .toolApprovalService as PausedToolService;
    const registerPendingApprovalSpy = jest.spyOn(pausedToolService, 'registerPendingApproval');
    const waitForApprovalResolutionSpy = jest
      .spyOn(pausedToolService, 'waitForApprovalResolution')
      .mockResolvedValue({ status: 'rejected' });

    const agent = (harness.agentManagementService as any).registerEphemeralAgent({
      id: 'custom-tool-preview-agent',
      name: 'Custom Tool Preview Agent',
      shortDescription: 'Agent for pending preview assertions',
      systemPrompt: 'You are a test agent.',
      toolIds: ['p1_custom', 'custom_web_chatgpt'],
      categories: ['Test'],
      toolIdToAgentSpecificToolContext: {
        custom_web_chatgpt: {
          allowedActions: ['send_message', 'get_history'],
        },
      },
    } as any);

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
          x_aglit_tool_name: { type: 'string' },
          payload: { type: 'object' },
        },
        required: ['action'],
      },
    } as ProviderTool;
    const customChatGptTool: ProviderTool = {
      id: 'custom_web_chatgpt',
      name: 'custom_web_chatgpt',
      displayName: 'ChatGPT',
      providerId: 'local',
      providerName: 'browser',
      providerType: 'local',
      description: 'ChatGPT web tool',
      inputSchema: {
        type: 'object',
        properties: {
          action: { type: 'string' },
          message: { type: 'string' },
        },
        required: ['action'],
      },
    } as ProviderTool;

    jest.spyOn(harness.toolsProviderService, 'findTool').mockImplementation(async identifier => {
      if (identifier === 'p1_custom') {
        return p1CustomTool;
      }
      if (identifier === 'custom_web_chatgpt') {
        return customChatGptTool;
      }
      return undefined;
    });
    jest
      .spyOn(harness.toolsProviderService, 'getToolPreview')
      .mockImplementation(async (_id, args) => {
        const payload =
          args && typeof args.payload === 'object' && args.payload !== null
            ? (args.payload as Record<string, unknown>)
            : {};
        const action = typeof payload.action === 'string' ? payload.action : undefined;
        if (!action) {
          return null;
        }
        if (action === 'send_message') {
          return {
            previewPayload: {
              kind: 'custom_tool',
              action: 'send_message',
              previewMode: 'message',
              message: typeof payload.message === 'string' ? payload.message : '',
              toolDisplayName: 'ChatGPT',
            },
          };
        }
        if (action === 'get_history') {
          return {
            previewPayload: {
              kind: 'custom_tool',
              action: 'get_history',
              previewMode: 'none',
              toolDisplayName: 'ChatGPT',
            },
          };
        }
        return null;
      });

    const runRequest = async (payload: Record<string, unknown>, id: string) => {
      const req: any = {
        params: { agentId: agent.id },
        body: {
          id,
          params: {
            name: 'p1_custom',
            arguments: {
              action: 'invoke',
              x_aglit_tool_name: 'custom_web_chatgpt',
              payload,
              requires_approval: true,
              x_aglit_ai_tool_reason: 'Needs explicit approval in tests',
              x_aglit_ai_approval_request: 'Approve custom tool request for tests.',
            },
          },
          _meta: {
            useDesktopApprovals: true,
            source: 'mcp_stdio',
          },
        },
        get: jest.fn().mockReturnValue(undefined),
      };
      const { res, state } = buildMockResponse();
      await harness.agentManagementService.executeAgentTool(req, res);
      expect(state.statusCode).toBe(200);
    };

    await runRequest(
      {
        action: 'send_message',
        message: 'Send this exact preview text',
      },
      'rpc-custom-preview-send'
    );

    const sendEntry = registerPendingApprovalSpy.mock.calls[0]?.[0] as
      | PendingApprovalEntry
      | undefined;
    expect(sendEntry?.previewPayload).toMatchObject({
      kind: 'custom_tool',
      action: 'send_message',
      previewMode: 'message',
      message: 'Send this exact preview text',
    });

    await runRequest(
      {
        action: 'get_history',
        conversationId: 'thread-abc',
      },
      'rpc-custom-preview-history'
    );

    const historyEntry = registerPendingApprovalSpy.mock.calls[1]?.[0] as
      | PendingApprovalEntry
      | undefined;
    expect(historyEntry?.previewPayload).toMatchObject({
      kind: 'custom_tool',
      action: 'get_history',
      previewMode: 'none',
    });
    expect((historyEntry?.previewPayload as Record<string, unknown> | undefined)?.message).toBe(
      undefined
    );
    expect(waitForApprovalResolutionSpy).toHaveBeenCalledTimes(2);
  });
});
