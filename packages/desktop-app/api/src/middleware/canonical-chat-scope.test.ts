import * as fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { assertCanonicalChatScope } from './canonical-chat-scope';

describe('consolidated canonical chat scope', () => {
  let root: string;
  beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'canonical-chat-scope-')); });
  afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });
  const write = (segments: string[], config: unknown) => {
    const directory = path.join(root, ...segments);
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(path.join(directory, 'session-config.json'), JSON.stringify(config));
  };
  const check = () => assertCanonicalChatScope({
    userDataPath: root, sessionId: 'historical-session', authorizedAgentId: 'new-manager',
    authorizedWorkspaceIds: new Set(['workspace-a', 'workspace-a-alias']),
    allowWorkspaceOwnerRepair: true,
  });
  const history = (workspaceId?: string) => {
    write(['sessions', 'historical-session'], { agentId: 'original-manager', workspaceId });
    write(['agents', 'original-manager', 'sessions', 'historical-session'], {
      agentId: 'original-manager', workspaceId,
    });
    fs.mkdirSync(path.join(root, 'agents', 'new-manager', 'sessions', 'historical-session'), { recursive: true });
  };
  it('preserves same-workspace canonical repair despite an empty stale-agent directory', () => {
    history('workspace-a');
    expect(check).not.toThrow();
  });
  it('rejects another workspace before a guessed session can hydrate through its canonical owner', () => {
    history('workspace-b');
    expect(check).toThrow('Session workspace access denied');
  });
  it('does not treat canonical ownership without a workspace as authorization', () => {
    history();
    expect(check).toThrow();
  });
  it('rejects conflicting owner-tree workspace even when canonical scope matches', () => {
    history('workspace-a');
    write(['agents', 'original-manager', 'sessions', 'historical-session'], {
      agentId: 'original-manager', workspaceId: 'workspace-b',
    });
    expect(check).toThrow('Session workspace access denied');
  });
  it('accepts an explicitly authorized workspace alias', () => {
    history('workspace-a-alias');
    expect(check).not.toThrow();
  });
  it('does not extend an agent credential to another canonical owner', () => {
    history('workspace-a');
    expect(() => assertCanonicalChatScope({ userDataPath: root, sessionId: 'historical-session',
      authorizedAgentId: 'new-manager', authorizedWorkspaceIds: new Set(['workspace-a']) })).toThrow('Canonical owner access denied');
  });
  it('rejects malformed persisted scope and path traversal', () => {
    write(['sessions', 'historical-session'], []);
    expect(check).toThrow();
    expect(() => assertCanonicalChatScope({ userDataPath: root, sessionId: '../other',
      authorizedAgentId: 'new-manager', authorizedWorkspaceIds: new Set(['workspace-a']) })).toThrow();
  });
});
