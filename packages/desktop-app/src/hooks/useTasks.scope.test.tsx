import React from 'react';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';

import { useRemoteScopeStore } from '../stores/remoteScopeStore';
import { requireTouchId, shouldRequireTouchId } from '../utils/touchId';
import { subscribeTaskChanges } from './internal/taskChangesSubscription';
import {
  type Task,
  type TaskActionScope,
  dedupeTasks,
  useCancelTask,
  useCreateTask,
  useRunTask,
  useTasks,
  useUpdateTask,
} from './useTasks';
import { executeTool } from './useToolsAPI';

jest.mock('./internal/taskChangesSubscription', () => ({
  subscribeTaskChanges: jest.fn(() => jest.fn()),
}));

jest.mock('./useToolsAPI', () => ({ executeTool: jest.fn() }));
jest.mock('../api/runtime-api', () => ({
  runtimeAPI: { checkAuth: jest.fn() },
}));
jest.mock('../config/api', () => ({
  getRemoteDeviceId: () => 'worker-device',
}));
jest.mock('../config/remote-runtime', () => ({
  getRemoteRuntime: () => ({ authReady: true }),
  hasRemoteWorkspaceContext: () => mockRemote,
}));
jest.mock('../stores/remoteScopeStore', () => ({
  useRemoteScopeStore: jest.fn(),
}));
jest.mock('../utils/touchId', () => ({
  shouldRequireTouchId: jest.fn(() => false),
  requireTouchId: jest.fn(),
}));
jest.mock('./useDocumentVisibility', () => ({
  useDocumentVisibility: () => true,
}));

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

describe('canonical delegated task mirrors', () => {
  const identity = {
    managerEmployeeId: 'manager',
    managerDeviceId: 'manager-device',
    managerAgentId: 'manager-agent',
    employeeId: 'worker',
    employeeDeviceId: 'worker-device',
    employeeAgentId: 'worker-agent',
    taskId: 'et-shared',
    originSessionId: 'origin-session',
  };
  const manager = {
    id: 'et-shared',
    workspaceId: 'workspace-a',
    name: 'Canonical manager task',
    __remoteDeviceId: 'manager-device',
    __remoteWorkspaceId: 'workspace-a',
    delegatedExecution: { ...identity, role: 'manager' },
  } as unknown as Task;
  const worker = {
    ...manager,
    name: 'Employee execution',
    __remoteDeviceId: 'worker-device',
    delegatedExecution: { ...identity, role: 'employee' },
  } as Task;

  it('shows one manager row only for an exact signed-device identity match', () => {
    expect(dedupeTasks([worker, manager])).toEqual([manager]);
    expect(dedupeTasks([manager, worker])).toEqual([manager]);
  });

  it('retains distinct tasks when ownership, workspace, or device provenance differs', () => {
    for (const changed of [
      {
        ...worker,
        delegatedExecution: {
          ...worker.delegatedExecution,
          originSessionId: 'other',
        },
      },
      {
        ...worker,
        delegatedExecution: { ...worker.delegatedExecution, role: 'manager' },
      },
      { ...worker, __remoteDeviceId: 'other-device' },
      { ...worker, __remoteAgentId: 'other-agent' },
      {
        ...worker,
        workspaceId: 'workspace-b',
        __remoteWorkspaceId: 'workspace-b',
      },
      { ...worker, workspaceId: undefined, __remoteWorkspaceId: undefined },
    ]) {
      expect(dedupeTasks([manager, changed as Task])).toHaveLength(2);
    }
    expect(
      dedupeTasks([
        {
          ...manager,
          workspaceId: undefined,
          __remoteWorkspaceId: undefined,
        } as Task,
        {
          ...worker,
          workspaceId: undefined,
          __remoteWorkspaceId: undefined,
        } as Task,
      ])
    ).toHaveLength(2);
  });
});
const mockExecute = executeTool as jest.Mock;
let mockRemote = false;
let mockIdentityState = {
  authReady: true,
  cacheEpoch: 0,
  activeContext: { authenticatedEmail: 'first@example.com' } as {
    authenticatedEmail: string;
  } | null,
};
const clients: QueryClient[] = [];
const wrapper = () => {
  const client = new QueryClient({
    defaultOptions: {
      mutations: { retry: false },
      queries: { retry: false, gcTime: 0 },
    },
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
    () =>
      actions.update({
        taskId: 'canonical-task',
        updates: { name: 'Update scoped task' },
      }),
    () => actions.run({ taskId: 'canonical-task' }),
    () => actions.cancel('canonical-task'),
  ])
    await expect(invoke()).rejects.toThrow('Task employees must finish loading');
};

