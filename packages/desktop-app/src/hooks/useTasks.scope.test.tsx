import React from 'react';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';

import { useRemoteScopeStore } from '../stores/remoteScopeStore';
import { requireTouchId, shouldRequireTouchId } from '../utils/touchId';
import {
  type TaskActionScope,
  useCancelTask,
  useCreateTask,
  useRunTask,
  useTasks,
  useUpdateTask,
} from './useTasks';
import { executeTool } from './useToolsAPI';

jest.mock('./useToolsAPI', () => ({ executeTool: jest.fn() }));
jest.mock('../api/runtime-api', () => ({ runtimeAPI: { checkAuth: jest.fn() } }));
jest.mock('../config/api', () => ({ getRemoteDeviceId: () => 'worker-device' }));
jest.mock('../config/remote-runtime', () => ({
  getRemoteRuntime: () => ({}),
  hasRemoteWorkspaceContext: () => false,
}));
jest.mock('../stores/remoteScopeStore', () => ({ useRemoteScopeStore: jest.fn() }));
jest.mock('../utils/touchId', () => ({
  shouldRequireTouchId: jest.fn(() => false),
  requireTouchId: jest.fn(),
}));
jest.mock('./useDocumentVisibility', () => ({ useDocumentVisibility: () => true }));

const managerScope: TaskActionScope = {
  deviceId: 'manager-device',
  workspaceId: 'workspace-a',
  agentId: 'manager-agent',
};
const workerScope: TaskActionScope = {
  deviceId: 'worker-device',
  workspaceId: 'workspace-a',
  agentId: 'worker-agent',
};
const mockExecute = executeTool as jest.Mock;
const clients: QueryClient[] = [];
const wrapper = () => {
  const client = new QueryClient({
    defaultOptions: { mutations: { retry: false }, queries: { retry: false, gcTime: 0 } },
  });
  clients.push(client);
  return ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
};
const useActions = ({ scope, ready }: { scope: TaskActionScope; ready: boolean }) => ({
  create: useCreateTask(scope, ready).mutateAsync,
  update: useUpdateTask(scope, ready).mutateAsync,
  run: useRunTask(scope, ready).mutateAsync,
  cancel: useCancelTask(scope, ready).mutateAsync,
});
const invokeAll = async (actions: ReturnType<typeof useActions>) => {
  for (const invoke of [
    () => actions.create({ name: 'Create scoped task' }),
    () => actions.update({ taskId: 'canonical-task', updates: { name: 'Update scoped task' } }),
    () => actions.run({ taskId: 'canonical-task' }),
    () => actions.cancel('canonical-task'),
  ])
    await expect(invoke()).rejects.toThrow('Task employees must finish loading');
};

beforeEach(() => {
  mockExecute.mockReset();
  (useRemoteScopeStore as unknown as jest.Mock).mockImplementation(selector =>
    selector({ authReady: true })
  );
  (shouldRequireTouchId as jest.Mock).mockReturnValue(false);
  (requireTouchId as jest.Mock).mockReset();
});
afterEach(() => clients.splice(0).forEach(client => client.clear()));

describe('Tasks mutation directory readiness', () => {
  it.each(['loading', 'error'])('blocks every action while directory is %s', async () => {
    const { result } = renderHook(useActions, {
      initialProps: { scope: workerScope, ready: false },
      wrapper: wrapper(),
    });
    await act(async () => invokeAll(result.current));
    expect(mockExecute).not.toHaveBeenCalled();
    expect(requireTouchId).not.toHaveBeenCalled();
  });

  it('blocks stale dialog callbacks when a resolved directory becomes unavailable', async () => {
    const { result, rerender } = renderHook(useActions, {
      initialProps: { scope: managerScope, ready: true },
      wrapper: wrapper(),
    });
    const staleActions = result.current;
    rerender({ scope: workerScope, ready: false });
    await act(async () => invokeAll(staleActions));
    expect(mockExecute).not.toHaveBeenCalled();
  });

  it('rechecks readiness after an in-flight authentication prompt', async () => {
    let finishAuth!: (value: { success: boolean }) => void;
    (shouldRequireTouchId as jest.Mock).mockReturnValue(true);
    (requireTouchId as jest.Mock).mockImplementation(
      () =>
        new Promise(resolve => {
          finishAuth = resolve;
        })
    );
    const { result, rerender } = renderHook(useActions, {
      initialProps: { scope: managerScope, ready: true },
      wrapper: wrapper(),
    });
    let pending!: Promise<unknown>;
    await act(async () => {
      pending = result.current.create({ name: 'Create scoped task' });
    });
    await waitFor(() => expect(requireTouchId).toHaveBeenCalledTimes(1));
    rerender({ scope: workerScope, ready: false });
    await act(async () => {
      finishAuth({ success: true });
      await expect(pending).rejects.toThrow('Task employees must finish loading');
    });
    expect(mockExecute).not.toHaveBeenCalled();
  });

  it('rejects a scope switch during authentication even when the next directory is ready', async () => {
    let finishAuth!: (value: { success: boolean }) => void;
    (shouldRequireTouchId as jest.Mock).mockReturnValue(true);
    (requireTouchId as jest.Mock).mockImplementation(
      () =>
        new Promise(resolve => {
          finishAuth = resolve;
        })
    );
    const { result, rerender } = renderHook(useActions, {
      initialProps: { scope: managerScope, ready: true },
      wrapper: wrapper(),
    });
    let pending!: Promise<unknown>;
    await act(async () => {
      pending = result.current.update({ taskId: 'canonical-task', updates: { name: 'Updated' } });
    });
    await waitFor(() => expect(requireTouchId).toHaveBeenCalledTimes(1));
    rerender({ scope: { ...managerScope, workspaceId: 'workspace-b' }, ready: true });
    await act(async () => {
      finishAuth({ success: true });
      await expect(pending).rejects.toThrow('The task workspace changed');
    });
    expect(mockExecute).not.toHaveBeenCalled();
  });

  it('dispatches to the explicit manager after directory resolution', async () => {
    mockExecute.mockResolvedValue({ success: true, data: { action: 'cancel', cancelled: true } });
    const { result, rerender } = renderHook(useActions, {
      initialProps: { scope: workerScope, ready: false },
      wrapper: wrapper(),
    });
    rerender({ scope: managerScope, ready: true });
    await act(async () => {
      await result.current.cancel('canonical-task');
    });
    expect(mockExecute).toHaveBeenCalledWith(
      expect.objectContaining({
        ...managerScope,
        args: { action: 'cancel', taskId: 'canonical-task' },
      })
    );
  });
});

describe('Tasks list request scope', () => {
  it('keeps workspace routing in the authenticated envelope and sends only schema fields', async () => {
    mockExecute.mockResolvedValue({ success: true, data: { tasks: [], hasMore: false } });

    renderHook(() => useTasks({ enabled: true, scopes: [managerScope] }), {
      wrapper: wrapper(),
    });

    await waitFor(() => expect(mockExecute).toHaveBeenCalledTimes(1));
    expect(mockExecute).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: 'workspace-a',
        args: expect.objectContaining({
          action: 'list',
          strict_workspace_scope: true,
        }),
      })
    );
    expect(mockExecute.mock.calls[0]?.[0]?.args).not.toHaveProperty('workspaceId');
  });
});
