import { describe, expect, it } from '@jest/globals';

import {
  MAX_MINI_CHATS,
  type MiniChatDescriptor,
  filterDockChatsForEmployee,
} from './webChatDockStore';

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
    expect(MAX_MINI_CHATS).toBeGreaterThan(0);
    const overflow = Array.from({ length: MAX_MINI_CHATS + 1 }, (_, index) =>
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