beforeEach(() => {
  (subscribeTaskChanges as jest.Mock).mockClear();
  mockRemote = false;
  mockIdentityState = {
    authReady: true,
    cacheEpoch: 0,
    activeContext: { authenticatedEmail: 'first@example.com' },
  };
  localStorage.clear();
  mockExecute.mockReset();
  (useRemoteScopeStore as unknown as jest.Mock).mockImplementation(selector =>
    selector(mockIdentityState)
  );
  (shouldRequireTouchId as jest.Mock).mockReturnValue(false);
  (requireTouchId as jest.Mock).mockReset();
});
afterEach(() => clients.splice(0).forEach(client => client.clear()));

describe('authenticated task cache boundaries', () => {
  it('loads the requested employee without a client workspace ID and retains server scope', async () => {
    mockRemote = true;
    mockExecute.mockResolvedValue({
      success: true,
      data: {
        tasks: [
          {
            id: 'team-task',
            name: 'Team task',
            workspaceId: 'server-team',
            status: 'active',
            trigger: [],
            sequence: {},
          },
        ],
      },
    });
    const { result } = renderHook(
      () =>
        useTasks({
          scopes: [
            {
              deviceId: 'manager-device',
              workspaceId: '',
              agentId: 'manager-agent',
            },
          ],
          live: true,
        }),
      { wrapper: wrapper() }
    );
    await waitFor(() => expect(result.current.data[0]?.id).toBe('team-task'));
    expect(mockExecute.mock.calls[0][0].deviceId).toBe('manager-device');
    expect(mockExecute.mock.calls[0][0].workspaceId).toBeUndefined();
    expect(result.current.data[0]).toMatchObject({
      __remoteWorkspaceId: 'server-team',
    });
    expect(subscribeTaskChanges).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ deviceId: 'manager-device', workspaceId: '' }),
      expect.any(Function)
    );
  });
  const task = (id: string) => ({
    id,
    name: id,
    status: 'active',
    trigger: [],
    sequence: {},
  });
  it('refreshes a live list on streamed changes and releases its subscription', async () => {
    const release = jest.fn();
    let change!: () => void;
    (subscribeTaskChanges as jest.Mock).mockImplementation((_identity, _scope, callback) => {
      change = callback;
      return release;
    });
    mockExecute.mockResolvedValue({
      success: true,
      data: { tasks: [task('before')] },
    });
    const { result, unmount } = renderHook(() => useTasks({ live: true, scopes: [managerScope] }), {
      wrapper: wrapper(),
    });
    await waitFor(() => expect(result.current.data[0]?.id).toBe('before'));
    expect(subscribeTaskChanges).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        deviceId: 'manager-device',
        workspaceId: 'workspace-a',
      }),
      expect.any(Function)
    );
    mockExecute.mockResolvedValue({
      success: true,
      data: { tasks: [task('after')] },
    });
    act(() => change());
    await waitFor(() => expect(result.current.data[0]?.id).toBe('after'));
    unmount();
    expect(release).toHaveBeenCalledTimes(1);
  });
  it('refreshes after an invalidation arrives during the initial list fetch', async () => {
    let change!: () => void;
    let finishInitial!: (value: unknown) => void;
    (subscribeTaskChanges as jest.Mock).mockImplementation((_identity, _scope, callback) => {
      change = callback;
      return jest.fn();
    });
    mockExecute
      .mockImplementationOnce(
        () =>
          new Promise(resolve => {
            finishInitial = resolve;
          })
      )
      .mockResolvedValue({ success: true, data: { tasks: [task('after')] } });
    const { result } = renderHook(() => useTasks({ live: true, scopes: [managerScope] }), {
      wrapper: wrapper(),
    });
    await waitFor(() => expect(mockExecute).toHaveBeenCalledTimes(1));
    act(() => change());
    await waitFor(() =>
      expect(clients[clients.length - 1].getQueryCache().getAll()[0].state.isInvalidated).toBe(true)
    );
    expect(mockExecute).toHaveBeenCalledTimes(1);
    await act(async () => {
      finishInitial({ success: true, data: { tasks: [task('before')] } });
    });
    await waitFor(() => expect(result.current.data[0]?.id).toBe('after'));
    expect(mockExecute).toHaveBeenCalledTimes(2);
    for (const [request] of mockExecute.mock.calls) {
      expect(request).toEqual(
        expect.objectContaining({
          deviceId: managerScope.deviceId,
          workspaceId: managerScope.workspaceId,
          args: expect.objectContaining({ action: 'list' }),
        })
      );
    }
  });
  it('publishes a successful employee while a second employee fails and retries only that scope', async () => {
    mockRemote = true;
    mockExecute.mockImplementation(async ({ deviceId }) =>
      deviceId === 'worker-device'
        ? { success: false, error: 'Forbidden' }
        : { success: true, data: { tasks: [task('manager-task')] } }
    );
    const { result } = renderHook(() => useTasks({ scopes: [managerScope, workerScope] }), {
      wrapper: wrapper(),
    });
    await waitFor(() => expect(result.current.errors).toHaveLength(1));
    expect(result.current.data.map(row => row.id)).toEqual(['manager-task']);
    expect(result.current.errors[0].scope.deviceId).toBe('worker-device');
    mockExecute.mockClear();
    await act(async () => {
      await result.current.errors[0].retry();
    });
    expect(mockExecute.mock.calls.map(([request]) => request.deviceId)).toEqual(['worker-device']);
  });
  it('does not publish a late old-scope response after a workspace switch', async () => {
    let finishOld!: (value: unknown) => void;
    mockExecute.mockImplementation(({ workspaceId }) =>
      workspaceId === 'workspace-a'
        ? new Promise(resolve => {
            finishOld = resolve;
          })
        : Promise.resolve({
            success: true,
            data: { tasks: [task('new-task')] },
          })
    );
    const { result, rerender } = renderHook(
      ({ workspaceId }) => useTasks({ ...managerScope, workspaceId }),
      {
        initialProps: { workspaceId: 'workspace-a' },
        wrapper: wrapper(),
      }
    );
    await waitFor(() => expect(finishOld).toBeDefined());
    rerender({ workspaceId: 'workspace-b' });
    await waitFor(() => expect(result.current.data.map(row => row.id)).toEqual(['new-task']));
    await act(async () => {
      finishOld({ success: true, data: { tasks: [task('old-task')] } });
    });
    expect(result.current.data.map(row => row.id)).toEqual(['new-task']);
  });
  it('hides caches on signout and partitions account switches even with stale runtime authReady', async () => {
    mockRemote = true;
    mockExecute.mockResolvedValue({
      success: true,
      data: { tasks: [task('first-account')] },
    });
    const { result, rerender } = renderHook(() => useTasks(managerScope), {
      wrapper: wrapper(),
    });
    await waitFor(() => expect(result.current.data).toHaveLength(1));
    mockIdentityState = {
      authReady: false,
      cacheEpoch: 1,
      activeContext: null,
    };
    rerender();
    expect(result.current.data).toEqual([]);
    mockExecute.mockImplementation(() => new Promise(() => {}));
    mockIdentityState = {
      authReady: true,
      cacheEpoch: 2,
      activeContext: { authenticatedEmail: 'second@example.com' },
    };
    rerender();
    expect(result.current.data).toEqual([]);
  });
  it('does not hydrate persisted tasks before authenticated identity or retain an authoritative empty list', async () => {
    mockRemote = true;
    const key =
      'aglit-remote-tasks-v3-' +
      JSON.stringify(['first@example.com', 'manager-device', 'workspace-a', 'manager-agent']);
    localStorage.setItem(key, JSON.stringify({ tasks: [task('persisted')], savedAt: Date.now() }));
    mockIdentityState.activeContext = null;
    mockIdentityState.authReady = false;
    mockExecute.mockResolvedValue({ success: true, data: { tasks: [] } });
    const { result, rerender } = renderHook(() => useTasks(managerScope), {
      wrapper: wrapper(),
    });
    expect(result.current.data).toEqual([]);
    expect(mockExecute).not.toHaveBeenCalled();
    mockIdentityState.activeContext = {
      authenticatedEmail: 'first@example.com',
    };
    mockIdentityState.authReady = true;
    rerender();
    await waitFor(() => expect(localStorage.getItem(key)).toBeNull());
    await waitFor(() => expect(result.current.data).toEqual([]));
  });
});

