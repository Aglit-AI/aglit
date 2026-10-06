import { describe, expect, it, beforeEach } from '@jest/globals';
import { retainChatOnEmployeeSwitch } from '../utils/retainChatOnEmployeeSwitch';

import {
  type MiniChatDescriptor,
  buildWebChatDockAccountScopeKey,
  miniChatIdentityKey,
  filterDockChatsForEmployee,
  filterUniversalDockChats,
  readPersistedChats,
  resolveMiniChatTitle,
  useWebChatDockStore,
  viewedUpdateScopeKey,
} from './webChatDockStore';

jest.mock('../config/api-auth-storage', () => ({
  REMOTE_SESSION_CREDENTIALS_CHANGED_EVENT: 'aglit:test-credentials-changed',
}));

const mockUpdateChatViewedUpdate = jest.fn();
jest.mock('../api/runtime-api', () => ({
  getRuntimeAPI: () => ({ updateChatViewedUpdate: mockUpdateChatViewedUpdate }),
}));

const ACCOUNT_A = 'email:allen@aglit.ai';
const ACCOUNT_B = 'email:brian@aglit.ai';
const DOCK_STORAGE_KEY = `aglit:web-chat-dock:v2:${ACCOUNT_A}`;
const CHAT_COUNT_ABOVE_FORMER_LIMIT = 7;

const chat = (
  sessionId: string,
  deviceId: string | null,
  workspaceId: string | null
): MiniChatDescriptor => ({
  sessionId,
  agentId: `agent-${sessionId}`,
  title: sessionId,
  participants: [{ id: `agent-${sessionId}`, name: sessionId }],
  deviceId,
  workspaceId,
});

describe('resolveMiniChatTitle', () => {
  it('preserves the task-card title during generic conversation hydration', () => {
    expect(
      resolveMiniChatTitle('Chat', null, {
        taskId: 'task-123',
        fallback: 'Repair customer invoice export',
      })
    ).toEqual({
      title: 'Repair customer invoice export',
      hasExplicitTitle: true,
    });
  });
});

describe('filterDockChatsForEmployee', () => {
  const agleChat = chat('agle-1', 'device-agle', 'workspace-1');
  const agleChatTwo = chat('agle-2', 'device-agle', 'workspace-1');
  const myraChat = chat('myra-1', 'device-myra', 'workspace-1');

  it('shows only chats opened for the selected employee', () => {
    expect(
      filterDockChatsForEmployee([agleChat, agleChatTwo, myraChat], {
        deviceId: 'device-agle',
        workspaceId: 'workspace-1',
      }).map(item => item.sessionId)
    ).toEqual(['agle-1', 'agle-2']);
  });

  it('restores the other employee chats after swapping back', () => {
    const chats = [agleChat, myraChat];
    expect(
      filterDockChatsForEmployee(chats, {
        deviceId: 'device-myra',
        workspaceId: 'workspace-1',
      }).map(item => item.sessionId)
    ).toEqual(['myra-1']);
    expect(
      filterDockChatsForEmployee(chats, {
        deviceId: 'device-agle',
        workspaceId: 'workspace-1',
      }).map(item => item.sessionId)
    ).toEqual(['agle-1']);
  });

  it('hides the expanded session from the dock while keeping other employee chats', () => {
    expect(
      filterDockChatsForEmployee([agleChat, agleChatTwo, myraChat], {
        deviceId: 'device-agle',
        workspaceId: 'workspace-1',
        excludeSessionId: 'agle-1',
      }).map(item => item.sessionId)
    ).toEqual(['agle-2']);
  });

  it('does not hide another employee when one employee has many chats', () => {
    const overflow = Array.from({ length: CHAT_COUNT_ABOVE_FORMER_LIMIT }, (_, index) =>
      chat(`agle-${index}`, 'device-agle', 'workspace-1')
    );
    expect(
      filterDockChatsForEmployee([...overflow, myraChat], {
        deviceId: 'device-myra',
        workspaceId: 'workspace-1',
      }).map(item => item.sessionId)
    ).toEqual(['myra-1']);
  });
});

