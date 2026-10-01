/// <reference types="jest" />
/** @jest-environment node */
import { createCipheriv, createDecipheriv, generateKeyPairSync, randomBytes, verify } from 'crypto';
import {
  chmodSync,
  existsSync,
  linkSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import type { MacProtectedStorage } from './local-account-key-store';
import { LocalInferenceKeyStore, type LocalInferenceSigner } from './local-inference-key-store';

/** Real encryption fake, deliberately not live Electron/Keychain proof. */
function protectedStorage(): MacProtectedStorage {
  const key = randomBytes(32);
  return {
    isEncryptionAvailable: () => true,
    encryptString(value) {
      const nonce = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, nonce);
      return Buffer.concat([nonce, cipher.update(value), cipher.final(), cipher.getAuthTag()]);
    },
    decryptString(value) {
      const decipher = createDecipheriv('aes-256-gcm', key, value.subarray(0, 12));
      decipher.setAuthTag(value.subarray(-16));
      return Buffer.concat([decipher.update(value.subarray(12, -16)), decipher.final()]).toString();
    },
  };
}

describe('held OS-protected local RSA signer', () => {
  let temporary: string;
  let root: string;
  let storage: MacProtectedStorage;
  let store: LocalInferenceKeyStore;
  let signer: LocalInferenceSigner | undefined;
  let managed: boolean;
  let fleet: string[];
  const fixture = generateKeyPairSync('rsa', { modulusLength: 3072 });
  const fixturePublic = fixture.publicKey.export({ format: 'pem', type: 'spki' }).toString();
  const fixturePrivate = fixture.privateKey.export({ format: 'pem', type: 'pkcs8' }).toString();

  beforeEach(() => {
    temporary = realpathSync(mkdtempSync(join(tmpdir(), 'aglit-signer-')));
    root = join(temporary, 'signer');
    storage = protectedStorage();
    managed = false;
    fleet = [fixturePublic];
    store = new LocalInferenceKeyStore(root, storage, {
      isManagedHost: () => managed,
      fleetPublicKeys: fleet,
    });
  });
  afterEach(() => {
    signer?.dispose();
    signer = undefined;
    rmSync(temporary, { recursive: true, force: true });
  });

  it('creates an exclusive sealed identity, reloads and signs verifier-compatible RSA SHA256', () => {
    signer = store.create();
    const canonical = 'method=POST\npath=/v1/responses\nbodySha256=fixture';
    expect(
      verify('RSA-SHA256', Buffer.from(canonical), signer.publicKey, signer.sign(canonical))
    ).toBe(true);
    expect(
      verify(
        'RSA-SHA256',
        Buffer.from(canonical + 'changed'),
        signer.publicKey,
        signer.sign(canonical)
      )
    ).toBe(false);
    const sealed = readFileSync(join(root, 'inference-rsa.v1'));
    expect(sealed.toString().includes('PRIVATE KEY')).toBe(false);
    expect(Object.keys(signer).sort()).toEqual(['dispose', 'publicKey', 'sign']);
    const second = store.load();
    expect(second.publicKey).toBe(signer.publicKey);
    second.dispose();
    expect(() => second.sign(canonical)).toThrow('OS-protected');
    expect(() => store.create()).toThrow('OS-protected');
    expect(readFileSync(join(root, 'inference-rsa.v1')).equals(sealed)).toBe(true);
  });

  it('never regenerates missing signer storage', () => {
    expect(() => store.load()).toThrow('OS-protected');
    expect(existsSync(root)).toBe(false);
  });

  it('denies managed hosts, missing inventory and unavailable OS protection before side effects', () => {
    managed = true;
    expect(() => store.create()).toThrow('OS-protected');
    managed = false;
    fleet.length = 0;
    expect(() => store.create()).toThrow('OS-protected');
    fleet.push('malformed');
    expect(() => store.create()).toThrow('OS-protected');
    fleet[0] = fixturePublic;
    storage.isEncryptionAvailable = () => false;
    expect(() => store.create()).toThrow('OS-protected');
    expect(existsSync(root)).toBe(false);
  });

  it('denies failure to create protected storage and preserves the occupied path', () => {
    writeFileSync(root, 'occupied');
    expect(() => store.create()).toThrow('OS-protected');
    expect(readFileSync(root, 'utf8')).toBe('occupied');
  });

  it('removes only its own reservation if OS sealing fails', () => {
    storage.encryptString = () => {
      throw new Error('unavailable');
    };
    expect(() => store.create()).toThrow('OS-protected');
    expect(existsSync(join(root, 'inference-rsa.v1'))).toBe(false);
  });

  it('rejects a fleet identity even when stored under valid OS protection', () => {
    signer = store.create();
    writeFileSync(join(root, 'inference-rsa.v1'), storage.encryptString(fixturePrivate));
    expect(() => store.load()).toThrow('OS-protected');
  });

  it('rejects corrupted storage, unsafe permissions, symlinks and hardlinks', () => {
    signer = store.create();
    const keyPath = join(root, 'inference-rsa.v1');
    const sealed = readFileSync(keyPath);
    writeFileSync(keyPath, Buffer.from('damaged'));
    expect(() => store.load()).toThrow('OS-protected');
    writeFileSync(keyPath, sealed);
    chmodSync(keyPath, 0o644);
    expect(() => store.load()).toThrow('OS-protected');
    chmodSync(keyPath, 0o600);
    chmodSync(root, 0o755);
    expect(() => store.load()).toThrow('OS-protected');
    chmodSync(root, 0o700);
    const other = join(temporary, 'alias');
    linkSync(keyPath, other);
    expect(() => store.load()).toThrow('OS-protected');
    rmSync(keyPath);
    symlinkSync(other, keyPath);
    expect(() => store.load()).toThrow('OS-protected');
    expect(readFileSync(other).equals(sealed)).toBe(true);
  });

  it('rejects signing after disposal or trust/protection loss', () => {
    signer = store.create();
    fleet.push(signer.publicKey);
    expect(() => signer!.sign('canonical')).toThrow('OS-protected');
    fleet.pop();
    managed = true;
    expect(() => signer!.sign('canonical')).toThrow('OS-protected');
    managed = false;
    storage.isEncryptionAvailable = () => false;
    expect(() => signer!.sign('canonical')).toThrow('OS-protected');
    signer.dispose();
    expect(() => signer!.sign('canonical')).toThrow('OS-protected');
  });
});