describe('task List contract', () => {
  it('loads every page using only canonical List schema fields with legacy client scope', async () => {
    const fs = require('node:fs');
    const path = require('node:path');
    const schema = require(
      path.join(path.dirname(require.resolve('yaml/package.json')), 'dist/index.js')
    ).parse(
      fs.readFileSync(
        path.resolve(__dirname, '../../../types/schema/tool-schemas/task/list.yaml'),
        'utf8'
      )
    ).$defs.P1TaskListInput;
    const validate = new (require('ajv'))({ strict: false, validateFormats: false }).compile(
      schema
    );
    expect(validate({ action: 'list', strict_workspace_scope: true })).toBe(false);
    mockExecute.mockImplementation(async request => {
      if (!validate(request.args)) {
        return { success: false, error: JSON.stringify(validate.errors) };
      }
      expect(request).toMatchObject({
        deviceId: managerScope.deviceId,
        agentId: managerScope.agentId,
      });
      const secondPage = request.args.cursor === 'next-page';
      return {
        success: true,
        data: {
          hasMore: !secondPage,
          tasks: [
            { id: secondPage ? 'second-task' : 'first-task', name: 'Task', status: 'active' },
          ],
          ...(secondPage ? {} : { nextCursor: 'next-page' }),
        },
      };
    });
    const { result } = renderHook(() => useTasks({ scopes: [managerScope], live: false }), {
      wrapper: wrapper(),
    });
    await waitFor(() => expect(result.current.data).toHaveLength(2));
    expect(mockExecute).toHaveBeenCalledTimes(2);
    expect(mockExecute.mock.calls[1][0].args.cursor).toBe('next-page');
  });
});

