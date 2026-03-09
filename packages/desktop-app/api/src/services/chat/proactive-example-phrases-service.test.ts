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

  it('generateForSession returns an empty result when proactive phrase generation is disabled', async () => {
    const { service, systemSettingsService, toolsProviderService } = createService();

    const result = await service.generateForSession({
      agentId: ROOT_AGENT_ID,
      sessionId: 'session-123',
      limit: 4,
    });

    expect(result).toEqual({
      phrases: [],
      generatedAt: expect.any(String),
      contextSummary: {
        applications: 0,
        windows: 0,
        tabs: 0,
        historyEntries: 0,
      },
    });
    expect(systemSettingsService.isProactiveAgentModeEnabled).not.toHaveBeenCalled();
    expect(toolsProviderService.executeTool).not.toHaveBeenCalled();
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

  it('generateWithRetries stops after a generic hidden-provider greeting', async () => {
    const { service } = createService();
    jest.spyOn(service as any, 'createGeneratorAgent').mockResolvedValue({
      id: 'hidden-generator',
      providerSettings: {
        chatProvider: 'claude',
      },
    });
    jest.spyOn(service as any, 'buildPrompt').mockReturnValue('generate phrases');
    const executeToolSpy = jest.spyOn(service as any, 'executeTool').mockResolvedValue({
      content: [
        {
          type: 'text',
          text: "I'm ready to help!",
        },
      ],
      isError: false,
    });

    const phrases = await (service as any).generateWithRetries(
      {
        agentId: ROOT_AGENT_ID,
        sessionId: 'hidden',
        runningApplications: [],
        openWindows: [],
        openTabs: [],
        recentBrowserHistory: [],
        tabContentSnippets: [],
      },
      3
    );

    expect(phrases).toEqual([]);
    expect(executeToolSpy).toHaveBeenCalledTimes(1);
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

  it('buildPrompt includes agent details and explicit purpose-only scope constraints', () => {
    const { service } = createService();
    const prompt = (service as any).buildPrompt(
      {
        agentId: 'calendar-agent',
        sessionId: 'hidden',
        runningApplications: [],
        openWindows: [],
        openTabs: [],
        recentBrowserHistory: [],
        tabContentSnippets: [],
      },
      3,
      0,
      [],
      {
        agentId: 'calendar-agent',
        agentName: 'Calendar Assistant',
        agentDescription: 'Manage events and scheduling workflows in Google Calendar.',
        systemPromptScope: 'Focus on calendar scheduling, event edits, and reminder workflows.',
        purposeHighlights: [
          'Description: Manage events and scheduling workflows in Google Calendar.',
        ],
        purposeTokens: ['calendar', 'events', 'scheduling'],
        purposePhrases: ['google calendar', 'event edits'],
        examplePhraseHints: ['Schedule a project kickoff event in Google Calendar for Friday'],
      }
    );

    expect(prompt).toContain('Target agent scope (hard constraint):');
    expect(prompt).toContain('Agent identity: name="Calendar Assistant", id="calendar-agent"');
    expect(prompt).toContain(
      'Every phrase must align with the target agent purpose and system prompt scope.'
    );
    expect(prompt).toContain('Do not suggest functionality outside the target agent scope');
    expect(prompt).toContain(
      'System prompt scope: Focus on calendar scheduling, event edits, and reminder workflows.'
    );
  });

  it('filterPurposeAlignedPhrases rejects phrases unrelated to agent purpose', () => {
    const { service } = createService();

    const filtered = (service as any).filterPurposeAlignedPhrases(
      [
        'Fix OAuth callback bug in Slack workspace authentication settings',
        'Schedule the project kickoff meeting in Google Calendar for Friday afternoon',
        'Reschedule the onboarding event in Google Calendar and notify attendees',
      ],
      {
        agentId: 'calendar-agent',
        purposeHighlights: [
          'Description: Manage events and scheduling workflows in Google Calendar.',
        ],
        purposeTokens: ['calendar', 'meeting', 'event', 'scheduling'],
        purposePhrases: ['google calendar', 'project kickoff'],
        examplePhraseHints: [],
      }
    );

    expect(filtered).toEqual([
      'Schedule the project kickoff meeting in Google Calendar for Friday afternoon',
      'Reschedule the onboarding event in Google Calendar and notify attendees',
    ]);
  });

  it('deduplicates in-flight proactive generation requests and reuses short-lived cache', async () => {
    const { service } = createService();
    const uncachedSpy = jest.spyOn(service as any, 'generateForSessionUncached').mockResolvedValue({
      phrases: ['Finish OAuth callback fix in API router for Slack login flow'],
      generatedAt: '2026-03-05T10:00:00.000Z',
      contextSummary: {
        applications: 1,
        windows: 1,
        tabs: 1,
        historyEntries: 1,
      },
    });

    const [first, second] = await Promise.all([
      (service as any).generateForSession({
        sessionId: 'session-a',
        agentId: ROOT_AGENT_ID,
        limit: 3,
      }),
      (service as any).generateForSession({
        sessionId: 'session-b',
        agentId: ROOT_AGENT_ID,
        limit: 3,
      }),
    ]);

    expect(first).toEqual(second);
    expect(uncachedSpy).toHaveBeenCalledTimes(1);

    const third = await (service as any).generateForSession({
      sessionId: 'session-c',
      agentId: ROOT_AGENT_ID,
      limit: 3,
    });
    expect(third).toEqual(first);
    expect(uncachedSpy).toHaveBeenCalledTimes(1);
  });
});