describe('filterUniversalDockChats', () => {
  const agleChat = chat('agle-1', 'device-agle', 'workspace-1');
  const myraChat = chat('myra-1', 'device-myra', 'workspace-2');

  it('keeps chats visible across employee scopes', () => {
    expect(filterUniversalDockChats([agleChat, myraChat]).map(item => item.sessionId)).toEqual([
      'agle-1',
      'myra-1',
    ]);
  });

  it('only hides the currently expanded session', () => {
    expect(
      filterUniversalDockChats([agleChat, myraChat], {
        excludeIdentity: agleChat,
      }).map(item => item.sessionId)
    ).toEqual(['myra-1']);
  });

  it('shows prior authorized chats during a new employee check without exposing that employee', () => {
    expect(
      filterUniversalDockChats([agleChat, myraChat], {
        authorizedScopes: [{ deviceId: 'device-agle', workspaceId: 'workspace-1' }],
      }).map(item => item.sessionId)
    ).toEqual(['agle-1']);
    expect(
      filterUniversalDockChats([agleChat, myraChat], {
        authorizedScopes: [
          { deviceId: 'device-agle', workspaceId: 'workspace-1' },
          { deviceId: 'device-myra', workspaceId: 'workspace-2' },
        ],
      }).map(item => item.sessionId)
    ).toEqual(['agle-1', 'myra-1']);
    expect(
      filterUniversalDockChats([agleChat, myraChat], {
        authorizedScopes: [],
      })
    ).toEqual([]);
  });

  it('keeps all chats mounted across employee scopes', () => {
    const chats = Array.from({ length: CHAT_COUNT_ABOVE_FORMER_LIMIT }, (_, index) =>
      chat(`session-${index}`, `device-${index}`, 'workspace-1')
    );

    expect(filterUniversalDockChats(chats)).toEqual(chats);
  });

  it('restores the active chat after switching employees without losing other open chats', () => {
    const opened = [myraChat];
    retainChatOnEmployeeSwitch(agleChat, 'agle-1', 'device-myra', retained => {
      opened.push(retained);
    });

    expect(filterUniversalDockChats(opened).map(item => item.sessionId)).toEqual([
      'myra-1',
      'agle-1',
    ]);
    expect(
      filterUniversalDockChats(opened, {
        excludeIdentity: opened.find(item => item.sessionId === 'agle-1'),
      }).map(item => item.sessionId)
    ).toEqual(['myra-1']);
    expect(opened[1]).toMatchObject({ deviceId: 'device-agle', workspaceId: 'workspace-1' });
  });
});

