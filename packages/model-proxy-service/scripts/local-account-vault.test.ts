import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { chmodSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { LocalAccountVault } from '../src/local-account-vault.js';

const catalog = { codex: ['gpt-6-astra'], grok: ['grok-4.6'] };

test('seals owner-bound accounts and authenticates model metadata', {
  skip: process.platform === 'win32',
}, () => {
  const root = mkdtempSync(join(tmpdir(), 'aglit-local-vault-'));
  try {
    chmodSync(root, 0o700);
    const vault = new LocalAccountVault(root, randomBytes(32), catalog);
    const credential = Buffer.from('credential-that-must-not-appear-on-disk');
    const account = vault.enroll('owner-1', 'codex', credential);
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
    writeFileSync(accountPath, raw.replace('"gpt-6-astra"', '"unregistered-model"'));
    assert.throws(() => vault.list('owner-1'));
    writeFileSync(accountPath, raw);
    assert.throws(() => vault.rotate('owner-2', account.id, 'codex', Buffer.from('replacement')));
    vault.rotate('owner-1', account.id, 'codex', Buffer.from('replacement'));
    assert.equal(vault.credential('owner-1', account.id, 'codex').toString(), 'replacement');
    assert.ok(!readFileSync(accountPath, 'utf8').includes('replacement'));
    chmodSync(directory, 0o755);
    assert.throws(() => vault.list('owner-1'));
    assert.throws(() => vault.enroll('owner-1', 'codex', credential));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('rejects invalid grants, unsafe paths, and missing protected keys', {
  skip: process.platform === 'win32',
}, () => {
  const root = mkdtempSync(join(tmpdir(), 'aglit-local-vault-'));
  try {
    chmodSync(root, 0o700);
    assert.throws(() => new LocalAccountVault(root, Buffer.alloc(0), catalog));
    const vault = new LocalAccountVault(root, randomBytes(32), catalog);
    assert.throws(() => vault.enroll('', 'codex', Buffer.from('secret')));
    assert.throws(() => vault.enroll('owner', 'grok', Buffer.alloc(0)));
    const symlink = `${root}-link`;
    symlinkSync(root, symlink, 'dir');
    try {
      const linkedVault = new LocalAccountVault(symlink, randomBytes(32), catalog);
      assert.throws(() => linkedVault.enroll('owner', 'codex', Buffer.from('secret')));
    } finally {
      rmSync(symlink);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('fails closed on Windows without ACL attestation', {
  skip: process.platform !== 'win32',
}, () => {
  assert.throws(() => new LocalAccountVault('unused', randomBytes(32), catalog));
});