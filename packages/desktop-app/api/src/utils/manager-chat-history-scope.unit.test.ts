import { scopeManagerChatHistory } from './manager-chat-history-scope';

describe('manager-owned chat history scope', () => {
  it.each(['list', 'get', 'search'])('binds %s to the authenticated manager agent', action => {
    const args: Record<string, unknown> = { action };
    expect(scopeManagerChatHistory({ role: 'manager', agentId: 'manager', toolId: 'p1_chat', args })).toBeNull();
    expect(args.agent_id).toBe('manager');
  });
  it('rejects another agent before any history read, even with a claimed role', () => {
    const args = { action: 'get', agent_id: 'other', role: 'manager' };
    expect(scopeManagerChatHistory({ role: 'manager', agentId: 'manager', toolId: 'p1_chat', args })).toMatch(/limited/);
    expect(args.agent_id).toBe('other');
  });
  it('leaves unrelated operator actions unchanged and cannot grant role access', () => {
    const args = { action: 'send_message', agent_id: 'other' };
    expect(scopeManagerChatHistory({ role: 'manager', agentId: 'manager', toolId: 'p1_chat', args })).toBeNull();
    expect(args.agent_id).toBe('other');
  });
});