describe('task Run contract', () => {
  it('starts a scoped task using only fields admitted by the strict Run schema', async () => {
    const fs = require('node:fs');
    const path = require('node:path');
    const schema = require(
      path.join(path.dirname(require.resolve('yaml/package.json')), 'dist/index.js')
    ).parse(
      fs.readFileSync(
        path.resolve(__dirname, '../../../types/schema/tool-schemas/task/run.yaml'),
        'utf8'
      )
    ).$defs.P1TaskRunInput;
    const validate = new (require('ajv'))({ strict: false, validateFormats: false }).compile(
      schema
    );
    mockExecute.mockImplementation(async request => {
      expect(validate(request.args)).toBe(true);
      expect(request).toMatchObject({
        deviceId: managerScope.deviceId,
        agentId: managerScope.agentId,
        args: { action: 'run', taskId: 'canonical-task' },
      });
      return {
        success: true,
        data: { runId: 'run-started', sessionId: 'chat-started', agentId: managerScope.agentId },
      };
    });
    const { result } = renderHook(() => useRunTask(managerScope), { wrapper: wrapper() });
    await act(async () => {
      await expect(
        result.current.mutateAsync({
          taskId: 'canonical-task',
          workspaceId: managerScope.workspaceId,
          defaultWorkspaceId: managerScope.workspaceId,
        })
      ).resolves.toMatchObject({ runId: 'run-started', sessionId: 'chat-started' });
    });
    expect(mockExecute).toHaveBeenCalledTimes(1);
    expect(
      validate({ action: 'run', taskId: 'canonical-task', default_workspace_id: 'workspace-a' })
    ).toBe(false);
  });

  it.each(['workspaceId', 'defaultWorkspaceId'])(
    'ignores retired %s and dispatches only Run schema fields',
    async field => {
      mockExecute.mockResolvedValue({
        success: true,
        data: { runId: 'run-started', sessionId: 'chat-started', agentId: managerScope.agentId },
      });
      const { result } = renderHook(() => useRunTask(managerScope), { wrapper: wrapper() });
      await act(async () => {
        await expect(
          result.current.mutateAsync({ taskId: 'canonical-task', [field]: 'workspace-b' })
        ).resolves.toMatchObject({ runId: 'run-started' });
      });
      expect(mockExecute).toHaveBeenCalledTimes(1);
      expect(mockExecute.mock.calls[0][0].args).not.toHaveProperty(field);
    }
  );
});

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
      pending = result.current.update({
        taskId: 'canonical-task',
        updates: { name: 'Updated' },
      });
    });
    await waitFor(() => expect(requireTouchId).toHaveBeenCalledTimes(1));
    rerender({
      scope: { ...managerScope, workspaceId: 'workspace-b' },
      ready: true,
    });
    await act(async () => {
      finishAuth({ success: true });
      await expect(pending).rejects.toThrow('The task workspace changed');
    });
    expect(mockExecute).not.toHaveBeenCalled();
  });

  it('dispatches to the explicit manager after directory resolution', async () => {
    mockExecute.mockResolvedValue({
      success: true,
      data: { action: 'cancel', cancelled: true },
    });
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

  it('cancels and resolves the employee task in its original device and agent scope', async () => {
    mockExecute.mockImplementation(async ({ args }) => ({
      success: true,
      data:
        args.action === 'cancel'
          ? { action: 'cancel', cancelled: true }
          : {
              task: {
                id: 'employee-task',
                name: 'Hourly Standup',
                status: 'completed',
              },
            },
    }));
    const { result } = renderHook(useActions, {
      initialProps: { scope: managerScope, ready: true },
      wrapper: wrapper(),
    });
    await act(async () => {
      await result.current.cancel({
        taskId: 'employee-task',
        deviceId: workerScope.deviceId,
        agentId: workerScope.agentId,
      });
      await result.current.update({
        taskId: 'employee-task',
        updates: { status: 'completed', resolution: 'cancelled' },
        deviceId: workerScope.deviceId,
        agentId: workerScope.agentId,
      });
    });
    expect(mockExecute).toHaveBeenCalledTimes(2);
    for (const [request] of mockExecute.mock.calls) {
      expect(request).toEqual(expect.objectContaining(workerScope));
      expect(request.args.taskId).toBe('employee-task');
      expect(request.args).not.toHaveProperty('deviceId');
      expect(request.args).not.toHaveProperty('agentId');
    }
  });
});

