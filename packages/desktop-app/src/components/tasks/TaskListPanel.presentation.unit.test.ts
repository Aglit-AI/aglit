import fs from 'node:fs';
import path from 'node:path';

const source = fs.readFileSync(path.resolve(__dirname, './TaskListPanel.tsx'), 'utf8');

describe('TaskListPanel presentation', () => {
  it('keeps parent relationship metadata out of task-card rows', () => {
    expect(source).not.toContain('getTaskParentId');
    expect(source).not.toContain('Parent {parentIssueKey}');
    expect(source).toContain('Waiting on {blockedByTaskIds.join');
  });

  it('renders delegated repair monitoring in the latest update', () => {
    expect(source).toContain('context?.repairMonitorSummary');
    expect(source).toContain('`${monitorSummary} — ${latestUpdate}`');
  });
});
