import { useVoiceSessionStore } from './voiceSessionStore';
jest.mock('./crossWindowSync', () => ({ crossWindowSync: () => (config: unknown) => config }));

describe('one voice chat at a time', () => {
  beforeEach(() => useVoiceSessionStore.setState({ sessions: {} }));
  it('stops a recording chat when another starts without dropping its timeline', () => {
    const store = useVoiceSessionStore.getState();
    store.setVoiceMode('first', true);
    store.setRecordingState('first', 'recording');
    store.setLastUserMessage('first', 'Keep this chat history');
    store.requestVoiceStart('second');
    expect(useVoiceSessionStore.getState().sessions.first).toMatchObject({
      isVoiceMode: false,
      voiceCommand: 'stop',
      lastUserMessage: 'Keep this chat history',
    });
    store.setVoiceMode('second', true);
    store.setVoiceMode('first', false);
    expect(useVoiceSessionStore.getState().sessions.second.isVoiceMode).toBe(true);
  });
  it('cancels an earlier pending start and keeps unrelated text chats idle', () => {
    const store = useVoiceSessionStore.getState();
    store.setVoiceMode('text', false);
    store.requestVoiceStart('first');
    store.requestVoiceStart('second');
    expect(useVoiceSessionStore.getState().sessions.first.voiceCommand).toBe('stop');
    expect(useVoiceSessionStore.getState().sessions.second.voiceCommand).toBe('start');
    expect(useVoiceSessionStore.getState().sessions.text.voiceCommand).toBeNull();
  });
});
