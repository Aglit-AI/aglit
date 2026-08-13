const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const { DAY_MS, pruneStaleSessions } = require('./prune-stale-sessions');

test('prunes stale global sessions while preserving recent and protected sessions', () => {
  const sessionsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-session-prune-'));
  const now = Date.now();
  const create = (name, ageDays) => {
    const directory = path.join(sessionsDir, name);
    fs.mkdirSync(directory);
    fs.writeFileSync(path.join(directory, 'artifact.txt'), name);
    const timestamp = new Date(now - ageDays * DAY_MS);
    fs.utimesSync(directory, timestamp, timestamp);
  };

  try {
    create('stale-session', 30);
    create('recent-session', 2);
    create('hidden', 30);
    create('stream-only-device-agent', 30);

    const result = pruneStaleSessions({ sessionsDir, olderThanDays: 14, maxDirs: 100, now });

    assert.deepEqual(result.removed, ['stale-session']);
    assert.equal(fs.existsSync(path.join(sessionsDir, 'stale-session')), false);
    assert.equal(fs.existsSync(path.join(sessionsDir, 'recent-session')), true);
    assert.equal(fs.existsSync(path.join(sessionsDir, 'hidden')), true);
    assert.equal(fs.existsSync(path.join(sessionsDir, 'stream-only-device-agent')), true);
  } finally {
    fs.rmSync(sessionsDir, { recursive: true, force: true });
  }
});

test('dry-run reports bounded candidates without deleting them', () => {
  const sessionsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-session-prune-dry-'));
  const now = Date.now();
  try {
    for (const name of ['one', 'two']) {
      const directory = path.join(sessionsDir, name);
      fs.mkdirSync(directory);
      const timestamp = new Date(now - 30 * DAY_MS);
      fs.utimesSync(directory, timestamp, timestamp);
    }

    const result = pruneStaleSessions({
      sessionsDir,
      olderThanDays: 14,
      maxDirs: 1,
      now,
      dryRun: true,
    });

    assert.equal(result.candidateCount, 2);
    assert.equal(result.removed.length, 1);
    assert.equal(fs.readdirSync(sessionsDir).length, 2);
  } finally {
    fs.rmSync(sessionsDir, { recursive: true, force: true });
  }
});
