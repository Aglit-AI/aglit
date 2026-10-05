import type { Task } from '@aglit-ai/types';
import { container } from 'tsyringe';
import { FileStorageManager } from '../core/file-storage-manager';
import { readSessionConfig } from '../chat/chat-history-service';
import { assertEmployeeChatDispatch, assertLocalEmployeeChatTarget } from './employee-chat-target';

jest.mock('tsyringe', () => ({ container: { resolve: jest.fn() } }));
jest.mock('../core/file-storage-manager', () => ({ FileStorageManager: class {} }));
jest.mock('../chat/chat-history-service', () => ({ readSessionConfig: jest.fn() }));
jest.mock('../task/task-service', () => ({ TaskService: class {} }));
jest.mock('../remote/remote-access-service', () => ({ RemoteAccessService: class {} }));

const input = () => ({
  task: {
    id: 'task',
    workspaceId: 'workspace',
    status: 'paused',
    delegatedExecution: {
      role: 'employee',
      taskId: 'task',
      employeeAgentId: 'employee',
      employeeDeviceId: 'employee-device',
      managerAgentId: 'manager',
      managerDeviceId: 'manager-device',
      originSessionId: 'manager-session',
    },
  } as Task,
  workspaceId: 'workspace',
  sourceAgentId: 'employee',
  runtimeDeviceId: 'employee-device',
  targetAgentId: 'manager',
  targetSessionId: 'manager-session',
});

describe('persisted employee dispatch scope', () => {
  const context = { id: 'execution', agentId: 'employee', sessionId: 'employee-session' };
  const getTask = jest.fn();
  const previousRemoteDevice = process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID;
  const previousManagedDevice = process.env.AGLIT_MANAGED_DEVICE_ID;

  beforeEach(() => {
    jest.clearAllMocks();
    delete process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID;
    delete process.env.AGLIT_MANAGED_DEVICE_ID;
    (container.resolve as jest.Mock).mockImplementation(service =>
      service === FileStorageManager
        ? { getFullFilePath: (parts: string[]) => parts.join('/') }
        : { getTask, getRegisteredDeviceId: async () => 'employee-device' }
    );
    (readSessionConfig as jest.Mock).mockReturnValue({ taskId: 'task', workspaceId: 'workspace' });
    getTask.mockResolvedValue(input().task);
  });

  afterEach(() => {
    if (previousRemoteDevice === undefined) delete process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID;
    else process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID = previousRemoteDevice;
    if (previousManagedDevice === undefined) delete process.env.AGLIT_MANAGED_DEVICE_ID;
    else process.env.AGLIT_MANAGED_DEVICE_ID = previousManagedDevice;
  });

  it.each(['send_message', 'queue_message'])('rejects the remote manager for %s', async action => {
    await expect(
      assertEmployeeChatDispatch(
        {
          action,
          agent_id: 'manager',
          session_id: 'manager-session',
        },
        context
      )
    ).rejects.toThrow('remote manager device');
    expect(readSessionConfig).toHaveBeenCalledWith('agents/employee/sessions/employee-session');
    expect(getTask).toHaveBeenCalledWith('task');
  });

  it('rejects creation with the remote manager origin ID', async () => {
    await expect(
      assertEmployeeChatDispatch(
        {
          create_session_id: 'manager-session',
        },
        context
      )
    ).rejects.toThrow('remote manager device');
  });

  it('denies missing caller session configuration without looking up another task', async () => {
    (readSessionConfig as jest.Mock).mockReturnValue(null);
    await expect(assertEmployeeChatDispatch({}, context)).rejects.toThrow('caller session scope');
    expect(getTask).not.toHaveBeenCalled();
  });

  it('denies a missing persisted task', async () => {
    getTask.mockResolvedValue(null);
    await expect(assertEmployeeChatDispatch({}, context)).rejects.toThrow('caller task scope');
  });

  it('preserves ordinary non-task local chat dispatch', async () => {
    (readSessionConfig as jest.Mock).mockReturnValue({ workspaceId: 'workspace' });
    await expect(assertEmployeeChatDispatch({}, context)).resolves.toBeUndefined();
    expect(getTask).not.toHaveBeenCalled();
  });

  it('does not read any target session as authorization', async () => {
    await expect(
      assertEmployeeChatDispatch(
        {
          agent_id: 'manager',
          session_id: 'local-duplicate',
        },
        context
      )
    ).rejects.toThrow('remote manager device');
    expect(readSessionConfig).toHaveBeenCalledTimes(1);
  });
});

describe('employee chat target admission', () => {
  it('rejects delegated metadata without the persisted canonical binding', () => {
    const scope = input();
    delete scope.task.delegatedExecution;
    scope.task.sequence = {
      tool: {
        config: { metadata: { employeeTaskDelegation: { sourceDeviceId: 'manager-device' } } },
      },
    } as Task['sequence'];
    expect(() => assertLocalEmployeeChatTarget(scope)).toThrow(
      'scope is unavailable or inconsistent'
    );
  });
  it('rejects remote manager routing even when the same IDs exist locally', () => {
    expect(() => assertLocalEmployeeChatTarget(input())).toThrow('remote manager device');
  });

  it('rejects a manager agent with another session or no session', () => {
    for (const targetSessionId of ['other-session', undefined]) {
      expect(() => assertLocalEmployeeChatTarget({ ...input(), targetSessionId })).toThrow(
        'remote manager device'
      );
    }
  });

  it('rejects the manager session even with a different agent hint', () => {
    expect(() => assertLocalEmployeeChatTarget({ ...input(), targetAgentId: 'employee' })).toThrow(
      'remote manager device'
    );
  });

  it.each(['workspaceId', 'sourceAgentId', 'runtimeDeviceId'] as const)(
    'rejects mismatched %s',
    field => {
      expect(() => assertLocalEmployeeChatTarget({ ...input(), [field]: 'wrong' })).toThrow(
        'scope is unavailable or inconsistent'
      );
    }
  );

  it.each(['managerDeviceId', 'managerAgentId', 'originSessionId', 'taskId'] as const)(
    'rejects missing delegated %s',
    field => {
      const scope = input();
      scope.task.delegatedExecution![field] = '';
      expect(() => assertLocalEmployeeChatTarget(scope)).toThrow(
        'scope is unavailable or inconsistent'
      );
    }
  );

  it('leaves same-device coordination to existing authorization', () => {
    const scope = input();
    scope.task.delegatedExecution!.managerDeviceId = scope.runtimeDeviceId;
    expect(() => assertLocalEmployeeChatTarget(scope)).not.toThrow();
  });

  it('preserves the employee task chat and does not mutate pause or identity state', () => {
    const scope = input();
    const original = JSON.stringify(scope);
    expect(() => assertLocalEmployeeChatTarget(scope)).toThrow();
    expect(JSON.stringify(scope)).toBe(original);
    expect(() =>
      assertLocalEmployeeChatTarget({
        ...scope,
        targetAgentId: 'employee',
        targetSessionId: 'employee-session',
      })
    ).not.toThrow();
  });
});