describe('web chat dock persistence', () => {
  const readDockStorage = (): string => window.localStorage.getItem(DOCK_STORAGE_KEY) || '[]';

  beforeEach(() => {
    if (typeof globalThis.window === 'undefined') {
      const memory = new Map<string, string>();
      (globalThis as { window: { localStorage: Storage } }).window = {
        localStorage: {
          getItem: (key: string) => memory.get(key) ?? null,
          setItem: (key: string, value: string) => {
            memory.set(key, value);
          },
          removeItem: (key: string) => {
            memory.delete(key);
          },
          clear: () => memory.clear(),
          key: (index: number) => [...memory.keys()][index] ?? null,
          get length() {
            return memory.size;
          },
        } as Storage,
      };
    } else {
      window.localStorage.clear();
    }
    useWebChatDockStore.setState({
      accountScopeKey: null,
      chats: [],
      viewedUpdates: {},
      viewedUpdateEpoch: 0,
    });
    useWebChatDockStore.getState().setAccountScope(ACCOUNT_A);
    mockUpdateChatViewedUpdate.mockReset();
  });

  it('restores each scoped chat once while keeping its position and minimized state', () => {
    const first = { ...chat('duplicate', 'device-agle', 'workspace-1'), minimized: true };
    const other = chat('other', 'device-mike', 'workspace-1');
    const differentOwner = { ...first, deviceId: 'device-mike' };
    window.localStorage.setItem(
      DOCK_STORAGE_KEY,
      JSON.stringify([first, other, { ...first, minimized: false }, differentOwner])
    );
    expect(readPersistedChats(ACCOUNT_A)).toMatchObject([first, other, differentOwner]);
    useWebChatDockStore.getState().setAccountScope(ACCOUNT_B);
    useWebChatDockStore.getState().setAccountScope(ACCOUNT_A);
    expect(useWebChatDockStore.getState().chats).toHaveLength(3);
  });

  it.each(['manual', 'batch', 'attention', 'update', 'replace'] as const)(
    'repairs duplicate scoped descriptors on %s while keeping other owners distinct',
    action => {
      const first = chat('duplicate', 'device-agle', 'workspace-1');
      const other = chat('other', 'device-mike', 'workspace-1');
      const differentOwner = { ...first, deviceId: 'device-mike' };
      const candidates = [first, other, { ...first }, differentOwner];
      useWebChatDockStore.setState({ chats: candidates });
      const store = useWebChatDockStore.getState();
      if (action === 'manual') store.openChat(first);
      if (action === 'batch') store.openChats([first, first]);
      if (action === 'attention')
        store.openAttentionChat(first, {
          eventKey: 'duplicate-repair',
          occurredAt: Date.now(),
        });
      if (action === 'update') store.updateChat(first, { title: 'Updated' });
      if (action === 'replace') store.replaceSavedChats(candidates);
      expect(useWebChatDockStore.getState().chats.map(miniChatIdentityKey)).toEqual([
        miniChatIdentityKey(first),
        miniChatIdentityKey(other),
        miniChatIdentityKey(differentOwner),
      ]);
      expect(JSON.parse(readDockStorage())).toHaveLength(3);
    }
  );

  it('opens coordination and run sessions of one task in one window at the saved position', () => {
    const original = {
      ...chat('coordination', 'device-agle', 'workspace-1'),
      agentId: 'agle',
      taskId: 'task-2673',
    };
    const run = { ...original, sessionId: 'scheduled-run' };
    const other = chat('other', 'device-mike', 'workspace-1');
    const store = useWebChatDockStore.getState();
    store.openChats([original, other]);
    store.openChat(run);
    expect(useWebChatDockStore.getState().chats.map(item => item.sessionId)).toEqual([
      'scheduled-run',
      'other',
    ]);
    store.openAttentionChat(original, { eventKey: 'coordination-update', occurredAt: Date.now() });
    expect(useWebChatDockStore.getState().chats[0].sessionId).toBe('scheduled-run');
    store.openChats([original, run]);
    expect(useWebChatDockStore.getState().chats).toHaveLength(2);
    expect(readPersistedChats(ACCOUNT_A)).toHaveLength(2);
  });

  it('restores one task window without combining employees, workspaces or agents', () => {
    const original = {
      ...chat('coordination', 'device-agle', 'workspace-1'),
      agentId: 'agle',
      taskId: 'task-2673',
      minimized: true,
    };
    const run = { ...original, sessionId: 'scheduled-run', minimized: false };
    const distinct = [
      { ...run, deviceId: 'device-mike' },
      { ...run, workspaceId: 'workspace-2' },
      { ...run, agentId: 'mike' },
    ];
    window.localStorage.setItem(DOCK_STORAGE_KEY, JSON.stringify([original, run, ...distinct]));
    expect(readPersistedChats(ACCOUNT_A)).toMatchObject([original, ...distinct]);
    useWebChatDockStore.getState().replaceSavedChats([original, run, ...distinct]);
    expect(useWebChatDockStore.getState().chats).toHaveLength(4);
  });

  it('collapses task windows when hydration supplies their shared task identity', () => {
    const original = {
      ...chat('coordination', 'device-agle', 'workspace-1'),
      agentId: 'agle',
      taskId: 'task-2673',
    };
    const run = { ...original, sessionId: 'scheduled-run', taskId: null };
    const store = useWebChatDockStore.getState();
    store.openChats([original, run]);
    store.updateChat(run, { taskId: original.taskId });
    expect(useWebChatDockStore.getState().chats).toHaveLength(1);
  });

  it('hides a task run dock window when its coordination session is expanded', () => {
    const original = {
      ...chat('coordination', 'device-agle', 'workspace-1'),
      agentId: 'agle',
      taskId: 'task-2673',
    };
    const run = { ...original, sessionId: 'scheduled-run' };
    const anotherOwner = { ...run, deviceId: 'device-mike' };
    expect(filterUniversalDockChats([run, anotherOwner], { excludeIdentity: original })).toEqual([
      anotherOwner,
    ]);
    expect(
      filterDockChatsForEmployee([run], {
        deviceId: original.deviceId,
        workspaceId: original.workspaceId,
        excludeIdentity: original,
      })
    ).toEqual([]);
  });

  it('merges both session and task matches when an opened chat gains its task identity', () => {
    const original = {
      ...chat('coordination', 'device-agle', 'workspace-1'),
      agentId: 'agle',
      taskId: 'task-2673',
    };
    const run = { ...original, sessionId: 'scheduled-run' };
    const store = useWebChatDockStore.getState();
    store.openChats([{ ...original, taskId: null }, run]);
    store.openChat(original);
    expect(useWebChatDockStore.getState().chats).toHaveLength(1);
    expect(useWebChatDockStore.getState().chats[0].sessionId).toBe('coordination');
  });

  it('keeps opened and minimized chats separate when the signed-in account changes', () => {
    const store = useWebChatDockStore.getState();
    store.openChat(chat('allen-chat', 'device-agle', 'workspace-1'));
    store.updateChat('allen-chat', { minimized: true });

    store.setAccountScope(ACCOUNT_B);
    expect(useWebChatDockStore.getState().chats).toEqual([]);
    store.openChat(chat('brian-chat', 'device-agle', 'workspace-1'));
    expect(readPersistedChats(ACCOUNT_A)).toEqual([
      expect.objectContaining({ sessionId: 'allen-chat', minimized: true }),
    ]);
    expect(readPersistedChats(ACCOUNT_B)).toEqual([
      expect.objectContaining({ sessionId: 'brian-chat', minimized: false }),
    ]);

    store.setAccountScope(ACCOUNT_A);
    expect(useWebChatDockStore.getState().chats).toEqual([
      expect.objectContaining({ sessionId: 'allen-chat', minimized: true }),
    ]);
    store.setAccountScope(null);
    expect(useWebChatDockStore.getState().chats).toEqual([]);
  });

  it('ignores the old browser-wide dock and does not persist without an account', () => {
    window.localStorage.setItem(
      'aglit:web-chat-dock:v1',
      JSON.stringify([chat('old-chat', 'device-a', 'workspace-1')])
    );
    useWebChatDockStore.getState().setAccountScope(ACCOUNT_B);
    expect(useWebChatDockStore.getState().chats).toEqual([]);
    useWebChatDockStore.getState().setAccountScope(null);
    useWebChatDockStore.getState().openChat(chat('anonymous-chat', 'device-a', 'workspace-1'));
    expect(readPersistedChats(ACCOUNT_A)).toEqual([]);
    expect(readPersistedChats(ACCOUNT_B)).toEqual([]);
  });

  it('normalizes the account identity before choosing a dock key', () => {
    expect(buildWebChatDockAccountScopeKey(' Allen@Aglit.AI ')).toBe(ACCOUNT_A);
    expect(buildWebChatDockAccountScopeKey(null, 'user-1')).toBe('user:user-1');
    expect(buildWebChatDockAccountScopeKey('Email verified session')).toBeNull();
  });

  it('does not carry attention dismissals into another account', async () => {
    const descriptor = chat('shared-session-id', 'device-a', 'workspace-1');
    const store = useWebChatDockStore.getState();
    store.openChat(descriptor);
    await store.closeChat(descriptor.sessionId);
    const occurredAt = Date.now() - 1000;
    expect(store.openAttentionChat(descriptor, { eventKey: 'shared-event', occurredAt })).toBe(
      'dismissed'
    );

    store.setAccountScope(ACCOUNT_B);
    expect(store.openAttentionChat(descriptor, { eventKey: 'shared-event', occurredAt })).toBe(
      'opened'
    );
    expect(useWebChatDockStore.getState().chats.map(item => item.sessionId)).toEqual([
      'shared-session-id',
    ]);
  });

  it('closes locally even when receipt hydration is unavailable', async () => {
    const target = chat('missing-receipt', 'device-agle', 'workspace-1');
    useWebChatDockStore.getState().openChat(target);
    expect(await useWebChatDockStore.getState().closeChat(target.sessionId, target)).toBe(true);
    expect(useWebChatDockStore.getState().chats).toEqual([]);
    expect(JSON.parse(readDockStorage())).toEqual([]);
    expect(useWebChatDockStore.getState().viewedUpdates).toEqual({});
    expect(mockUpdateChatViewedUpdate).not.toHaveBeenCalled();
  });

  it('closes an unread card immediately and acknowledges the clicked revision', async () => {
    const target = chat('unread-receipt', 'device-agle', 'workspace-1');
    const state = {
      participantKey: 'participant-a',
      latestRevision: 'revision-1',
      viewed: false,
      closed: false,
      canClose: false,
    };
    useWebChatDockStore.getState().openChat(target);
    useWebChatDockStore.setState({ viewedUpdates: { [viewedUpdateScopeKey(target)]: state } });
    mockUpdateChatViewedUpdate.mockRejectedValue(new Error('Receipt endpoint unavailable'));
    expect(await useWebChatDockStore.getState().closeChat(target.sessionId, target)).toBe(true);
    expect(useWebChatDockStore.getState().chats).toEqual([]);
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(mockUpdateChatViewedUpdate).toHaveBeenCalledWith(
      {
        sessionId: target.sessionId,
        agentId: target.agentId,
        deviceId: target.deviceId,
        workspaceId: target.workspaceId,
      },
      { action: 'close', revision: 'revision-1', expectedParticipantKey: 'participant-a' }
    );
    expect(useWebChatDockStore.getState().viewedUpdates[viewedUpdateScopeKey(target)]).toEqual(
      state
    );
  });

  it('preserves saved window order when existing chats are reopened in another order', () => {
    const first = chat('first', 'device-mike', 'workspace-1');
    const second = chat('second', 'device-agle', 'workspace-1');
    useWebChatDockStore.getState().openChats([first, second]);
    useWebChatDockStore.getState().openChat(first);
    useWebChatDockStore.getState().openChats([second, first]);
    useWebChatDockStore.getState().openAttentionChat(first, {
      eventKey: 'existing-chat-progress-order',
      occurredAt: Date.now(),
    });
    expect(useWebChatDockStore.getState().chats.map(item => item.sessionId)).toEqual([
      'first',
      'second',
    ]);
    expect(
      JSON.parse(readDockStorage()).map((item: { sessionId: string }) => item.sessionId)
    ).toEqual(['first', 'second']);
  });

  it('requests each explicit open without changing order or replaying stale acknowledgements', () => {
    const first = chat('same-session', 'device-mike', 'workspace-1');
    const second = { ...first, deviceId: 'device-agle' };
    const store = useWebChatDockStore.getState();
    store.openChats([first, second]);
    store.openChat(first);
    const firstRequest = useWebChatDockStore.getState().chatRevealRequest!;
    store.openChat(first);
    const repeatedRequest = useWebChatDockStore.getState().chatRevealRequest!;
    expect(repeatedRequest).toEqual({ identityKey: miniChatIdentityKey(first) });
    expect(repeatedRequest).not.toBe(firstRequest);
    store.acknowledgeChatReveal(firstRequest);
    expect(useWebChatDockStore.getState().chatRevealRequest).toBe(repeatedRequest);
    store.acknowledgeChatReveal(repeatedRequest);
    expect(useWebChatDockStore.getState().chatRevealRequest).toBeNull();
    store.openChat(second);
    expect(useWebChatDockStore.getState().chatRevealRequest).toEqual({
      identityKey: miniChatIdentityKey(second),
    });
    expect(useWebChatDockStore.getState().chats.map(miniChatIdentityKey)).toEqual([
      miniChatIdentityKey(first),
      miniChatIdentityKey(second),
    ]);
    store.setAccountScope(ACCOUNT_B);
    expect(useWebChatDockStore.getState().chatRevealRequest).toBeNull();
  });

  it('keeps distinct authenticated owners when their session IDs collide', () => {
    const first = chat('session-a', 'device-mike', 'workspace-a');
    const second = { ...first, deviceId: 'device-a' };
    const store = useWebChatDockStore.getState();
    store.openChat(first);
    store.openChat(second, { authenticatedOwner: true });
    expect(useWebChatDockStore.getState().chats.map(item => item.deviceId)).toEqual([
      'device-mike',
      'device-a',
    ]);
    store.openChat(first);
    expect(useWebChatDockStore.getState().chats).toHaveLength(2);
  });

  it('rejects an incomplete authenticated owner handoff without changing the saved scope', () => {
    const owner = chat('session-a', 'device-a', 'workspace-a');
    const store = useWebChatDockStore.getState();
    store.openChat(owner);
    store.openChat({ ...owner, deviceId: null }, { authenticatedOwner: true });
    expect(useWebChatDockStore.getState().chats[0].deviceId).toBe('device-a');
  });

  it('keeps employee participants when an attention event only identifies the manager', () => {
    const descriptor = chat('manager-chat', 'device-mike', 'workspace-1');
    const participants = [
      { id: 'mike', name: 'Mike', imageUrl: null },
      { id: 'agle', name: 'Agle', imageUrl: null },
    ];
    useWebChatDockStore.getState().openChat({ ...descriptor, participants });
    useWebChatDockStore.getState().openAttentionChat(
      { ...descriptor, participants: [participants[0]] },
      {
        eventKey: 'manager-only-attention',
        occurredAt: Date.now(),
      }
    );
    useWebChatDockStore.getState().openChat({ ...descriptor, participants: [participants[0]] });
    expect(useWebChatDockStore.getState().chats[0].participants).toEqual(participants);
  });

  it('keeps minimized attention in the dock until explicitly opened', () => {
    const store = useWebChatDockStore.getState();
    store.openChat(chat('already-open', 'device-a', 'workspace-a'));
    store.openAttentionChat(
      { ...chat('delegated', 'device-b', 'workspace-a'), minimized: true },
      {
        eventKey: 'new-delegation',
        occurredAt: Date.now(),
      }
    );
    expect(
      useWebChatDockStore.getState().chats.find(item => item.sessionId === 'already-open')
        ?.minimized
    ).toBe(false);
    expect(
      useWebChatDockStore.getState().chats.find(item => item.sessionId === 'delegated')?.minimized
    ).toBe(true);
    store.updateChat('delegated', { minimized: true });
    store.openChat(chat('delegated', 'device-b', 'workspace-a'));
    store.openAttentionChat(
      { ...chat('delegated', 'device-b', 'workspace-a'), minimized: true },
      {
        eventKey: 'later-delegation-update',
        occurredAt: Date.now() + 1,
      }
    );
    expect(
      useWebChatDockStore.getState().chats.find(item => item.sessionId === 'delegated')?.minimized
    ).toBe(false);
  });

  it('preserves a manually minimized chat when a same-employee notification asks to expand it', () => {
    const descriptor = chat('manual-minimized', 'device-a', 'workspace-a');
    const store = useWebChatDockStore.getState();
    store.openChat(descriptor);
    store.updateChat(descriptor.sessionId, { minimized: true });
    store.openAttentionChat(
      { ...descriptor, minimized: false },
      { eventKey: 'same-scope-update', occurredAt: Date.now() }
    );
    expect(useWebChatDockStore.getState().chats[0].minimized).toBe(true);
  });

  it('restores saved open or minimized state after refresh', () => {
    const open = chat('session-open-on-refresh', 'device-agle', 'workspace-1');
    const minimized = chat('session-min-on-refresh', 'device-agle', 'workspace-1');
    useWebChatDockStore.getState().openChats([open, minimized]);
    useWebChatDockStore.getState().updateChat(minimized.sessionId, { minimized: true });

    expect(readPersistedChats(ACCOUNT_A)).toEqual([
      expect.objectContaining({ sessionId: open.sessionId, minimized: false }),
      expect.objectContaining({ sessionId: minimized.sessionId, minimized: true }),
    ]);
  });

  it('persists minimized mini chats so a refresh restores the bar state', () => {
    const descriptor = chat('session-min', 'device-agle', 'workspace-1');
    useWebChatDockStore.getState().openChat(descriptor);
    useWebChatDockStore.getState().updateChat('session-min', { minimized: true });

    const persisted = JSON.parse(readDockStorage()) as Array<{
      sessionId?: string;
      minimized?: boolean;
    }>;
    expect(persisted).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ sessionId: 'session-min', minimized: true }),
      ])
    );
  });

  it('keeps a task-backed title when a dock chat is normalized and persisted', () => {
    useWebChatDockStore.getState().openChat({
      ...chat('session-task', 'device-agle', 'workspace-1'),
      title: 'Repair customer invoice export',
      taskId: 'task-123',
      hasExplicitTitle: false,
    });

    expect(useWebChatDockStore.getState().chats).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          sessionId: 'session-task',
          title: 'Repair customer invoice export',
          taskId: 'task-123',
          hasExplicitTitle: false,
        }),
      ])
    );
    expect(JSON.parse(readDockStorage())).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          sessionId: 'session-task',
          title: 'Repair customer invoice export',
          taskId: 'task-123',
          hasExplicitTitle: false,
        }),
      ])
    );
  });

  it('expands a minimized mini chat when it is opened again', () => {
    const descriptor = chat('session-open', 'device-agle', 'workspace-1');
    useWebChatDockStore.getState().openChat(descriptor);
    useWebChatDockStore.getState().updateChat('session-open', { minimized: true });
    useWebChatDockStore.getState().openChat(descriptor);

    const restored = useWebChatDockStore
      .getState()
      .chats.find(item => item.sessionId === 'session-open');
    expect(restored?.minimized).toBe(false);
  });

  it('keeps every unscoped chat as more are opened', () => {
    for (let index = 0; index < CHAT_COUNT_ABOVE_FORMER_LIMIT; index += 1) {
      useWebChatDockStore.getState().openChat(chat(`session-${index}`, null, null));
    }

    expect(useWebChatDockStore.getState().chats.map(item => item.sessionId)).toEqual(
      Array.from({ length: CHAT_COUNT_ABOVE_FORMER_LIMIT }, (_, index) => `session-${index}`)
    );
  });
});

