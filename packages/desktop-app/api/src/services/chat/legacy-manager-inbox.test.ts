import { isLegacyManagerInboxTask } from './legacy-manager-inbox';

describe('legacy manager inbox migration', () => {
  const inbox = { context: 'remote-desktop', remotelyInitiated: true, taskId: 'legacy' };
  it('migrates only the positively identified legacy inbox', () => {
    expect(isLegacyManagerInboxTask(inbox)).toBe(true);
    expect(isLegacyManagerInboxTask(null)).toBe(false);
    expect(isLegacyManagerInboxTask({ taskId: 'real-task' })).toBe(false);
    expect(isLegacyManagerInboxTask({ ...inbox, remotelyInitiated: false })).toBe(false);
  });
  it('never detaches an existing task run even if it inherited remote-desktop context', () => {
    expect(isLegacyManagerInboxTask({ ...inbox, taskRunId: 'original-run' })).toBe(false);
  });
});
