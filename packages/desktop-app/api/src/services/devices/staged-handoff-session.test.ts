import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { isStagedHandoffSession } from './staged-handoff-session';

const REQUEST = 'b7e1c2a4-5d3f-4e86-9a1b-0c6f2d8e4a17';

function session(id: string, config?: unknown): { dir: string; cleanup: () => void } {
  const root = mkdtempSync(path.join(tmpdir(), 'staged-handoff-'));
  const dir = path.join(root, id);
  mkdirSync(dir);
  if (config !== undefined) writeFileSync(path.join(dir, 'session-config.json'), JSON.stringify(config));
  return { dir, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

test('a receiver-staged handoff chat with no timeline counts as an existing chat', () => {
  const s = session(REQUEST, {
    sessionId: REQUEST,
    employeeId: 'receiver',
    reassignedFrom: { deviceId: 'source', employeeId: 'sender', sessionId: 'original', requestId: REQUEST },
  });
  try { assert.equal(isStagedHandoffSession(s.dir), true); } finally { s.cleanup(); }
});

test('an ordinary pre-seeded chat is not a handoff chat', () => {
  const s = session(REQUEST, { sessionId: REQUEST, employeeId: 'receiver' });
  try { assert.equal(isStagedHandoffSession(s.dir), false); } finally { s.cleanup(); }
});

test('a handoff record for another request does not vouch for this chat', () => {
  const s = session(REQUEST, { sessionId: REQUEST, reassignedFrom: { requestId: 'another-request' } });
  try { assert.equal(isStagedHandoffSession(s.dir), false); } finally { s.cleanup(); }
});

test('a missing or unreadable config is not a handoff chat', () => {
  const missing = session(REQUEST);
  try { assert.equal(isStagedHandoffSession(missing.dir), false); } finally { missing.cleanup(); }
});