it('cannot move an already opened chat by reopening or bulk-opening it under another selector', () => {
  useWebChatDockStore.setState({ chats: [] });
  const original = chat('pinned-session', 'mike-device', 'team');
  useWebChatDockStore.getState().openChat(original);
  useWebChatDockStore.getState().openChat({ ...original, deviceId: 'agle-device' });
  useWebChatDockStore.getState().openChats([{ ...original, deviceId: 'miki-device' }]);
  useWebChatDockStore
    .getState()
    .updateChat(original.sessionId, { deviceId: 'agle-device', title: 'Renamed chat' });
  expect(
    useWebChatDockStore.getState().chats.find(c => c.sessionId === original.sessionId)?.deviceId
  ).toBe('mike-device');
});

it('isolates colliding employees, teams and agents through actions, reload and revoked access', async () => {
  window.localStorage.clear();
  useWebChatDockStore.setState({ accountScopeKey: ACCOUNT_A, chats: [], viewedUpdates: {} });
  const a = chat('collision', 'device-a', 'team-a');
  const b = { ...a, deviceId: 'device-b', title: 'Employee B' };
  const c = { ...a, workspaceId: 'team-b', title: 'Team B' };
  const d = { ...a, agentId: 'another-agent', title: 'Another agent' };
  const store = useWebChatDockStore.getState();
  store.openChats([a, b, c, d]);
  store.updateChat(a, { minimized: true, title: 'Only A', deviceId: 'device-b' });
  store.updateChat('collision', { title: 'Ambiguous' });
  expect(useWebChatDockStore.getState().chats.map(item => [item.title, item.minimized])).toEqual([
    ['Only A', true],
    ['Employee B', false],
    ['Team B', false],
    ['Another agent', false],
  ]);
  expect(await store.closeChat('collision')).toBe(false);
  const opened = useWebChatDockStore.getState().chats;
  expect(filterUniversalDockChats(opened, { excludeIdentity: a })).toMatchObject([b, c, d]);
  expect(
    filterUniversalDockChats(opened, {
      authorizedScopes: [{ deviceId: 'device-a', workspaceId: 'team-a' }],
    })
  ).toHaveLength(2);
  store.setAccountScope(ACCOUNT_B);
  expect(useWebChatDockStore.getState().chats).toEqual([]);
  store.setAccountScope(ACCOUNT_A);
  expect(useWebChatDockStore.getState().chats).toHaveLength(4);
  expect(await store.closeChat(a.sessionId, a)).toBe(true);
  expect(useWebChatDockStore.getState().chats.map(item => item.title)).toEqual([
    'Employee B',
    'Team B',
    'Another agent',
  ]);
  expect(store.openAttentionChat(b, { eventKey: 'other-owner-event', occurredAt: 1 })).toBe(
    'opened'
  );
  expect(store.openAttentionChat(a, { eventKey: 'dismissed-owner-event', occurredAt: 1 })).toBe(
    'dismissed'
  );
});

