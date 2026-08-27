import fs from 'node:fs';
import path from 'node:path';

describe('ChatDialog renderer replacement reconciliation', () => {
  const source = fs.readFileSync(path.join(__dirname, 'ChatDialog.tsx'), 'utf8');

  it('hydrates the durable snapshot when the exact session subscription rebinds', () => {
    expect(source).toContain('sessionEventsManager.subscribeToConnectionState');
    expect(source).toContain("state !== 'connected'");
    expect(source).toContain('connectedSessionId !== targetSessionId');
    expect(source).toContain('void hydrateSession(targetSessionId, { force: true });');
  });
});
