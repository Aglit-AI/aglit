/// <reference types="jest" />
/** @jest-environment node */
import { createCipheriv, createDecipheriv, randomBytes } from 'crypto';
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { LocalAccountVault } from '../../model-proxy-service/src/local-account-vault';
import { LocalAccountKeyStore, type MacProtectedStorage } from './local-account-key-store';
import { LocalProviderLoginCustody } from './local-provider-login-custody';

class OwnershipError extends Error {}

/** Cryptographic fake for the OS boundary, not proof of live Keychain access. */
function protectedStorage(): MacProtectedStorage {
  const osKey = randomBytes(32);
  return {
    isEncryptionAvailable: () => true,
    encryptString(value) {
      const nonce = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', osKey, nonce);
      return Buffer.concat([nonce, cipher.update(value), cipher.final(), cipher.getAuthTag()]);
    },
    decryptString(value) {
      const decipher = createDecipheriv('aes-256-gcm', osKey, value.subarray(0, 12));
      decipher.setAuthTag(value.subarray(-16));
      return Buffer.concat([decipher.update(value.subarray(12, -16)), decipher.final()]).toString();
    },
  };
}

describe('Mac host protected account custody', () => {
  let temporary: string;
  let root: string;
  let storage: MacProtectedStorage;
  let keys: LocalAccountKeyStore;
  let custody: LocalProviderLoginCustody | undefined;

  beforeEach(() => {
    temporary = realpathSync(mkdtempSync(join(tmpdir(), 'aglit-custody-')));
    root = join(temporary, 'keys');
    storage = protectedStorage();
    keys = new LocalAccountKeyStore(root, storage);
  });
  afterEach(() => {
    custody?.dispose();
    custody = undefined;
    rmSync(temporary, { recursive: true, force: true });
  });
  const start = (store: LocalAccountKeyStore) => {
    store.create().fill(0);
    custody = new LocalProviderLoginCustody(store, OwnershipError);
    return custody;
  };

  it('never creates a replacement key when loading missing protected storage', () => {
    expect(() => keys.load()).toThrow('OS-protected');
    expect(existsSync(root)).toBe(false);
    expect(() => new LocalProviderLoginCustody(keys, OwnershipError)).toThrow('OS-protected');
  });

  it('persists an OS-sealed key, reloads it, and refuses overwrite', () => {
    const first = keys.create();
    const ciphertext = readFileSync(join(root, 'vault-key.v1'));
    expect(ciphertext.includes(first)).toBe(false);
    expect(ciphertext.includes(Buffer.from(first.toString('hex')))).toBe(false);
    const second = keys.load();
    expect(second.equals(first)).toBe(true);
    expect(() => keys.create()).toThrow('OS-protected');
    expect(readFileSync(join(root, 'vault-key.v1')).equals(ciphertext)).toBe(true);
    first.fill(0);
    second.fill(0);
  });

  it('denies unavailable OS protection before creating a directory', () => {
    storage.isEncryptionAvailable = () => false;
    expect(() => keys.create()).toThrow('OS-protected');
    expect(existsSync(root)).toBe(false);
  });

  it('denies failure to create protected storage without writing a key', () => {
    writeFileSync(root, 'occupied');
    expect(() => keys.create()).toThrow('OS-protected');
    expect(readFileSync(root, 'utf8')).toBe('occupied');
  });

  it('rejects unsafe directory permissions and key symlinks', () => {
    keys.create().fill(0);
    chmodSync(root, 0o755);
    expect(() => keys.load()).toThrow('OS-protected');
    chmodSync(root, 0o700);
    const keyPath = join(root, 'vault-key.v1');
    rmSync(keyPath);
    const target = join(temporary, 'other');
    writeFileSync(target, 'untrusted', { mode: 0o600 });
    symlinkSync(target, keyPath);
    expect(() => keys.load()).toThrow('OS-protected');
    expect(readFileSync(target, 'utf8')).toBe('untrusted');
  });

  it('rejects malformed protected keys without regenerating them', () => {
    keys.create().fill(0);
    const keyPath = join(root, 'vault-key.v1');
    writeFileSync(keyPath, storage.encryptString('short'));
    expect(() => keys.load()).toThrow('OS-protected');
  });

  it.each([
    ['other-owner', 'codex'],
    ['owner', 'grok'],
  ] as const)(
    'burns a completed login on owner/provider mismatch (%s/%s)',
    async (owner, provider) => {
      const logins = start(keys);
      const ticket = logins.begin('owner', 'codex');
      const result = Buffer.from('test-login-result');
      ticket.complete(result);
      expect(result.every(byte => byte === 0)).toBe(true);
      await expect(logins.consume(owner, provider, ticket.loginSessionId)).rejects.toBeInstanceOf(
        OwnershipError
      );
      await expect(logins.consume('owner', 'codex', ticket.loginSessionId)).rejects.toBeInstanceOf(
        OwnershipError
      );
    }
  );

  it('allows exactly one concurrent consumer and rejects replay', async () => {
    const logins = start(keys);
    const ticket = logins.begin('owner', 'grok');
    ticket.complete(Buffer.from('test-result'));
    const outcomes = await Promise.allSettled([
      logins.consume('owner', 'grok', ticket.loginSessionId),
      logins.consume('owner', 'grok', ticket.loginSessionId),
    ]);
    expect(outcomes.map(result => result.status)).toEqual(['fulfilled', 'rejected']);
    if (outcomes[0].status === 'fulfilled') {
      expect(outcomes[0].value.toString()).toBe('test-result');
      outcomes[0].value.fill(0);
    }
    await expect(logins.consume('owner', 'grok', ticket.loginSessionId)).rejects.toBeInstanceOf(
      OwnershipError
    );
  });

  it('denies incomplete, cancelled, and expired login results', async () => {
    keys.create().fill(0);
    let now = 1000;
    custody = new LocalProviderLoginCustody(keys, OwnershipError, () => now);
    const incomplete = custody.begin('owner', 'codex');
    await expect(
      custody.consume('owner', 'codex', incomplete.loginSessionId)
    ).rejects.toBeInstanceOf(OwnershipError);
    const cancelled = custody.begin('owner', 'codex');
    cancelled.cancel();
    expect(() => cancelled.complete(Buffer.from('test'))).toThrow(OwnershipError);
    const expired = custody.begin('owner', 'codex');
    expired.complete(Buffer.from('test'));
    now += 5 * 60 * 1000;
    await expect(custody.consume('owner', 'codex', expired.loginSessionId)).rejects.toBeInstanceOf(
      OwnershipError
    );
  });

  it('does not resurrect a consumed or disposed result through a late callback', async () => {
    const logins = start(keys);
    const ticket = logins.begin('owner', 'codex');
    ticket.complete(Buffer.from('test'));
    const result = await logins.consume('owner', 'codex', ticket.loginSessionId);
    result.fill(0);
    expect(() => ticket.complete(Buffer.from('late'))).toThrow(OwnershipError);
    logins.dispose();
    expect(() => logins.begin('owner', 'codex')).toThrow(OwnershipError);
  });

  it('enrolls through the real vault with only opaque references and reloads with the same protected key', async () => {
    const logins = start(keys);
    const ticket = logins.begin('owner', 'codex');
    ticket.complete(Buffer.from('fixture-private-result'));
    const key = keys.load();
    const vault = new LocalAccountVault(join(temporary, 'accounts'), key, {
      codex: ['codex-model'],
      grok: ['grok-model'],
    });
    const result = await logins.consume('owner', 'codex', ticket.loginSessionId);
    const account = vault.enroll('owner', 'codex', result);
    result.fill(0);
    expect(Object.keys(account).sort()).toEqual(['id', 'models', 'provider']);
    expect(() => vault.credential('other-owner', account.id, 'codex')).toThrow();
    expect(() => vault.credential('owner', account.id, 'grok')).toThrow();
    const reloadedKey = keys.load();
    const reloaded = new LocalAccountVault(join(temporary, 'accounts'), reloadedKey, {
      codex: ['codex-model'],
      grok: ['grok-model'],
    });
    const restored = reloaded.credential('owner', account.id, 'codex');
    expect(restored.toString()).toBe('fixture-private-result');
    restored.fill(0);
    key.fill(0);
    reloadedKey.fill(0);
  });
});
