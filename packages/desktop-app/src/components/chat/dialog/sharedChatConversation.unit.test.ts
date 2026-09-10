import { getSharedChatSource, scopeSharedChatAssets, scopeSharedChatConversation } from './sharedChatConversation';

const scope = { sessionId: 'employee-session', agentId: 'employee', deviceId: 'employee-pc', workspaceId: 'workspace' };

describe('shared chat source ownership', () => {
  it('keeps proof assets in their original session and explicitly routes to the owning device', () => {
    const path = '/session-assets/employee/employee-session/desktop/proof.webp';
    const value = { screenshotPath: path, text: `Proof: ![Done](${path})`, created: new Date(0) };
    const result = scopeSharedChatAssets(value, scope);
    const parsed = new URL(result.screenshotPath, 'https://app.aglit.dev');
    expect(parsed.pathname).toBe(path);
    expect(parsed.searchParams.get('deviceId')).toBe('employee-pc');
    expect(parsed.searchParams.get('agentId')).toBe('employee');
    expect(result.text).toContain(result.screenshotPath);
    expect(result.created).toBe(value.created);
    expect(value.screenshotPath).toBe(path);
  });

  it('does not accept an incomplete source for tool-detail routing', () => {
    expect(getSharedChatSource({ metadata: { sharedChatSource: { agentId: 'employee' } } })).toBeNull();
    expect(getSharedChatSource({ metadata: { sharedChatSource: scope } })).toEqual(scope);
  });

  it('preserves tool arguments and backend presentation when adding view-only ownership', () => {
    const args = { path: '/session-assets/employee/employee-session/result.txt' };
    const presentation = { displayName: 'Terminal', actionLabel: 'Check checkout' };
    const conversation = scopeSharedChatConversation({
      participant: { ...scope, displayName: 'Agle' } as any, workspaceId: scope.workspaceId,
      conversation: { id: scope.sessionId, messages: [], toolExecutions: [{
        id: 'tool', arguments: args, presentation, result: { screenshotPath: args.path },
      }] } as any,
    });
    const tool = conversation.toolExecutions![0];
    expect(tool.arguments).toBe(args);
    expect(tool.presentation).toBe(presentation);
    expect(getSharedChatSource(tool)).toEqual(scope);
  });
});
