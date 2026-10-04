import { fireEvent, render, waitFor } from '@testing-library/react';

import { ChatNameEditor } from './ChatNameEditor';

const mockMutate = jest.fn();
const mockExecute = jest.fn();
const mockPropagate = jest.fn();
const mockInvalidate = jest.fn();
let mockIsProject = false;
jest.mock('@tanstack/react-query', () => ({
  useQueryClient: () => ({ invalidateQueries: mockInvalidate }),
}));
jest.mock('../../../hooks/usePersistedTaskTitle', () => ({
  usePersistedTaskMetadata: () => ({ data: { project: { isSelf: mockIsProject } } }),
}));
jest.mock('../../../hooks/useTasks', () => ({
  useUpdateTask: () => ({ mutateAsync: mockMutate }),
}));
jest.mock('../../../hooks/useToolsAPI', () => ({
  executeTool: (...args: unknown[]) => mockExecute(...args),
}));
jest.mock('../../../utils/chatTitlePropagation', () => ({
  propagateChatTitle: (...args: unknown[]) => mockPropagate(...args),
}));
const chat = {
  sessionId: 'same-session',
  agentId: 'owner',
  deviceId: 'device',
  workspaceId: 'workspace',
  title: 'Original',
  participants: [],
};

describe('shared chat name editor', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockIsProject = false;
    mockMutate.mockResolvedValue({});
    mockExecute.mockResolvedValue({ success: true });
  });
  it.each([false, true])(
    'renames canonical Task/Project without replacing identity (Project=%s)',
    async isProject => {
      mockIsProject = isProject;
      const { getByRole, getByLabelText } = render(
        <ChatNameEditor chat={{ ...chat, taskId: 'same-task' }} />
      );
      fireEvent.change(getByLabelText(isProject ? 'Project name' : 'Task name'), {
        target: { value: 'New name' },
      });
      fireEvent.click(getByRole('button', { name: 'Save name' }));
      await waitFor(() =>
        expect(mockPropagate).toHaveBeenCalledWith('same-session', 'owner', 'New name', 'same-task', { ...chat, taskId: 'same-task' })
      );
      expect(mockMutate).toHaveBeenCalledWith({
        taskId: 'same-task',
        updates: { name: 'New name' },
      });
      expect(mockExecute).not.toHaveBeenCalled();
    }
  );
  it('saves an ordinary chat and propagates only after persistence', async () => {
    let finish!: (value: unknown) => void;
    mockExecute.mockReturnValue(
      new Promise(resolve => {
        finish = resolve;
      })
    );
    const { getByRole, getByLabelText } = render(<ChatNameEditor chat={chat} />);
    fireEvent.change(getByLabelText('Chat name'), { target: { value: 'New name' } });
    fireEvent.click(getByRole('button', { name: 'Save name' }));
    expect(mockPropagate).not.toHaveBeenCalled();
    finish({ success: true });
    await waitFor(() =>
      expect(mockPropagate).toHaveBeenCalledWith('same-session', 'owner', 'New name', undefined, chat)
    );
    expect(mockExecute.mock.calls[0][0]).toMatchObject({
      agentId: 'owner',
      deviceId: 'device',
      args: { action: 'rename', session_id: 'same-session', agent_id: 'owner', title: 'New name' },
    });
  });
  it('retains the editor and prior shared name on a failed save', async () => {
    mockMutate.mockRejectedValue(new Error('Access denied'));
    const { getByRole, getByLabelText } = render(
      <ChatNameEditor chat={{ ...chat, taskId: 'same-task' }} />
    );
    fireEvent.change(getByLabelText('Task name'), { target: { value: 'Rejected' } });
    fireEvent.click(getByRole('button', { name: 'Save name' }));
    await waitFor(() => expect(getByRole('alert').textContent).toBe('Access denied'));
    expect(mockPropagate).not.toHaveBeenCalled();
    expect((getByLabelText('Task name') as HTMLInputElement).value).toBe('Rejected');
  });
});
