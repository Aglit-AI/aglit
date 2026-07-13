import fs from 'node:fs';
import path from 'node:path';

describe('remote route runtime recovery', () => {
  const source = fs.readFileSync(path.resolve(__dirname, './remoteRouteStore.ts'), 'utf8');

  it('does not allow bootstrap to mount a concrete chat without a session id', () => {
    expect(source).toContain("if (nextState.view === 'chat' && !trimString(nextState.sessionId))");
    expect(source).toContain("view: 'new-chat'");
    expect(source).toContain('sessionId: null');
  });
});
