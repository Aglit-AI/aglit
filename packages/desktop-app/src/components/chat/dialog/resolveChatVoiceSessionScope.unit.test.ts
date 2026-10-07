import { resolveChatVoiceSessionScope, type ChatVoiceSessionScope } from './resolveChatVoiceSessionScope';

const scope = (changes: Partial<ChatVoiceSessionScope> = {}) => resolveChatVoiceSessionScope({
  concreteChatSessionId: 'chat-one',
  activeVoiceSessionId: 'chat-two',
  activeVoiceAgentId: 'mike',
  agentId: 'mike',
  isLocalDesktop: false,
  decoupleStreamSession: false,
  ...changes,
});

describe('windowed chat voice scope', () => {
  it('keeps two chats for the same employee distinct when either owns voice', () => {
    for (const activeVoiceSessionId of ['chat-one', 'chat-two']) {
      expect(scope({ activeVoiceSessionId })).toBe('chat-one');
      expect(scope({ concreteChatSessionId: 'chat-two', activeVoiceSessionId })).toBe('chat-two');
    }
  });
  it('never routes another employee window into the active voice chat', () => {
    expect(scope({ agentId: 'milly' })).toBe('chat-one');
    expect(scope({ agentId: 'milly', concreteChatSessionId: null })).toBeNull();
  });
  it('does not bind a new browser chat to any global voice session', () => {
    expect(scope({ concreteChatSessionId: null })).toBeNull();
  });
  it('preserves scoped stream decoupling', () => {
    expect(scope({ decoupleStreamSession: true })).toBeNull();
  });
  it('allows an unbound local overlay to follow only its own employee', () => {
    expect(scope({ isLocalDesktop: true, concreteChatSessionId: null })).toBe('chat-two');
    expect(scope({ isLocalDesktop: true, agentId: 'milly', concreteChatSessionId: null })).toBeNull();
    expect(scope({ isLocalDesktop: true })).toBe('chat-one');
  });
});
