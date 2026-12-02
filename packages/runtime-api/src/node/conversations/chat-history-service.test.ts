import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import { ChatHistoryService, readSessionConfig } from './chat-history-service';
import { resetSessionConfigCache } from './session-config-cache';

test('deleting a standalone chat removes its session and invalidates its cached config', async context => {
  const userDataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'standalone-chat-delete-'));
  context.after(() => {
    resetSessionConfigCache();
    fs.rmSync(userDataPath, { recursive: true, force: true });
  });
  const employeeId = randomUUID();
  const sessionId = randomUUID();
  const sessionPath = path.join(userDataPath, 'agents', employeeId, 'sessions', sessionId);
  fs.mkdirSync(sessionPath, { recursive: true });
  fs.writeFileSync(path.join(sessionPath, 'session-config.json'), JSON.stringify({ employeeId }));

  type Dependencies = ConstructorParameters<typeof ChatHistoryService>;
  const storage = {
    userDataPath,
    getFullFilePath: (segments: string[]) => path.join(userDataPath, ...segments),
  } as Dependencies[0];
  const closedSessions: string[] = [];
  const runtime = {
    closeTerminalSession: async (id: string) => { closedSessions.push(id); },
  } as Dependencies[5];
  const history = new ChatHistoryService(storage, {} as Dependencies[1], {} as Dependencies[2],
    {} as Dependencies[3], undefined, runtime);

  assert.equal(readSessionConfig(sessionPath)?.employeeId, employeeId);
  assert.deepEqual(await history.deleteSession(employeeId, sessionId), { deleted: true });
  assert.deepEqual(closedSessions, [sessionId]);
  assert.equal(fs.existsSync(sessionPath), false);
  assert.equal(readSessionConfig(sessionPath), null);
});
