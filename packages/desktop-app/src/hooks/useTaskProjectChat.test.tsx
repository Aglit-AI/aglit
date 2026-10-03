import { act, renderHook } from '@testing-library/react';

import { useTaskProjectChat } from './useTaskProjectChat';

const mockMutate = jest.fn();
const mockOpenChat = jest.fn();
const mockShowError = jest.fn();
let mockReady = false;

jest.mock('../config/remote-runtime', () => ({ getRemoteRuntime: () => ({ enabled: true }) }));
jest.mock('./useTasks', () => ({
  useOpenProjectChat: (_scope: unknown, ready: boolean) => {
    mockReady = ready;
    return { mutateAsync: mockMutate, isPending: false };
  },
}));
jest.mock('./useToast', () => ({ useToast: () => ({ error: mockShowError }) }));
jest.mock('../stores/webChatDockStore', () => ({
  useWebChatDockStore: (selector: (state: unknown) => unknown) =>
    selector({ openChat: mockOpenChat }),
}));

const project = { id: 'canonical-project', name: 'Sprint', color: '#10b981', isSelf: false };
const scope = {
  project,
  deviceId: 'owner-device',
  workspaceId: 'workspace',
  agentId: 'owner-agent',
};
const task = {
  id: 'canonical-project',
  name: 'Sprint',
  kind: 'project',
  chatSessionId: 'existing-project-chat',
  workspaceId: 'workspace',
  ticketId: 'TASK-44',
};

describe('useTaskProjectChat', () => {
  beforeEach(() => {
    mockMutate.mockReset();
    mockOpenChat.mockReset();
    mockShowError.mockReset();
  });

  it('opens the canonical existing Project chat in the dock without running a task', async () => {
    mockMutate.mockResolvedValue(task);
    const { result } = renderHook(() => useTaskProjectChat(scope));
    await act(async () => result.current.openProject?.());
    expect(mockMutate).toHaveBeenCalledWith('canonical-project');
    expect(mockOpenChat).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: 'existing-project-chat',
        deviceId: 'owner-device',
        workspaceId: 'workspace',
        agentId: 'owner-agent',
        taskId: 'canonical-project',
        title: 'Sprint',
      })
    );
  });

  it('disables navigation when authorized remote scope or Project metadata is missing', () => {
    const { result, rerender } = renderHook(
      ({ deviceId, project }) => useTaskProjectChat({ ...scope, deviceId, project }),
      {
        initialProps: {
          deviceId: undefined as string | undefined,
          project: project as typeof project | undefined,
        },
      }
    );
    expect(mockReady).toBe(false);
    expect(result.current.openProject).toBeUndefined();
    rerender({ deviceId: 'owner-device', project: undefined });
    expect(result.current.openProject).toBeUndefined();
    expect(mockMutate).not.toHaveBeenCalled();
  });

  it('does not open a result after the originating scope changes', async () => {
    let finish!: (value: typeof task) => void;
    mockMutate.mockImplementation(
      () =>
        new Promise(resolve => {
          finish = resolve;
        })
    );
    const { result, rerender } = renderHook(
      ({ deviceId }) => useTaskProjectChat({ ...scope, deviceId }),
      { initialProps: { deviceId: 'owner-device' } }
    );
    act(() => result.current.openProject?.());
    rerender({ deviceId: 'other-device' });
    await act(async () => finish(task));
    expect(mockOpenChat).not.toHaveBeenCalled();
  });

  it('reports an unavailable Project chat without opening an invented target', async () => {
    mockMutate.mockRejectedValue(new Error('Project unavailable'));
    const { result } = renderHook(() => useTaskProjectChat(scope));
    await act(async () => result.current.openProject?.());
    expect(mockShowError).toHaveBeenCalledWith('Project unavailable');
    expect(mockOpenChat).not.toHaveBeenCalled();
  });
});
