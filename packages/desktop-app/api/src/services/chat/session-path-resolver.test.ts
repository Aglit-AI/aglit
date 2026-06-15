/// <reference types="jest" />
/** @jest-environment node */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { readSessionAgentIdFromPath, resolveSessionPath } from './session-path-resolver';

describe('session-path-resolver', () => {
  let tmpRoot: string;

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'session-path-resolver-'));
  });

  afterEach(() => {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  const createStorageManager = () =>
    ({
      getFullFilePath(parts: string[]) {
        return path.join(tmpRoot, ...parts);
      },
    }) as any;

  it('falls back to legacy agent-scoped sessions and infers agent id from the path', () => {
    const storageManager = createStorageManager();
    const sessionId = 'legacy-session';
    const legacySessionPath = path.join(
      tmpRoot,
      'agents',
      'aglit-agle-agent',
      'sessions',
      sessionId
    );
    fs.mkdirSync(legacySessionPath, { recursive: true });
    fs.writeFileSync(
      path.join(legacySessionPath, 'session-config.json'),
      JSON.stringify({ createdAt: '2026-06-15T07:44:35.683Z' }),
      'utf-8'
    );

    expect(resolveSessionPath(storageManager, { sessionId })).toBe(legacySessionPath);
    expect(readSessionAgentIdFromPath(legacySessionPath)).toBe('aglit-agle-agent');
  });
});
