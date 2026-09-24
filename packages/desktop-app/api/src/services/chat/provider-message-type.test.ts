import { providerMessageType } from './provider-message-type';
describe('persisted provider message visibility', () => {
  it('restores public Codex blocker reports from older adapters', () => {
    expect(
      providerMessageType('assistant', {
        provider: 'codex',
        messageType: 'thought',
        providerItemType: 'agent_message',
      })
    ).toBe('message');
  });
  it('keeps reasoning, other providers and non-assistant messages unchanged', () => {
    for (const metadata of [
      { provider: 'codex', messageType: 'thought', providerItemType: 'reasoning' },
      {
        provider: 'codex',
        messageType: 'thought',
        providerItemType: 'agent_message',
        isReasoning: true,
      },
      { provider: 'claude', messageType: 'thought', providerItemType: 'agent_message' },
    ])
      expect(providerMessageType('assistant', metadata)).toBe('thought');
    expect(
      providerMessageType('user', {
        provider: 'codex',
        messageType: 'thought',
        providerItemType: 'agent_message',
      })
    ).toBe('thought');
    expect(providerMessageType('assistant')).toBeUndefined();
  });
});
