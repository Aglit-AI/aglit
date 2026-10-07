import { act, fireEvent, render, waitFor } from '@testing-library/react';

import { MiniChatSettingsPopover } from './MiniChatSettingsPopover';

const mockExecute = jest.fn();
const mockUpdate = jest.fn();
const mockNavigate = jest.fn();
let mockStreams: any = {};
let mockKind = 'chat';
jest.mock('../../../hooks/useChatSettingsIdentity', () => ({
  useChatSettingsIdentity: () => ({
    kind: mockKind,
    label: mockKind[0].toUpperCase() + mockKind.slice(1),
    settingsLabel: `${mockKind[0].toUpperCase() + mockKind.slice(1)} settings`,
    taskId: '',
  }),
}));
jest.mock('../../../config/api', () => ({ buildRemoteAccessViewPath: () => '/chats/session' }));
let mockConversation: any;
jest.mock('../../../hooks/useToolsAPI', () => ({
  executeTool: (...args: unknown[]) => mockExecute(...args),
}));
jest.mock('../../../stores/sessionConversationStore', () => ({
  selectScopedConversation: (values: any, id: string) => values[id] ?? null,
  useSessionConversationStore: Object.assign(
    (selector: any) => selector({ conversations: { session: mockConversation } }),
    {
      getState: () => ({
        conversations: { session: mockConversation },
        updateConversation: mockUpdate,
      }),
    }
  ),
}));
jest.mock('../../../stores/liveStreamStore', () => ({
  useLiveStreamStore: (selector: any) => selector({ streams: mockStreams }),
}));
jest.mock('../../../stores/webChatDockStore', () => ({
  useWebChatDockStore: (selector: any) => selector({ updateChat: jest.fn() }),
}));
jest.mock('../../Dialog', () => ({
  Dialog: ({ isOpen, children, onClose }: any) =>
    isOpen ? (
      <div>
        <button onClick={onClose}>Close settings</button>
        {children}
      </div>
    ) : null,
}));
jest.mock('../../shared/SecureMedia', () => ({ SecureImage: () => null }));
jest.mock('../TaskProjectSettingsCard', () => ({ TaskProjectSettingsCard: () => null }));
jest.mock('../TaskTriggerSettingsCard', () => ({ TaskTriggerSettingsCard: () => null }));
jest.mock('../ProjectSettingsTasksTab', () => ({ ProjectSettingsTasksTab: () => null }));
jest.mock('../dialog/ActivityStreamDialog', () => ({
  ActivityStreamDialog: ({ isOpen, stream }: any) =>
    isOpen ? (
      <div role="dialog" aria-label="Saved frames">
        {stream.displayName}
      </div>
    ) : null,
}));
jest.mock('./ChatNameEditor', () => ({
  ChatNameEditor: () => <input aria-label="Contextual name" />,
}));
jest.mock('./streamAuditNavigation', () => ({
  openStreamAuditTarget: (input: any) => mockNavigate(input),
}));
const chat = {
  sessionId: 'session',
  agentId: 'owner',
  deviceId: 'device',
  title: 'Chat',
  participants: [],
};
const open = () => {
  const view = render(
    <MiniChatSettingsPopover chat={chat} buttonClassName="">
      {chat.title}
    </MiniChatSettingsPopover>
  );
  fireEvent.click(view.getByRole('button', { name: 'Chat settings' }));
  fireEvent.click(view.getByRole('button', { name: 'Approval method' }));
  return view;
};
describe('chat approval settings', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockKind = 'chat';
    mockStreams = {};
    mockConversation = {
      agentId: 'owner',
      sessionContext: { autoApproveTools: true },
      toolExecutions: [],
    };
    mockExecute.mockResolvedValue({ success: true, data: { agent: {} } });
  });
  it.each(['chat', 'task', 'project'])(
    'opens %s naming in its contextual tab and resets on reopening',
    async kind => {
      mockKind = kind;
      const label = kind[0].toUpperCase() + kind.slice(1);
      const view = render(
        <MiniChatSettingsPopover chat={chat} buttonClassName="">
          {chat.title}
        </MiniChatSettingsPopover>
      );
      fireEvent.click(view.getByRole('button', { name: `${label} settings` }));
      expect(view.getByRole('button', { name: label })).toHaveAttribute('aria-current', 'page');
      expect(view.getByRole('textbox', { name: 'Contextual name' })).toBeInTheDocument();
      expect(view.queryByRole('button', { name: 'Name' })).not.toBeInTheDocument();
      fireEvent.click(view.getByRole('button', { name: 'Participants' }));
      expect(view.queryByRole('textbox', { name: 'Contextual name' })).not.toBeInTheDocument();
      fireEvent.click(view.getByRole('button', { name: 'Close settings' }));
      fireEvent.click(view.getByRole('button', { name: `${label} settings` }));
      expect(view.getByRole('button', { name: label })).toHaveAttribute('aria-current', 'page');
      expect(view.getByRole('textbox', { name: 'Contextual name' })).toBeInTheDocument();
      await waitFor(() => expect(mockExecute).toHaveBeenCalled());
    }
  );
  it('opens chat settings from the title trigger', async () => {
    const view = render(
      <MiniChatSettingsPopover chat={chat} buttonClassName="">
        {chat.title}
      </MiniChatSettingsPopover>
    );
    const title = view.getByRole('button', { name: 'Chat settings' });
    expect(title.textContent).toBe('Chat');
    expect(title.getAttribute('aria-expanded')).toBe('false');
    expect(view.queryByRole('button', { name: 'Approval method' })).toBeNull();
    fireEvent.click(title);
    expect(title.getAttribute('aria-expanded')).toBe('true');
    expect(view.getByRole('button', { name: 'Approval method' })).toBeTruthy();
    await waitFor(() => expect(mockExecute).toHaveBeenCalled());
  });

  it('keeps past frames closed while a live tab activates and dismisses settings on success', async () => {
    mockStreams = {
      session: { tab: { streamId: 'tab', type: 'browser', displayName: 'Live tab', frames: [] } },
    };
    mockNavigate.mockImplementation(input => input.onOpening());
    const view = render(
      <MiniChatSettingsPopover chat={chat} buttonClassName="">
        {chat.title}
      </MiniChatSettingsPopover>
    );
    fireEvent.click(view.getByRole('button', { name: 'Chat settings' }));
    fireEvent.click(view.getByRole('button', { name: 'Audit history' }));
    fireEvent.click(view.getByRole('button', { name: /Live tab/ }));
    expect(view.getByText('Opening tab or window…')).toBeTruthy();
    expect(view.queryByRole('dialog', { name: 'Saved frames' })).toBeNull();
    act(() => mockNavigate.mock.calls[0][0].onFocused());
    expect(view.queryByRole('dialog', { name: 'Saved frames' })).toBeNull();
    expect(view.queryByRole('button', { name: 'View all actions' })).toBeNull();
    expect(view.queryByText('Opening tab or window…')).toBeNull();
    await waitFor(() => expect(mockExecute).toHaveBeenCalled());
  });

  it('shows saved frames after target activation is unavailable', async () => {
    mockStreams = {
      session: { tab: { streamId: 'tab', type: 'browser', displayName: 'Saved tab', frames: [] } },
    };
    mockNavigate.mockImplementation(input => input.onOpening());
    const view = render(
      <MiniChatSettingsPopover chat={chat} buttonClassName="">
        {chat.title}
      </MiniChatSettingsPopover>
    );
    fireEvent.click(view.getByRole('button', { name: 'Chat settings' }));
    fireEvent.click(view.getByRole('button', { name: 'Audit history' }));
    fireEvent.click(view.getByRole('button', { name: /Saved tab/ }));
    expect(view.queryByRole('dialog', { name: 'Saved frames' })).toBeNull();
    act(() => mockNavigate.mock.calls[0][0].onOpenFrames());
    expect(view.getByRole('dialog', { name: 'Saved frames' }).textContent).toBe('Saved tab');
    expect(view.queryByRole('button', { name: 'View all actions' })).toBeNull();
    expect(view.queryByText('Opening tab or window…')).toBeNull();
    await waitFor(() => expect(mockExecute).toHaveBeenCalled());
  });

  it.each([
    ['Smart approval', 'intelligent'],
    ['Auto-approve read-only actions', 'read_only'],
    ['Manually approve all actions', 'all'],
  ])('persists %s on this chat and replaces legacy autopilot', async (label, mode) => {
    const view = open();
    expect(
      view.getAllByRole('button', { pressed: false }).length +
        view.getAllByRole('button', { pressed: true }).length
    ).toBe(3);
    fireEvent.click(view.getByRole('button', { name: new RegExp(label) }));
    fireEvent.click(view.getByRole('button', { name: 'Save approval method' }));
    await waitFor(() => expect(mockUpdate).toHaveBeenCalled());
    expect(mockExecute).toHaveBeenCalledWith(
      expect.objectContaining({
        toolName: 'p1_chat',
        agentId: 'owner',
        deviceId: 'device',
        args: {
          action: 'set_agent_mode',
          session_id: 'session',
          agent_id: 'owner',
          auto_approve_tools: false,
          tool_approval_mode: mode,
        },
      })
    );
    expect(mockUpdate.mock.calls[0][1].sessionContext).toMatchObject({
      autoApproveTools: false,
      toolApprovalMode: mode,
    });
  });
  it('preserves messages received while saving and retains selection on failure', async () => {
    let finish!: (result: unknown) => void;
    mockExecute.mockImplementation((input: any) =>
      input.toolName === 'p1_chat'
        ? new Promise(resolve => {
            finish = resolve;
          })
        : Promise.resolve({ success: true, data: { agent: {} } })
    );
    const view = open();
    fireEvent.click(view.getByRole('button', { name: /Manually approve all actions/ }));
    fireEvent.click(view.getByRole('button', { name: 'Save approval method' }));
    mockConversation = { ...mockConversation, messages: [{ id: 'arrived-during-save' }] };
    finish({ success: true });
    await waitFor(() =>
      expect(mockUpdate.mock.calls[0][1].messages).toEqual([{ id: 'arrived-during-save' }])
    );
    fireEvent.click(view.getByRole('button', { name: /Auto-approve read-only actions/ }));
    fireEvent.click(view.getByRole('button', { name: 'Save approval method' }));
    finish({ success: false, error: 'Access denied' });
    await waitFor(() => expect(view.getByText('Access denied')).toBeTruthy());
    expect(mockUpdate).toHaveBeenCalledTimes(1);
    expect(
      view
        .getByRole('button', { name: /Auto-approve read-only actions/ })
        .getAttribute('aria-pressed')
    ).toBe('true');
  });
});
