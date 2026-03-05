/// <reference types="jest" />

import { ROOT_AGENT_ID } from '@aglit-ai/types';

let ProactiveExamplePhrasesServiceCtor: typeof import('./proactive-example-phrases-service').ProactiveExamplePhrasesService;

describe('ProactiveExamplePhrasesService', () => {
  beforeAll(async () => {
    if (!(globalThis as { MessagePort?: unknown }).MessagePort) {
      const workerThreads = await import('node:worker_threads');
      (globalThis as { MessagePort?: unknown }).MessagePort = workerThreads.MessagePort;
      (globalThis as { MessageChannel?: unknown }).MessageChannel = workerThreads.MessageChannel;
    }
    if (!(globalThis as { ReadableStream?: unknown }).ReadableStream) {
      const streamWeb = await import('node:stream/web');
      (globalThis as { ReadableStream?: unknown }).ReadableStream = streamWeb.ReadableStream;
    }
    ({ ProactiveExamplePhrasesService: ProactiveExamplePhrasesServiceCtor } =
      await import('./proactive-example-phrases-service'));
  });

  const createService = (overrides?: {
    getAgent?: jest.Mock;
    getSettings?: jest.Mock;
    registerEphemeralAgent?: jest.Mock;
  }) => {
    const toolsProviderService = {
      executeTool: jest.fn(),
    };
    const systemSettingsService = {
      getSettings:
        overrides?.getSettings ??
        jest.fn().mockResolvedValue({
          providerSettings: {
            chatProvider: 'gemini',
            chatModel: 'gemini-2.5-pro',
          },
        }),
      isProactiveAgentModeEnabled: jest.fn().mockResolvedValue(true),
    };
    const agentManagementService = {
      getAgent:
        overrides?.getAgent ??
        jest.fn().mockImplementation(async (agentId: string) => {
          if (agentId === ROOT_AGENT_ID) {
            return {
              id: ROOT_AGENT_ID,
              providerSettings: {
                chatProvider: 'codex',
                chatModel: 'gpt-5',
              },
            };
          }
          return {
            id: agentId,
            providerSettings: {},
          };
        }),
      registerEphemeralAgent:
        overrides?.registerEphemeralAgent ??
        jest.fn().mockResolvedValue({
          id: 'ephemeral-agent',
          providerSettings: { chatProvider: 'gemini' },
        }),
    };
    const chatHistoryService = {
      getConversationById: jest.fn(),
    };

    const service = new ProactiveExamplePhrasesServiceCtor(
      toolsProviderService as any,
      systemSettingsService as any,
      agentManagementService as any,
      chatHistoryService as any
    );

    return {
      service,
      toolsProviderService,
      systemSettingsService,
      agentManagementService,
      chatHistoryService,
    };
  };

  it('resolveProviderSettings falls back to system provider when agent provider is missing', async () => {
    const { service } = createService({
      getAgent: jest.fn().mockResolvedValue({
        id: ROOT_AGENT_ID,
        providerSettings: {},
      }),
      getSettings: jest.fn().mockResolvedValue({
        providerSettings: {
          chatProvider: 'google',
          chatModel: 'gemini-2.5-pro',
        },
      }),
    });

    const providerSettings = await (service as any).resolveProviderSettings(ROOT_AGENT_ID);
    expect(providerSettings).toEqual({
      chatProvider: 'gemini',
      chatModel: 'gemini-2.5-pro',
    });
  });

  it('generateWithHiddenAgent passes provider override to p1_chat send_message', async () => {
    const { service } = createService();

    jest.spyOn(service as any, 'createGeneratorAgent').mockResolvedValue({
      id: 'hidden-generator',
      providerSettings: {
        chatProvider: 'gemini',
      },
    });
    jest.spyOn(service as any, 'buildPrompt').mockReturnValue('generate phrases');
    const executeToolSpy = jest.spyOn(service as any, 'executeTool').mockResolvedValue({
      content: [
        {
          type: 'text',
          text: '{"phrases":["Finish OAuth callback fix in API router for Slack login flow"]}',
        },
      ],
      isError: false,
    });

    const contextPayload = {
      agentId: ROOT_AGENT_ID,
      sessionId: 'hidden',
      runningApplications: [],
      openWindows: [],
      openTabs: [],
      recentBrowserHistory: [],
      tabContentSnippets: [],
    };

    const phrases = await (service as any).generateWithHiddenAgent(contextPayload, 1, 0, [], {
      chatProvider: 'gemini',
    });

    expect(executeToolSpy).toHaveBeenCalledWith(
      'p1_chat',
      expect.objectContaining({
        action: 'send_message',
        agent_id: 'hidden-generator',
        session_id: 'hidden',
        provider: 'gemini',
      }),
      expect.objectContaining({
        agentId: 'hidden-generator',
        sessionId: 'hidden',
      })
    );
    expect(phrases).toEqual(['Finish OAuth callback fix in API router for Slack login flow']);
  });

  it('createGeneratorAgent enforces toolIds=[] and chat-only provider settings', async () => {
    const registerEphemeralAgent = jest.fn().mockResolvedValue({
      id: 'generated-agent',
    });
    const { service } = createService({ registerEphemeralAgent });

    await (service as any).createGeneratorAgent({
      chatProvider: 'codex',
      chatModel: 'gpt-5',
      visionProvider: 'gemini',
      visionModel: 'gemini-2.5-pro',
      customEndpoints: [{ id: 'endpoint-1' }],
    });

    expect(registerEphemeralAgent).toHaveBeenCalledWith(
      expect.objectContaining({
        hidden: true,
        toolIds: [],
        providerSettings: {
          chatProvider: 'codex',
          chatModel: 'gpt-5',
        },
      }),
      expect.objectContaining({
        ttlMs: expect.any(Number),
      })
    );
  });
});
