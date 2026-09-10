import { fingerprintToolRecord } from './toolTimelineFingerprint';

it('invalidates timeline fingerprints when an existing tool gains assignment presentation', () => {
  const tool = { id: 'run', toolName: 'p1_task', result: 'started', metadata: {} } as any;
  const before = fingerprintToolRecord(tool);
  tool.metadata.employeeTask = {
    handoff: { task_id: 'task', manager_name: 'Mike', employee_name: 'Agle' },
    employee: { chatPath: '/devices/agle/workspaces/workspace/chats/chat' },
  };
  const after = fingerprintToolRecord(tool);
  expect(after).not.toBe(before);
  expect(fingerprintToolRecord(tool)).toBe(after);
  tool.metadata.employeeTask.employee.chatPath =
    '/devices/agle/workspaces/workspace/chats/recovered';
  expect(fingerprintToolRecord(tool)).not.toBe(after);
});
