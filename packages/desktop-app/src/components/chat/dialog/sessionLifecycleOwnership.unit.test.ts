import fs from 'node:fs';
import path from 'node:path';

describe('session lifecycle ownership', () => {
  it('does not resurrect inactive runs from persisted tool presentation records', () => {
    const dialogSource = fs.readFileSync(path.join(__dirname, 'ChatDialog.tsx'), 'utf8');
    const lifecycleSource = fs.readFileSync(path.join(__dirname, 'useSessionLifecycle.ts'), 'utf8');

    expect(dialogSource).not.toContain('Reconciling dropped active session state');
    expect(lifecycleSource).not.toContain('if (hasPendingApproval || hasExecutingTool)');
    expect(lifecycleSource).toContain('.getActivityState(normalized.id)');
  });
});
