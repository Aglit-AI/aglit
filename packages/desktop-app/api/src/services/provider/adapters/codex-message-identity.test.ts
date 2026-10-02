import { CodexAdapter } from './codex-adapter';
import { providerMessageType } from '../../chat/provider-message-type';

jest.mock('./provider-read-tool-mirror', () => ({ mirrorProviderReadTool: jest.fn() }));
jest.mock('./provider-native-search-mirror', () => ({ mirrorProviderNativeSearch: jest.fn() }));

describe('Codex persisted and live message identity', () => {
  afterEach(() => jest.useRealTimers());

  it('does not reuse message identity when CLI item IDs restart in a later turn', () => {
    const events: any[] = [];
    const context: any = {
      agentId: 'mike',
      sessionId: 'same-chat',
      sessionPath: '/tmp/codex-message-identity',
      toolUseDir: '/tmp/codex-message-identity/tools',
      safeWrite: (event: any) => events.push(event),
      logAssistantMessage: jest.fn(),
      appendAssistantOutput: jest.fn(),
      getAssistantOutput: () => '',
      requestAbortDueToToolError: jest.fn(),
      verboseLog: jest.fn(),
      runtimeState: {},
    };
    const adapter = new CodexAdapter();
    const event = {
      type: 'item.completed',
      item: {
        id: 'item_0',
        type: 'agent_message',
        text: 'Both owners are active.',
      },
    };
    adapter.handleInvocationEvent({ type: 'turn.started' }, context);
    adapter.handleInvocationEvent(event, context);
    adapter.handleInvocationEvent({ type: 'turn.started' }, context);
    adapter.handleInvocationEvent(event, context);
    const messages = events
      .filter(event => event.type === 'message_added')
      .map(event => event.message);
    expect(messages).toHaveLength(2);
    expect(messages[0].id).toBeTruthy();
    expect(messages[1].id).toBeTruthy();
    expect(messages[0].id).not.toBe(messages[1].id);
  });

  it.each([undefined, 'final_answer'])('shares identity and timestamp for phase %s', phase => {
    jest.useFakeTimers().setSystemTime(new Date('2026-09-30T10:59:16.678Z'));
    const saved: any[] = [];
    const events: any[] = [];
    const context: any = {
      agentId: 'aglit-mike-agent',
      sessionId: '40b5d730-1cd0-4b3f-ac89-ad73d134aa84',
      sessionPath: '/tmp/codex-message-identity',
      toolUseDir: '/tmp/codex-message-identity/tools',
      safeWrite: (event: any) => events.push(event),
      logAssistantMessage: (content: string, options: any) => {
        saved.push({
          content,
          timestamp: options?.timestamp ?? new Date().toISOString(),
          metadata: options?.metadata,
        });
        // Saving and publishing straddle a clock tick, as they can in production.
        jest.setSystemTime(new Date('2026-09-30T10:59:16.679Z'));
      },
      appendAssistantOutput: jest.fn(),
      getAssistantOutput: () => '',
      requestAbortDueToToolError: jest.fn(),
      verboseLog: jest.fn(),
      runtimeState: {},
    };
    new CodexAdapter().handleInvocationEvent(
      {
        type: 'item.completed',
        item: {
          id: 'msg_093884def44b3134016abceb82fb0487d18d11c54107819134',
          type: 'agent_message',
          text: 'Both owners are active. I’m locating the host mount and tightening proof requirements.',
          ...(phase ? { phase } : {}),
        },
      },
      context
    );
    const live = events.find(event => event.type === 'message_added').message;
    expect(saved).toHaveLength(1);
    expect(live.id).toBeTruthy();
    expect(live.id).toBe(saved[0].metadata.messageId);
    expect(new Date(live.timestamp).toISOString()).toBe(saved[0].timestamp);
    expect(live.content).toBe(saved[0].content);
    expect(providerMessageType('assistant', saved[0].metadata)).toBe('message');
    expect(live.messageType).toBe('message');
  });
});
