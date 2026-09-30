import fs from 'node:fs';
import path from 'node:path';
import { resolveAuthenticatedConversationAgentId } from '../utils/remoteConversationIdentity';
import {
  resolveAuthenticatedSwitchChat,
  retainChatOnEmployeeSwitch,
} from '../utils/retainChatOnEmployeeSwitch';
import type { MiniChatDescriptor } from '../stores/webChatDockStore';

const source = fs.readFileSync(path.join(__dirname, 'RemoteChatPage.tsx'), 'utf8');

describe('RemoteChatPage rapid employee switch', () => {
  it('retains an authenticated saved chat before exact-owner hydration completes', () => {
    const listenerStart = source.indexOf('const onRouteChange = (event: Event) => {');
    const effectStart = source.lastIndexOf('useEffect(() => {', listenerStart);
    const listenerSetup = source.slice(effectStart, listenerStart);

    expect(listenerStart).toBeGreaterThan(effectStart);
    expect(listenerSetup).toContain('resolveAuthenticatedSwitchChat({');
    expect(listenerSetup).toContain('isAuthenticated,');
    expect(listenerSetup).toContain('hasCompletedInitialAuthValidation,');
    expect(listenerSetup).toContain('savedChat:');
    expect(listenerSetup).not.toContain(
      'hydratedConversationIdentity?.sessionId !== compactDockChat.sessionId'
    );
    expect(listenerSetup).not.toContain(
      'hydratedConversationIdentity.agentId !== compactDockChat.agentId'
    );
  });

  it('only derives a prehydration owner from the authenticated selection or saved session scope', () => {
    const bindingStart = source.indexOf('const authenticatedScopeAgentId =');
    const bindingEnd = source.indexOf('const [floatingChatViewport', bindingStart);
    const binding = source.slice(bindingStart, bindingEnd);

    expect(bindingStart).toBeGreaterThan(-1);
    expect(binding).toContain('chat.sessionId === sessionIdParam');
    expect(binding).toContain('chat.deviceId === remoteRouteDeviceId');
    expect(binding).toContain('chat.workspaceId === authenticatedConversationWorkspaceId');
    expect(binding).toContain('isAuthenticated');
  });
});

describe('authenticated prehydration switch retention', () => {
  const savedChat: MiniChatDescriptor = {
    sessionId: 'session-a',
    agentId: 'agent-a',
    title: 'A-owned chat',
    participants: [{ id: 'agent-a', name: 'A' }],
    deviceId: 'device-a',
    workspaceId: 'workspace-1',
  };
  const selection = {
    deviceId: 'device-a',
    workspaceId: 'workspace-1',
    primaryAgentId: 'selected-assistant',
  };
  const resolve = (overrides: Partial<Parameters<typeof resolveAuthenticatedSwitchChat>[0]> = {}) =>
    resolveAuthenticatedSwitchChat({
      chat: savedChat,
      activeSessionId: 'session-a',
      routeDeviceId: 'device-a',
      workspaceId: 'workspace-1',
      authenticatedAgentId: resolveAuthenticatedConversationAgentId(
        null,
        'device-a',
        'workspace-1',
        { sessionId: 'session-a', descriptor: savedChat },
        selection
      ),
      isAuthenticated: true,
      hasCompletedInitialAuthValidation: true,
      savedChat,
      hydratedIdentity: null,
      ...overrides,
    });

  it('keeps the persisted A owner while B is selected before getChat hydrates', () => {
    const binding = resolve();
    const opened: MiniChatDescriptor[] = [];
    expect(binding?.authenticatedOwner).toBe(false);
    retainChatOnEmployeeSwitch(binding?.chat ?? null, 'session-a', 'device-b', chat => {
      opened.push(chat);
    });
    expect(opened).toEqual([savedChat]);
    expect(opened[0]).toMatchObject({ agentId: 'agent-a', deviceId: 'device-a' });
  });

  it('denies retention without a saved owner or after the auth scope switches', () => {
    expect(resolve({ savedChat: null })).toBeNull();
    expect(resolve({ isAuthenticated: false })).toBeNull();
    expect(resolve({ hasCompletedInitialAuthValidation: false })).toBeNull();
    expect(resolve({ authenticatedAgentId: null })).toBeNull();
    expect(resolve({ routeDeviceId: 'device-b' })).toBeNull();
    expect(resolve({ savedChat: { ...savedChat, agentId: 'agent-b' } })).toBeNull();
  });

  it('promotes only the exact hydrated owner and rejects a conflicting response', () => {
    const hydratedIdentity = {
      sessionId: 'session-a',
      agentId: 'agent-a',
      deviceId: 'device-a',
      workspaceId: 'workspace-1',
    };
    expect(resolve({ savedChat: null, hydratedIdentity })).toMatchObject({
      authenticatedOwner: true,
      chat: savedChat,
    });
    expect(resolve({ hydratedIdentity: { ...hydratedIdentity, agentId: 'agent-b' } })).toBeNull();
  });
});
