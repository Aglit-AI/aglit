import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';

import { StreamStateRepository } from './stream-state-repository';

function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'stream-record-cache-'));
  const repo = new StreamStateRepository(
    { getFullFilePath: segments => path.join(root, ...segments) },
    { appScheme: 'aglit-test', remoteSnapshots: () => null }
  );
  const streamsDir = path.join(root, 'sessions', 's1', 'live-streams', 'streams');
  fs.mkdirSync(streamsDir, { recursive: true });
  const write = (streamId: string, title: string) => {
    const name = `${createHash('sha256').update(streamId).digest('hex').slice(0, 32)}.json`;
    const file = path.join(streamsDir, name);
    fs.writeFileSync(file, JSON.stringify({ v: 1, streamId, entry: { streamId, title, status: 'ended', frames: [] } }));
    return file;
  };
  return { root, repo, write };
}

test('reloading a session reuses unchanged stream records without reading them', () => {
  const { root, repo, write } = setup();
  try {
    write('terminal-a', 'first');
    const first = repo.loadFreshState('agent', 's1');
    assert.equal(first['terminal-a']?.title, 'first');
    assert.ok(Array.isArray(first['terminal-a']?.frames));
    const again = repo.loadFreshState('agent', 's1');
    assert.equal(again['terminal-a']?.title, 'first');
    // Loading sanitizes into fresh arrays, so a shared array proves the record was not re-read.
    assert.equal(again['terminal-a'].frames, first['terminal-a'].frames);
    assert.notEqual(again['terminal-a'], first['terminal-a']);
    // Callers get their own top-level object.
    again['terminal-a'].title = 'mutated';
    assert.equal(repo.loadFreshState('agent', 's1')['terminal-a']?.title, 'first');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('a rewritten stream record is read again', async () => {
  const { root, repo, write } = setup();
  try {
    write('terminal-a', 'first');
    assert.equal(repo.loadFreshState('agent', 's1')['terminal-a']?.title, 'first');
    write('terminal-a', 'second, longer title');
    assert.equal(repo.loadFreshState('agent', 's1')['terminal-a']?.title, 'second, longer title');
    write('terminal-a', 'third title that differs');
    assert.equal(repo.loadFreshState('agent', 's1')['terminal-a']?.title, 'third title that differs');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
