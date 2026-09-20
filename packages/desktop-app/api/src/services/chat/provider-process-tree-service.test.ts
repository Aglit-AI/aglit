import {
  extractProviderProcessRootsForSession,
  isProviderProcessCommand,
} from './provider-process-tree-service';

describe('provider process tree session matching', () => {
  it('finds the Codex root through its session-scoped MCP child', () => {
    const rows = [
      '120 10 120 /opt/aglit/codex exec --json -',
      '121 120 121 /opt/aglit/node /opt/aglit/mcp-stdio-server.js --agent-id root-agent --session-id target-session',
      '122 121 122 /opt/aglit/codex-code-mode-host',
    ].join('\n');

    expect(extractProviderProcessRootsForSession(rows, 'target-session')).toEqual([
      expect.objectContaining({ pid: 120, parentPid: 10, processGroupId: 120 }),
    ]);
  });

  it('does not match a different session or an unrelated command', () => {
    const rows = [
      '220 10 220 /opt/aglit/codex exec --json -',
      '221 220 221 /opt/aglit/node /opt/aglit/mcp-stdio-server.js --session-id other-session',
      '300 1 300 /usr/bin/node server.js --session-id target-session',
    ].join('\n');

    expect(extractProviderProcessRootsForSession(rows, 'target-session')).toEqual([]);
    expect(isProviderProcessCommand('/usr/bin/node server.js')).toBe(false);
  });
});
