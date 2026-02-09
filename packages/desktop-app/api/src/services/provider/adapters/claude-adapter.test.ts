/// <reference types="jest" />

import { ClaudeAdapter } from './claude-adapter';

const createContext = (overrides: Partial<any> = {}) => {
  const context: any = {
    agentId: 'agent-test',
    sessionId: 'session-test',
    sessionPath: '/tmp/session-test',
    toolUseDir: '/tmp/session-test/tool-use',
    conversationLogPath: '/tmp/session-test/conversation.jsonl',
    safeWrite: jest.fn(),
    logAssistantMessage: jest.fn(),
    appendAssistantOutput: jest.fn(),
    getAssistantOutput: () => '',
    requestAbortDueToToolError: jest.fn(),
    verboseLog: jest.fn(),
    runtimeState: {},
    exitSignal: null,
    ...overrides,
  };
  return context;
};

describe('ClaudeAdapter auth error detection', () => {
  it('emits provider_error with status=401 when an auth-expired error is observed', () => {
    const adapter = new ClaudeAdapter();
    const context = createContext();

    adapter.handleInvocationStart?.({ prompt: '' }, context);

    adapter.handleInvocationEvent?.(
      {
        type: 'assistant',
        message: {
          content: [
            {
              type: 'text',
              text: 'API Error: 401 {"type":"error","error":{"type":"authentication_error","message":"OAuth token has expired. Please obtain a new token or refresh your existing token."}} · Please run /login',
            },
          ],
        },
      },
      context
    );

    const result = adapter.handleProcessExit(context);
    expect(result?.providerEvent?.type).toBe('provider_error');
    expect((result?.providerEvent?.details as any)?.status).toBe(401);
    expect(result?.providerEvent?.message).toContain('Claude');
    expect(result?.providerEvent?.message.toLowerCase()).toContain('log in');
  });

  it('does not emit auth provider_error when the process was killed (user stop)', () => {
    const adapter = new ClaudeAdapter();
    const context = createContext({ exitSignal: 'SIGTERM' });

    adapter.handleInvocationStart?.({ prompt: '' }, context);

    adapter.handleInvocationEvent?.(
      {
        type: 'assistant',
        message: { content: [{ type: 'text', text: 'API Error: 401 ... Please run /login' }] },
      },
      context
    );

    const result = adapter.handleProcessExit(context);
    expect(result).toBeUndefined();
  });

  it('does not treat ordinary assistant text mentioning 401 as auth required', () => {
    const adapter = new ClaudeAdapter();
    const context = createContext();

    adapter.handleInvocationStart?.({ prompt: '' }, context);

    adapter.handleInvocationEvent?.(
      {
        type: 'assistant',
        message: {
          content: [
            {
              type: 'text',
              text: 'HTTP 401 means unauthorized; here is what it implies for APIs.',
            },
          ],
        },
      },
      context
    );

    const result = adapter.handleProcessExit(context);
    expect(result).toBeUndefined();
  });

  it('captures auth errors from stderr output', () => {
    const adapter = new ClaudeAdapter();
    const context = createContext();

    adapter.handleInvocationStart?.({ prompt: '' }, context);
    adapter.handleStderrChunk?.(
      {
        raw: 'API Error: 401 ... Please run /login',
        stripped: 'API Error: 401 ... Please run /login',
      },
      context
    );

    const result = adapter.handleProcessExit(context);
    expect(result?.providerEvent?.type).toBe('provider_error');
    expect((result?.providerEvent?.details as any)?.status).toBe(401);
  });
});