describe('Tasks list request scope', () => {
  it('queries Projects independently without filtering status or activity dates', async () => {
    mockExecute.mockResolvedValue({
      success: true,
      data: { tasks: [], hasMore: false },
    });

    renderHook(() => useTasks({ enabled: true, scopes: [managerScope], kind: 'project' }), {
      wrapper: wrapper(),
    });

    await waitFor(() => expect(mockExecute).toHaveBeenCalledTimes(1));
    expect(mockExecute.mock.calls[0]?.[0]?.args).toEqual(
      expect.objectContaining({
        action: 'list',
        kind: 'project',
        limit: 100,
      })
    );
    expect(mockExecute.mock.calls[0]?.[0]?.args).not.toHaveProperty('status');
    expect(mockExecute.mock.calls[0]?.[0]?.args).not.toHaveProperty('range_start');
  });

  it('keeps workspace routing in the authenticated envelope and sends only schema fields', async () => {
    mockExecute.mockResolvedValue({
      success: true,
      data: { tasks: [], hasMore: false },
    });

    renderHook(() => useTasks({ enabled: true, scopes: [managerScope] }), {
      wrapper: wrapper(),
    });

    await waitFor(() => expect(mockExecute).toHaveBeenCalledTimes(1));
    expect(mockExecute).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: 'workspace-a',
        args: expect.objectContaining({
          action: 'list',
        }),
      })
    );
    expect(mockExecute.mock.calls[0]?.[0]?.args).not.toHaveProperty('workspaceId');
    expect(mockExecute.mock.calls[0]?.[0]?.args).not.toHaveProperty('strict_workspace_scope');
  });
});
