import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { LocalAccountVault } from '../src/local-account-vault.js';

test('seals owner-bound accounts and does not disclose credentials in listings', () => {
  const root = mkdtempSync(join(tmpdir(), 'aglit-local-vault-'));
  try {
    const vault = new LocalAccountVault(root, randomBytes(32));
    const credential = Buffer.from('credential-that-must-not-appear-on-disk');
    const account = vault.enroll('owner-1', 'codex', ['gpt-6-astra'], credential);
    assert.deepEqual(vault.list('owner-1'), [account]);
    assert.deepEqual(vault.list('owner-2'), []);
    assert.deepEqual(vault.credential('owner-1', account.id, 'codex'), credential);
    assert.throws(() => vault.credential('owner-2', account.id, 'codex'));
    assert.throws(() => vault.credential('owner-1', account.id, 'grok'));
    const directory = join(root, readdirSync(root)[0]);
    const raw = readFileSync(join(directory, readdirSync(directory)[0]), 'utf8');
    assert.ok(!raw.includes(credential.toString()));
    const accountPath = join(directory, `${account.id}.json`);
    writeFileSync(accountPath, raw.replace('"provider":"codex"', '"provider":"grok"'));
    assert.throws(() => vault.credential('owner-1', account.id, 'grok'));
    writeFileSync(accountPath, raw);
    assert.throws(() => vault.rotate('owner-2', account.id, 'codex', Buffer.from('replacement')));
    vault.rotate('owner-1', account.id, 'codex', Buffer.from('replacement'));
    assert.equal(vault.credential('owner-1', account.id, 'codex').toString(), 'replacement');
    assert.ok(!readFileSync(accountPath, 'utf8').includes('replacement'));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('rejects invalid grants and requires an explicit protected key', () => {
  const root = mkdtempSync(join(tmpdir(), 'aglit-local-vault-'));
  try {
    assert.throws(() => new LocalAccountVault(root, Buffer.alloc(0)));
    const vault = new LocalAccountVault(root, randomBytes(32));
    assert.throws(() => vault.enroll('', 'codex', ['gpt-6-astra'], Buffer.from('secret')));
    assert.throws(() => vault.enroll('owner', 'codex', [], Buffer.from('secret')));
    assert.throws(() => vault.enroll('owner', 'grok', ['grok-4.6'], Buffer.alloc(0)));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});