it('never assigns an unknown persisted identity to a newly authenticated scope', () => {
  useWebChatDockStore.setState({ accountScopeKey: ACCOUNT_A, chats: [] });
  const legacy = chat('legacy', null, null);
  const known = { ...legacy, deviceId: 'device-a', workspaceId: 'team-a' };
  useWebChatDockStore.getState().openChat(legacy);
  useWebChatDockStore.getState().openChat(known, { authenticatedOwner: true });
  expect(useWebChatDockStore.getState().chats).toHaveLength(2);
  expect(useWebChatDockStore.getState().chats[0]).toMatchObject({
    deviceId: null,
    workspaceId: null,
  });
});

describe('account dock synchronization across browser tabs', () => {
  beforeEach(() => {
    localStorage.clear();
    useWebChatDockStore.setState({ accountScopeKey: ACCOUNT_A, chats: [] });
  });

  const receive = (account: string, chats: MiniChatDescriptor[]) => {
    const key = `aglit:web-chat-dock:v2:${account}`;
    localStorage.setItem(key, JSON.stringify(chats));
    window.dispatchEvent(new StorageEvent('storage', { key, storageArea: localStorage }));
  };

  it('reflects another tab opening, minimizing and closing chats from different computers', () => {
    const milly = chat('milly-chat', 'milly', 'team');
    const mike = chat('mike-chat', 'mike', 'team');
    receive(ACCOUNT_A, [milly, mike]);
    expect(useWebChatDockStore.getState().chats.map(chat => chat.sessionId)).toEqual([
      'milly-chat',
      'mike-chat',
    ]);
    receive(ACCOUNT_A, [{ ...milly, minimized: true }, mike]);
    expect(useWebChatDockStore.getState().chats[0].minimized).toBe(true);
    receive(ACCOUNT_A, [mike]);
    expect(useWebChatDockStore.getState().chats.map(chat => chat.sessionId)).toEqual(['mike-chat']);
    expect(readPersistedChats(ACCOUNT_A)).toEqual(useWebChatDockStore.getState().chats);
  });

  it('ignores another account and clears layout after shared storage removal', () => {
    receive(ACCOUNT_A, [chat('mine', 'milly', 'team')]);
    receive(ACCOUNT_B, [chat('theirs', 'mike', 'team')]);
    expect(useWebChatDockStore.getState().chats.map(chat => chat.sessionId)).toEqual(['mine']);
    localStorage.removeItem(DOCK_STORAGE_KEY);
    window.dispatchEvent(
      new StorageEvent('storage', { key: DOCK_STORAGE_KEY, storageArea: localStorage })
    );
    expect(useWebChatDockStore.getState().chats).toEqual([]);
  });
});
