import React from 'react';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';

import { useTaskEmployeeDirectory } from './useTaskEmployeeDirectory';
import { executeTool } from './useToolsAPI';

jest.mock('./useToolsAPI', () => ({ executeTool: jest.fn() }));
jest.mock('../stores/remoteScopeStore', () => ({
  useRemoteScopeStore: (select: (state: unknown) => unknown) =>
    select({
      authReady: true,
      cacheEpoch: 0,
      activeContext: { authenticatedEmail: 'viewer@example.com' },
    }),
}));
jest.mock('../config/remote-runtime', () => ({
  getRemoteRuntime: () => ({ authReady: true }),
  hasRemoteWorkspaceContext: () => true,
}));

const manager = {
  employee_id: 'manager',
  name: 'Manager',
  agent_id: 'shared-agent',
  device_id: 'manager-device',
};
const mike = {
  employee_id: 'mike',
  manager_employee_id: 'manager',
  name: 'Mike',
  agent_id: 'shared-agent',
  device_id: 'mike-device',
};
const mockExecute = executeTool as jest.Mock;
const clients: QueryClient[] = [];
const wrapper = () => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  clients.push(client);
  return ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
};
beforeEach(() => mockExecute.mockReset());
afterEach(() => {
  clients.splice(0).forEach(client => client.clear());
});

describe('task employee directory scope', () => {
  it('loads a team directory without a client workspace ID', async () => {
    mockExecute.mockResolvedValue({
      success: true,
      data: { action: 'list', self: manager, employees: [mike] },
    });
    const { result } = renderHook(
      () =>
        useTaskEmployeeDirectory(
          {
            deviceId: 'manager-device',
            workspaceId: '',
            agentId: 'shared-agent',
          },
          true
        ),
      { wrapper: wrapper() }
    );
    await waitFor(() => expect(result.current.ready).toBe(true));
    expect(mockExecute.mock.calls[0][0].args).toEqual({ action: 'list' });
    expect(result.current.employees.map(employee => employee.employeeId)).toEqual([
      'manager',
      'mike',
    ]);
  });
  it('resolves the manager explicitly from an employee route, with no task-list fanout', async () => {
    mockExecute.mockImplementation(async ({ deviceId }) => ({
      success: true,
      data: {
        success: true,
        action: 'list',
        ...(deviceId === 'mike-device'
          ? { self: mike, manager, employees: [] }
          : { self: manager, employees: [mike] }),
      },
    }));
    const { result } = renderHook(
      () =>
        useTaskEmployeeDirectory(
          {
            deviceId: 'mike-device',
            workspaceId: 'workspace-a',
            agentId: 'shared-agent',
          },
          true
        ),
      { wrapper: wrapper() }
    );
    await waitFor(() => expect(result.current.ready).toBe(true));
    expect(result.current.collectionScope).toEqual({
      deviceId: 'manager-device',
      workspaceId: 'workspace-a',
      agentId: 'shared-agent',
    });
    expect(result.current.sourceEmployee?.employeeId).toBe('mike');
    expect(result.current.employees.map(employee => employee.employeeId)).toEqual([
      'manager',
      'mike',
    ]);
    expect(
      mockExecute.mock.calls.map(([request]) => [
        request.deviceId,
        request.workspaceId,
        request.args,
      ])
    ).toEqual([
      ['mike-device', 'workspace-a', { action: 'list', workspace_id: 'workspace-a' }],
      ['manager-device', 'workspace-a', { action: 'list', workspace_id: 'workspace-a' }],
    ]);
  });
  it('fails closed when the manager directory is inaccessible', async () => {
    mockExecute.mockImplementation(async ({ deviceId }) =>
      deviceId === 'mike-device'
        ? {
            success: true,
            data: { action: 'list', self: mike, manager, employees: [] },
          }
        : { success: false, error: 'Forbidden' }
    );
    const { result } = renderHook(
      () =>
        useTaskEmployeeDirectory(
          {
            deviceId: 'mike-device',
            workspaceId: 'workspace-a',
            agentId: 'shared-agent',
          },
          true
        ),
      { wrapper: wrapper() }
    );
    await waitFor(() => expect(result.current.error).toBeTruthy());
    expect(result.current.ready).toBe(false);
    expect(result.current.employees).toEqual([]);
    expect(result.current.tasksReady).toBe(true);
    expect(result.current.sourceScope.deviceId).toBe('mike-device');
  });
  it('does not carry the previous directory across workspace changes', async () => {
    mockExecute.mockImplementation(async ({ workspaceId }) =>
      workspaceId === 'workspace-a'
        ? {
            success: true,
            data: { action: 'list', self: manager, employees: [mike] },
          }
        : { success: false, error: 'Forbidden' }
    );
    const { result, rerender } = renderHook(
      ({ workspaceId }) =>
        useTaskEmployeeDirectory(
          { deviceId: 'manager-device', workspaceId, agentId: 'shared-agent' },
          true
        ),
      { initialProps: { workspaceId: 'workspace-a' }, wrapper: wrapper() }
    );
    await waitFor(() => expect(result.current.ready).toBe(true));
    rerender({ workspaceId: 'workspace-b' });
    await waitFor(() => expect(result.current.error).toBeTruthy());
    expect(result.current.ready).toBe(false);
    expect(result.current.employees).toEqual([]);
  });
  it('preserves a backend-declared workspace without employee assignments', async () => {
    mockExecute.mockResolvedValue({
      success: true,
      data: { action: 'list', self: null, employees: [] },
    });
    const scope = {
      deviceId: 'personal-device',
      workspaceId: 'workspace-a',
      agentId: 'personal-agent',
    };
    const { result } = renderHook(() => useTaskEmployeeDirectory(scope, true), {
      wrapper: wrapper(),
    });
    await waitFor(() => expect(result.current.ready).toBe(true));
    expect(result.current.collectionScope).toEqual(scope);
    expect(result.current.employees).toEqual([]);
  });
});
