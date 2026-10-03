import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  projectTaskAssignmentPresentation,
  readTaskAssignmentPresentation,
} from './task-assignment-presentation';
import { projectToolExecutionsForChat } from './tool-execution-projection';

it('retains explicit employee navigation scope and repairs only matching legacy session evidence', () => {
  const employee = {
    agentId: 'agle',
    deviceId: 'device',
    workspaceId: 'workspace',
    chatPath: '/employees/device/chats/session',
    result: { sessionId: 'session' },
  };
  const source = { employeeTask: { handoff: { task_id: 'task' }, employee } };
  expect(projectTaskAssignmentPresentation(source)).toMatchObject({
    employeeTask: {
      employee: {
        agentId: 'agle',
        deviceId: 'device',
        workspaceId: 'workspace',
        sessionId: 'session',
      },
    },
  });
  expect(
    projectTaskAssignmentPresentation({
      employeeTask: {
        ...source.employeeTask,
        employee: {
          ...employee,
          chatPath: '/employees/device/chats/session',
        },
      },
    }).navigation
  ).toMatchObject({ kind: 'chat', path: '/employees/device/chats/session' });
  expect(
    (
      projectTaskAssignmentPresentation({
        employeeTask: {
          ...source.employeeTask,
          employee: { ...employee, result: { sessionId: 'other' } },
        },
      }).employeeTask as any
    ).employee.sessionId
  ).toBeUndefined();
});

it('projects a scoped chat destination only when all identifiers match the path', () => {
  const employee = {
    agentId: 'agle',
    deviceId: 'device',
    workspaceId: 'workspace',
    sessionId: 'chat',
    chatPath: '/devices/device/workspaces/workspace/chats/chat',
  };
  const source = { employeeTask: { handoff: { task_id: 'task' }, employee } };
  expect(projectTaskAssignmentPresentation(source)).toMatchObject({
    navigation: {
      kind: 'chat',
      path: employee.chatPath,
      sessionId: employee.sessionId,
      agentId: employee.agentId,
      deviceId: employee.deviceId,
      workspaceId: employee.workspaceId,
    },
  });
  expect(
    projectTaskAssignmentPresentation({
      employeeTask: {
        ...source.employeeTask,
        employee: { ...employee, sessionId: 'another-chat' },
      },
    }).navigation
  ).toBeUndefined();
});

const meta = {
  employeeTask: {
    handoff: {
      task_id: 'task',
      task_name: 'Review acceptance',
      manager_name: 'Mike',
      employee_name: 'Agle',
    },
    manager: { ticketId: 'AGLE-3' },
    employee: { chatPath: '/employees/agle/chats/chat' },
    creationIntent: { arguments: { description: 'large private prompt' } },
    delegation: { requestedByEmail: 'private@example.com' },
    latestResult: { nested: 'full response' },
  },
};

it('retains assignment presentation in lightweight projection without nested execution data', () => {
  const [result] = projectToolExecutionsForChat(
    [{ metadata: projectTaskAssignmentPresentation(meta) } as any],
    false
  );
  expect(result.metadata?.employeeTask).toMatchObject({
    handoff: meta.employeeTask.handoff,
    employee: meta.employeeTask.employee,
  });
  expect(JSON.stringify(result)).not.toMatch(/private|full response|creationIntent/);
});

it('hydrates only the exact session-owned matching task audit artifact', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'assignment-presentation-'));
  try {
    const sessionPath = path.join(root, 'session');
    await fs.mkdir(path.join(sessionPath, 'tool-use'), { recursive: true });
    const filename = path.join(sessionPath, 'tool-use', 'timestamp_execution.json');
    const args = { action: 'run', employee_id: 'agle' };
    const artifact = {
      request: { toolName: 'p1_task', arguments: args },
      response: { _meta: meta },
    };
    await fs.writeFile(filename, JSON.stringify(artifact));
    const options = {
      sessionPath,
      toolUseFilePath: filename,
      executionId: 'execution',
      toolName: 'p1_task',
      arguments: args,
    };
    expect(await readTaskAssignmentPresentation(options)).toEqual(
      projectTaskAssignmentPresentation(meta)
    );
    expect(await readTaskAssignmentPresentation({ ...options, executionId: 'other' })).toEqual({});
    expect(
      await readTaskAssignmentPresentation({
        ...options,
        arguments: { ...args, employee_id: 'other' },
      })
    ).toEqual({});
    const outside = path.join(root, 'outside_execution.json');
    await fs.writeFile(outside, JSON.stringify(artifact));
    expect(await readTaskAssignmentPresentation({ ...options, toolUseFilePath: outside })).toEqual(
      {}
    );
    await fs.unlink(filename);
    await fs.symlink(outside, filename);
    expect(await readTaskAssignmentPresentation(options)).toEqual({});
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
