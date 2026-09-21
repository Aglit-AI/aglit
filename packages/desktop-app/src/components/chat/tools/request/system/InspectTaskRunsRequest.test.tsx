import fs from 'node:fs';
import path from 'node:path';

const source = fs.readFileSync(path.resolve(__dirname, './index.tsx'), 'utf8');

describe('InspectTaskRunsRequest', () => {
  it('prioritizes resolved task context and keeps identifiers secondary', () => {
    expect(source).toContain(
      "title={taskName ?? (isSingleRun ? 'Inspect Task Run' : 'Inspect Task Runs')}"
    );
    expect(source).toContain("{ label: 'Task ID', value: taskId, mono: true }");
    expect(source).toContain("{ label: 'Run ID', value: runId, mono: true }");
    expect(source).toContain('{runSummary}');
    expect(source).toContain('{taskDescription}');
  });

  it('supports canonical snake-case identifiers', () => {
    expect(source).toContain('args.taskId ?? args.task_id');
    expect(source).toContain('args.runId ?? args.run_id');
  });
});
