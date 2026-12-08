import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';

/** The physical host's VM custody decides Anywhere Access for its own mini
 * computer. The host signs a short-lived grant with the SSH identity it
 * enrolled into this guest; only the original mini computer runtime accepts
 * it, and only for its current account and device. Physical computers have no
 * such enrollment, so they keep the local approval dialog. */
/** The runtime's FileStorageManager; structural so the Host build needs no API import. */
type GrantStorage = {
  get<T>(namespace: string, key: string): Promise<T | null | undefined>;
  put(namespace: string, key: string, value: unknown): Promise<unknown>;
};
export const MINI_COMPUTER_ACCESS_GRANT_NAMESPACE = 'aglit-mini-computer-access-v1';
export const MINI_COMPUTER_ACCESS_GRANT_KIND = 'aglit-mini-computer-access-grant-v1';
const maxLifetimeMs = 5 * 60_000;
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;

export type MiniComputerAccessGrant = {
  kind: typeof MINI_COMPUTER_ACCESS_GRANT_KIND;
  vmId: string;
  installationId: string;
  ownerSha256: string;
  email: string;
  deviceId: string | null;
  enable: true;
  nonce: string;
  issuedAt: number;
  expiresAt: number;
};

function denied(): Error { return Error('The host VM access grant is not valid for this mini computer.'); }

/** The vendor bootstrap writes exactly one enrolled host key for the guest user. */
function enrolledHostKey(): string {
  if (process.platform !== 'darwin') throw Error('Host VM access grants are available on macOS mini computers.');
  const file = path.join(os.homedir(), '.ssh', 'authorized_keys');
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.uid !== process.getuid?.() ||
      (stat.mode & 0o022) || stat.size > 256 || fs.realpathSync(file) !== file) throw denied();
  const key = /^(ssh-ed25519 [A-Za-z0-9+/]{68})\n$/.exec(fs.readFileSync(file, 'utf8'));
  if (!key) throw denied();
  return key[1];
}

export function parseMiniComputerAccessGrant(raw: string): MiniComputerAccessGrant {
  if (typeof raw !== 'string' || raw.length > 2048) throw denied();
  const value = JSON.parse(raw) as MiniComputerAccessGrant;
  const keys = 'deviceId,email,enable,expiresAt,installationId,issuedAt,kind,nonce,ownerSha256,vmId';
  if (!value || typeof value !== 'object' || Object.keys(value).sort().join(',') !== keys ||
      value.kind !== MINI_COMPUTER_ACCESS_GRANT_KIND || value.enable !== true ||
      typeof value.vmId !== 'string' || !/^aglit-[a-f0-9-]{36}$/.test(value.vmId) ||
      !uuid.test(value.installationId) || !uuid.test(value.nonce) || !/^[a-f0-9]{64}$/.test(value.ownerSha256) ||
      typeof value.email !== 'string' || value.email.length > 254 ||
      (value.deviceId !== null && (typeof value.deviceId !== 'string' || !/^[A-Za-z0-9._:-]{1,200}$/.test(value.deviceId))) ||
      !Number.isSafeInteger(value.issuedAt) || !Number.isSafeInteger(value.expiresAt) ||
      value.expiresAt <= value.issuedAt || value.expiresAt - value.issuedAt > maxLifetimeMs) throw denied();
  return value;
}

function verifySignature(payload: Buffer, signature: string, hostKey: string): Promise<void> {
  if (!/^-----BEGIN SSH SIGNATURE-----\n[A-Za-z0-9+/=\n]{40,2048}-----END SSH SIGNATURE-----\n?$/.test(signature)) throw denied();
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-host-grant-'));
  try {
    const signers = path.join(directory, 'allowed_signers'), sig = path.join(directory, 'grant.sig');
    fs.writeFileSync(signers, `aglit-host namespaces="${MINI_COMPUTER_ACCESS_GRANT_NAMESPACE}" ${hostKey}\n`, { mode: 0o600, flag: 'wx' });
    fs.writeFileSync(sig, signature, { mode: 0o600, flag: 'wx' });
    return new Promise<void>((resolve, reject) => {
      const child = execFile('/usr/bin/ssh-keygen', ['-Y', 'verify', '-f', signers, '-I', 'aglit-host',
        '-n', MINI_COMPUTER_ACCESS_GRANT_NAMESPACE, '-s', sig], { timeout: 15_000, maxBuffer: 16384 },
      error => error ? reject(denied()) : resolve());
      child.stdin?.end(payload);
    }).finally(() => fs.rmSync(directory, { recursive: true, force: true }));
  } catch (error) {
    fs.rmSync(directory, { recursive: true, force: true });
    throw error;
  }
}

/** Verifies one host grant for this runtime's original owner and current account. */
export function createMiniComputerAccessGrantVerifier(deps: {
  storage: GrantStorage;
  owner: Readonly<Record<string, unknown>>;
  ownerSha256: string;
  now?: () => number;
}) {
  const now = deps.now ?? Date.now;
  return async (encodedGrant: string, signature: string, current: { email: string; deviceId: string | null }): Promise<void> => {
    if (typeof encodedGrant !== 'string' || encodedGrant.length > 4096 || typeof signature !== 'string' || signature.length > 4096) throw denied();
    const payload = Buffer.from(encodedGrant, 'base64');
    if (payload.toString('base64') !== encodedGrant) throw denied();
    const grant = parseMiniComputerAccessGrant(payload.toString('utf8'));
    const time = now();
    if (grant.vmId !== deps.owner.vmId || grant.installationId !== deps.owner.installationId ||
        grant.ownerSha256 !== deps.ownerSha256 || grant.email.toLowerCase() !== current.email.toLowerCase() ||
        grant.deviceId !== (current.deviceId || null) || grant.issuedAt > time + 60_000 || grant.expiresAt < time) throw denied();
    await verifySignature(payload, Buffer.from(signature, 'base64').toString('utf8'), enrolledHostKey());
    // One grant enables access once; a replay after a later disable is refused.
    const used = await deps.storage.get<string[]>('computer-use', 'host-access-grants') ?? [];
    if (used.includes(grant.nonce)) throw denied();
    await deps.storage.put('computer-use', 'host-access-grants', [...used.slice(-31), grant.nonce]);
  };
}

/** Host side: the exact grant bytes for the host to sign with its enrolled identity. */
export function createMiniComputerAccessGrant(input: {
  vmId: string; installationId: string; ownerSha256: string; email: string; deviceId: string | null; now?: number;
}): Buffer {
  const issuedAt = input.now ?? Date.now();
  const grant: MiniComputerAccessGrant = {
    kind: MINI_COMPUTER_ACCESS_GRANT_KIND, vmId: input.vmId, installationId: input.installationId,
    ownerSha256: input.ownerSha256, email: input.email, deviceId: input.deviceId, enable: true,
    nonce: randomUUID(), issuedAt, expiresAt: issuedAt + 2 * 60_000,
  };
  const bytes = Buffer.from(JSON.stringify(grant));
  parseMiniComputerAccessGrant(bytes.toString('utf8'));
  return bytes;
}
