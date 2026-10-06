import { fireEvent, render, waitFor } from '@testing-library/react';

import { MiniChatSettingsPopover } from './MiniChatSettingsPopover';

let mockKind = 'chat';
jest.mock('../../../hooks/useChatSettingsIdentity', () => ({
  useChatSettingsIdentity: () => {
    const label = mockKind === 'project' ? 'Project' : mockKind === 'task' ? 'Task' : 'Chat';
    return {
      kind: mockKind,
      label,
      settingsLabel: `${label} settings`,
      taskId: mockKind === 'chat' ? '' : 'task-id',
    };
  },
}));
jest.mock('../../../hooks/useToolsAPI', () => ({
  executeTool: jest.fn().mockResolvedValue({ success: true, data: { agent: {} } }),
}));
jest.mock('../../../stores/webChatDockStore', () => ({
  useWebChatDockStore: (select: any) => select({ updateChat: jest.fn() }),
}));
jest.mock('../../../stores/sessionConversationStore', () => ({
  selectScopedConversation: () => undefined,
  useSessionConversationStore: (select: any) => select({ conversations: {} }),
}));
jest.mock('../../../stores/liveStreamStore', () => ({
  useLiveStreamStore: (select: any) => select({ streams: {} }),
}));
jest.mock('./ChatNameEditor', () => ({ ChatNameEditor: () => null }));
jest.mock('../TaskProjectSettingsCard', () => ({ TaskProjectSettingsCard: () => null }));
jest.mock('../TaskTriggerSettingsCard', () => ({ TaskTriggerSettingsCard: () => null }));
jest.mock('../ProjectSettingsTasksTab', () => ({
  ProjectSettingsTasksTab: ({ projectId }: any) => <div>Board for {projectId}</div>,
}));
jest.mock('../../shared/SecureMedia', () => ({ SecureImage: () => null }));
jest.mock('./streamAuditNavigation', () => ({ openStreamAuditTarget: jest.fn() }));
jest.mock('../dialog/ActivityStreamDialog', () => ({ ActivityStreamDialog: () => null }));
jest.mock('../../Dialog', () => ({
  Dialog: ({ isOpen, title, children }: any) =>
    isOpen ? (
      <div role="dialog">
        <h2>{title}</h2>
        {children}
      </div>
    ) : null,
}));
const chat = { sessionId: 'session', agentId: 'owner', title: 'Example', participants: [] };

describe('container settings labels', () => {
  it.each(['chat', 'task', 'project'])(
    'renders matching title, tab, and section for %s',
    async kind => {
      mockKind = kind;
      const label = kind === 'project' ? 'Project' : kind === 'task' ? 'Task' : 'Chat';
      const { getByRole, queryByRole, getByText } = render(
        <MiniChatSettingsPopover chat={chat} buttonClassName="">
          Example
        </MiniChatSettingsPopover>
      );
      fireEvent.click(getByRole('button', { name: `${label} settings` }));
      await waitFor(() =>
        expect(getByRole('heading', { level: 2 }).textContent).toBe(`${label} settings`)
      );
      fireEvent.click(getByRole('button', { name: label }));
      expect(getByRole('heading', { level: 3 }).textContent).toBe(`${label} settings`);
      if (kind === 'project') {
        fireEvent.click(getByRole('button', { name: 'Tasks' }));
        expect(getByText('Board for task-id')).toBeTruthy();
      } else expect(queryByRole('button', { name: 'Tasks' })).toBeNull();
    }
  );
});
