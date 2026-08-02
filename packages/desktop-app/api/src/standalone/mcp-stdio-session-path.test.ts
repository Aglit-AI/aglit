import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { resolveMcpStdioSessionPath } from './mcp-stdio-session-path';

describe('resolveMcpStdioSessionPath', () => {
  let root: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-mcp-session-path-'));
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('prefers an existing agent-scoped session over a legacy global session', async () => {
    const canonical = path.join(root, 'agents', 'agle', 'sessions', 'session-1');
    const legacy = path.join(root, 'sessions', 'session-1');
    fs.mkdirSync(canonical, { recursive: true });
    fs.mkdirSync(legacy, { recursive: true });

    await expect(
      resolveMcpStdioSessionPath({ userDataPath: root, agentId: 'agle', sessionId: 'session-1' })
    ).resolves.toBe(canonical);
  });

  it('redirects an explicit legacy provider path to an existing agent-scoped chat', async () => {
    const canonical = path.join(root, 'agents', 'agle', 'sessions', 'session-1');
    const legacy = path.join(root, 'sessions', 'session-1');
    fs.mkdirSync(canonical, { recursive: true });
    fs.mkdirSync(legacy, { recursive: true });

    await expect(
      resolveMcpStdioSessionPath({
        userDataPath: root,
        agentId: 'agle',
        sessionId: 'session-1',
        explicitSessionPath: legacy,
      })
    ).resolves.toBe(canonical);
  });

  it('preserves a non-legacy explicit session path', async () => {
    const explicit = path.join(root, 'provider-workspaces', 'session-1');

    await expect(
      resolveMcpStdioSessionPath({
        userDataPath: root,
        agentId: 'agle',
        sessionId: 'session-1',
        explicitSessionPath: explicit,
      })
    ).resolves.toBe(explicit);
    expect(fs.statSync(explicit).isDirectory()).toBe(true);
  });

  it('retains legacy fallback when no agent-scoped session exists', async () => {
    const legacy = path.join(root, 'sessions', 'legacy-session');
    fs.mkdirSync(legacy, { recursive: true });

    await expect(
      resolveMcpStdioSessionPath({
        userDataPath: root,
        agentId: 'agle',
        sessionId: 'legacy-session',
      })
    ).resolves.toBe(legacy);
  });

  it('creates new MCP sessions under the owning agent', async () => {
    const expected = path.join(root, 'agents', 'agle', 'sessions', 'new-session');

    await expect(
      resolveMcpStdioSessionPath({ userDataPath: root, agentId: 'agle', sessionId: 'new-session' })
    ).resolves.toBe(expected);
    expect(fs.statSync(expected).isDirectory()).toBe(true);
  });
});
