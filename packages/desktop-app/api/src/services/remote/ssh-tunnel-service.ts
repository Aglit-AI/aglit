import { personalDeviceEnrollmentTeam } from './personal-device-enrollment';
import { trustedSshFingerprint } from './ssh-peer-identity';
import { promises as fs } from 'node:fs';
import type { Duplex } from 'node:stream';
import type WebSocket from 'ws';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { container } from 'tsyringe';
import type { FileStorageManager } from '../core/file-storage-manager';
import { currentModelOwner } from '../provider/user-model-connections';
import { requestPrivateDevice, openPrivateSshWebSocket, RemoteModelAuthenticationRequired } from '../provider/remote-model-connection-client';
import { SystemSettingsService } from '../system-settings-service';
import { RemoteSessionService } from './remote-session-service';
import { readRemoteDeviceIdentity } from './remote-device-identity';
import { SshTunnelStreams, createSshKey, privateSshDirectory, readSshPublicKey, sshHostingSupported } from './ssh-tunnel-stream';
import { getPublicApiBaseUrl, getAppBaseUrl } from '../../config/remote-config';
import { createDesktopPublicApiClient, createBearerAuthHeaders } from '../../utils/public-api-client';
import { describeSshAccess } from '@aglit-ai/runtime-api/provider/ssh-access';

type Outgoing = {
  id: string; remoteId: string; directory: string; sequence: number; busy: boolean; touched: number;
  stream: Duplex; disconnected(): boolean; assertCurrent(): Promise<unknown>; stopHeartbeat(): void;
  request(operation: 'closeSshTunnel', body: unknown): Promise<Response>;
};
type RegistrationCheck = { scope: string; expires: number; devices: Promise<ReadonlySet<string>> };
const RETRYABLE_REGISTRATION_STATUSES = new Set([408, 429, 500, 502, 503, 504]);

export class SshTunnelService {
  private readonly incoming: SshTunnelStreams;
  private readonly outgoing = new Map<string, Outgoing>();
  private connecting = 0;
  private registrationCheck?: RegistrationCheck;
  constructor(private readonly storage: FileStorageManager) {
    this.incoming = new SshTunnelStreams(storage.userDataPath);
    container.resolve(RemoteSessionService).onClientRevoked(summary =>
      this.incoming.closeRevokedSessions(new Set(summary.sessions
        .filter(session => session.status === 'active')
        .map(session => JSON.stringify([session.userEmail, session.sessionId])))));

    const timer = setInterval(() => {
      for (const value of this.outgoing.values()) if (Date.now() - value.touched > 30_000) void this.closeOutgoing(value.id);
    }, 1000); timer.unref();
  }
  private async owner() {
    if (!process.argv.includes('--computer-use') || process.env.AGLIT_MANAGED_DEVICE === '1' || process.env.AGLIT_LOCAL_GUEST === '1')
      throw Error('SSH requires a personal Computer Use installation');
    return currentModelOwner(this.storage);
  }
  /** Existing account API distinguishes personal enrollment from team visibility.
   * Recheck during live streams too; a successful upgrade is not a lasting grant. */
  private async assertRegisteredOwner(owner: Awaited<ReturnType<typeof currentModelOwner>>, deviceId: string) {
    const scope = JSON.stringify([owner.ownerId, owner.sessionId, owner.email]);
    let check = this.registrationCheck;
    if (check?.scope !== scope || check.expires <= Date.now()) {
      // The endpoint returns the whole account inventory. Source and peer checks
      // can share a fresh read while still validating each requested device.
      const devices = this.readRegisteredDevices(owner);
      const current = { scope, expires: Infinity, devices };
      check = this.registrationCheck = current;
      void devices.then(() => { current.expires = Date.now() + 5000; }, () => {
        if (this.registrationCheck === current) this.registrationCheck = undefined;
      });
    }
    const devices = await check.devices;
    if (this.registrationCheck !== check) throw Error('SSH account or registration check changed');
    if (!devices.has(deviceId)) throw Error('SSH personal device registration revoked');
  }
  private async readRegisteredDevices(owner: Awaited<ReturnType<typeof currentModelOwner>>) {
    const client = createDesktopPublicApiClient();
    const assertOwner = async () => {
      const current = await this.owner();
      if (current.ownerId !== owner.ownerId || current.sessionId !== owner.sessionId || current.email !== owner.email) throw Error('SSH account changed');
      return current;
    };
    const readInventory = async (token: string, allowRetry: boolean) => {
      const signal = AbortSignal.timeout(5000);
      try {
        const response = await fetch(client.resolveUrl('/users/me/devices', {}), {
          headers: createBearerAuthHeaders(token), redirect: 'error', cache: 'no-store', signal,
        });
        if (!response.ok) {
          await response.body?.cancel().catch(() => undefined);
          if (allowRetry && RETRYABLE_REGISTRATION_STATUSES.has(response.status)) return undefined;
          throw Error(`SSH owner registration unavailable (HTTP ${response.status})`);
        }
        const reader = response.body?.getReader(); if (!reader) throw Error('SSH registration response missing');
        const chunks: Uint8Array[] = []; let size = 0;
        try { for (;;) { const next = await reader.read(); if (next.done) break;
          size += next.value.byteLength; if (size > 4 * 1024 * 1024) throw Error('SSH registration response too large'); chunks.push(next.value); }
        } finally { await reader.cancel().catch(() => undefined); reader.releaseLock(); }
        return JSON.parse(Buffer.concat(chunks).toString('utf8')) as { devices?: any[] } | null;
      } catch (error) {
        if (!signal.aborted || (error !== signal.reason && !(error instanceof DOMException && error.name === 'AbortError'))) throw error;
        if (allowRetry) return undefined;
        throw Error('SSH owner registration timed out', { cause: error });
      }
    };
    // A slow registration read must not replay any SSH bytes or admit a stale owner.
    const initial = await readInventory(owner.token, true);
    const data = initial === undefined ? await readInventory((await assertOwner()).token, false) : initial;
    await assertOwner();
    if (!Array.isArray(data?.devices)) throw Error('Invalid SSH registration inventory');
    return new Set<string>(data.devices.filter(device =>
      typeof device?.deviceId === 'string' && device.registrationType === 'personal' &&
      device.enabled !== false && !device.localOnly).map(device => device.deviceId));
  }
  async status() {
    const owner = await this.owner();
    const settings = await container.resolve(SystemSettingsService).getSettings();
    let fingerprint: string | null = null;
    if (settings.enableAnywhereAccess) fingerprint = (await readRemoteDeviceIdentity(this.storage.userDataPath)).fingerprint;
    const enabled = settings.enableAnywhereAccess === true && sshHostingSupported();
    if (enabled) {
      if (!settings.remoteAccessDeviceId) throw Error('SSH registered device required');
      await this.assertRegisteredOwner(owner, settings.remoteAccessDeviceId);
      const current = await container.resolve(SystemSettingsService).getSettings();
      if (!current.enableAnywhereAccess || current.remoteAccessDeviceId !== settings.remoteAccessDeviceId)
        throw Error('Anywhere Access changed during SSH status');
    }
    return { supported: sshHostingSupported(), enabled,
      available: enabled, device_id: settings.remoteAccessDeviceId ?? null,
      identity_fingerprint: fingerprint, username: require('node:os').userInfo().username };
  }
  async discovery(expectedEmail?: string) {
    let owner: Awaited<ReturnType<typeof currentModelOwner>>;
    try { owner = await this.owner(); }
    catch (error) { if (expectedEmail) throw error; return describeSshAccess(); }
    if (expectedEmail && owner.email !== expectedEmail) throw Error('SSH owner required');
    const client = createDesktopPublicApiClient();
    const response = await fetch(client.resolveUrl('/users/me/devices', {}), {
      headers: createBearerAuthHeaders(owner.token), redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) throw Error('SSH account inventory unavailable');
    const reader = response.body?.getReader(); if (!reader) throw Error('Missing SSH account inventory');
    const chunks: Uint8Array[] = []; let size = 0;
    try { for (;;) { const item = await reader.read(); if (item.done) break;
      size += item.value.byteLength; if (size > 4 * 1024 * 1024) throw Error('SSH inventory too large'); chunks.push(item.value); }
    } finally { await reader.cancel().catch(() => undefined); reader.releaseLock(); }
    const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    const current = await this.owner();
    if (current.ownerId !== owner.ownerId || current.sessionId !== owner.sessionId || current.email !== owner.email) throw Error('SSH account changed');
    if (!Array.isArray(data.devices)) throw Error('Invalid SSH inventory');
    return describeSshAccess(data.devices);
  }
  async assertIncoming(email: string, token: string, expectedSession?: string) {
    const owner = await this.owner();
    const settings = await container.resolve(SystemSettingsService).getSettings();
    if (!sshHostingSupported() || !settings.enableAnywhereAccess || email !== owner.email) throw Error('SSH owner access denied');
    if (!settings.remoteAccessDeviceId) throw Error('SSH registered device required');
    await this.assertRegisteredOwner(owner, settings.remoteAccessDeviceId);
    const session = (await container.resolve(RemoteSessionService).validateSessionToken({ userEmail: email, sessionToken: token })).session;
    if (!session || expectedSession && session.sessionId !== expectedSession) throw Error('SSH viewer session revoked');
    return session.sessionId;
  }
  async remote(action: 'open' | 'close', email: string, token: string, body: any) {
    const session = await this.assertIncoming(email, token);
    const binding = JSON.stringify([email, session]);
    if (action === 'open') return this.incoming.open(binding, body.public_key, async () => { await this.assertIncoming(email, token, session); }, body.purpose);
    await this.incoming.close(body.tunnel_id, binding); return { closed: true };
  }
  async claimStream(email: string, token: string, sessionId: string, tunnelId: string) {
    await this.assertIncoming(email, token, sessionId);
    return this.incoming.claim(JSON.stringify([email, sessionId]), tunnelId);
  }
  async connect(input: { device_id: string; identity_fingerprint?: string; challenge_id?: string; code?: string; purpose?: 'smb3' }) {
    if (this.outgoing.size + this.connecting >= 4) throw Error('SSH tunnel capacity reached');
    this.connecting++;
    try { return await this.connectPrepared(input); }
    finally { this.connecting--; }
  }
  private async connectPrepared(input: { device_id: string; identity_fingerprint?: string; challenge_id?: string; code?: string; purpose?: 'smb3' }) {
    const owner = await this.owner(), status = await this.status();
    if (!status.enabled || !status.available) throw Error('Enable Anywhere Access before using private SSH');
    const localDeviceId = status.device_id;
    if (!localDeviceId) throw Error('SSH local registered device required');
    const team = await personalDeviceEnrollmentTeam(this.storage, localDeviceId);
    const fingerprint = trustedSshFingerprint(input.device_id, team?.computers ?? []);
    if (input.identity_fingerprint !== undefined && input.identity_fingerprint !== fingerprint)
      throw Error('SSH target identity changed');
    const refreshed = await this.owner();
    if (refreshed.ownerId !== owner.ownerId || refreshed.sessionId !== owner.sessionId ||
        refreshed.email !== owner.email) throw Error('SSH account changed during identity resolution');
    const endpoint = { device_id: input.device_id, identity_fingerprint: fingerprint };
    const identity = async (requireEnabled: boolean) => {
      const current = await this.owner();
      if (current.ownerId !== owner.ownerId || current.sessionId !== owner.sessionId || current.email !== owner.email)
        throw Error('SSH account or Anywhere Access changed');
      if (requireEnabled) {
        const settings = container.resolve(SystemSettingsService);
        const assertAccess = async () => {
          const access = await settings.getSettings();
          if (!access.enableAnywhereAccess || access.remoteAccessDeviceId !== localDeviceId)
            throw Error('SSH account or Anywhere Access changed');
        };
        await assertAccess();
        // Wire exchanges need current authorization, not a new device fingerprint.
        await this.assertRegisteredOwner(current, localDeviceId);
        await assertAccess();
      }
      return current;
    };
    const deps = { endpoint, origin: getPublicApiBaseUrl(), consoleOrigin: getAppBaseUrl(),
      identity: () => identity(true),
      assertDevice: async (deviceId: string) => this.assertRegisteredOwner(await identity(true), deviceId) };
    const root = await privateSshDirectory(this.storage.userDataPath);
    const directory = await fs.mkdtemp(path.join(root, 'client-')); await fs.chmod(directory, 0o700);
    let remoteId: string | undefined;
    let socket: WebSocket | undefined;
    let heartbeat: NodeJS.Timeout | undefined;
    const request = (operation: 'openSshTunnel' | 'closeSshTunnel', body: unknown) =>
      requestPrivateDevice(operation === 'closeSshTunnel' ? { ...deps, identity: () => identity(false) } : deps, operation, body, AbortSignal.timeout(20000), { challenge_id: input.challenge_id, code: input.code });
    try {
      const identityFile = await createSshKey(directory, 'identity');
      const response = await request('openSshTunnel', { public_key: await readSshPublicKey(identityFile), ...(input.purpose ? { purpose: input.purpose } : {}) });
      if (!response.ok) throw Error(`SSH tunnel request failed (HTTP ${response.status})`);
      const result = await response.json() as { tunnel_id: string; username: string; host_key: string };
      if (!/^[a-f0-9-]{36}$/.test(result.tunnel_id) || !/^[A-Za-z0-9._-]{1,64}$/.test(result.username) || !/^ssh-ed25519 [A-Za-z0-9+/]{68}$/.test(result.host_key))
        throw Error('Invalid SSH endpoint identity');
      remoteId = result.tunnel_id;
      const knownHostsFile = path.join(directory, 'known_hosts'), host = 'aglit-' + input.device_id;
      await fs.writeFile(knownHostsFile, host + ' ' + result.host_key + '\n', { mode: 0o600 });
      const id = randomUUID();
      const connection = await openPrivateSshWebSocket(deps, remoteId);
      socket = connection.socket;
      const stream = connection.stream;
      stream.on('error', () => { /* Report connection failure on the next native read. */ });
      let alive = true;
      socket.on('pong', () => { alive = true; });
      heartbeat = setInterval(() => { if (!alive) { socket!.terminate(); return; } alive = false; if (socket!.readyState === 1) socket!.ping(); }, 15000); heartbeat.unref();
      this.outgoing.set(id, { id, remoteId, directory, sequence: 0, busy: false, touched: Date.now(), request, stream, disconnected: () => socket!.readyState === 3,
        assertCurrent: () => identity(true), stopHeartbeat: () => clearInterval(heartbeat) });
      return { tunnel_id: id, username: result.username, host, identity_file: identityFile, known_hosts_file: knownHostsFile };
    } catch (error) {
      clearInterval(heartbeat); socket?.terminate();
      if (remoteId) await request('closeSshTunnel', { tunnel_id: remoteId }).catch(() => undefined);
      await fs.rm(directory, { recursive: true, force: true });
      if (error instanceof RemoteModelAuthenticationRequired) return { authentication_required: true, challenge_id: error.challengeId, console_url: error.consoleUrl };
      throw error;
    }
  }
  async exchangeOutgoing(input: { tunnel_id: string; sequence: number; data: string; eof: boolean }) {
    const entry = this.outgoing.get(input.tunnel_id);
    if (!entry || entry.busy || entry.sequence !== input.sequence) throw Error('SSH source tunnel unavailable or out of sequence');
    entry.busy = true;
    try {
      await entry.assertCurrent();
      const bytes = Buffer.from(input.data, 'base64');
      if (bytes.length > 16384 || bytes.toString('base64') !== input.data) throw Error('Invalid SSH input');
      if (bytes.length) await new Promise<void>((resolve, reject) => entry.stream.write(bytes, error => error ? reject(error) : resolve()));
      if (input.eof && !entry.stream.writableEnded) entry.stream.end();
      if (!bytes.length && !entry.stream.readableLength && !entry.stream.destroyed && !entry.stream.readableEnded)
        await new Promise(resolve => setTimeout(resolve, 40));
      await entry.assertCurrent();
      const bytesRead = Math.min(16384, entry.stream.readableLength);
      const output: Buffer = bytesRead ? entry.stream.read(bytesRead) : Buffer.alloc(0);
      const result = { sequence: input.sequence, data: output.toString('base64'), closed: (entry.disconnected() || entry.stream.destroyed || entry.stream.readableEnded) && !entry.stream.readableLength };
      entry.sequence++; entry.touched = Date.now();
      if (result.closed) await this.closeOutgoing(entry.id);
      return result;
    } catch (error) { await this.closeOutgoing(entry.id); throw error; }
    finally { entry.busy = false; }
  }
  async closeOutgoing(id: string) {
    const entry = this.outgoing.get(id); if (!entry) return;
    this.outgoing.delete(id); entry.stopHeartbeat(); entry.stream.destroy();
    await entry.request('closeSshTunnel', { tunnel_id: entry.remoteId }).catch(() => undefined);
    await fs.rm(entry.directory, { recursive: true, force: true });
  }
  async stop() { this.registrationCheck = undefined; await this.incoming.closeAll(); await Promise.all([...this.outgoing.keys()].map(id => this.closeOutgoing(id))); }
}
// Native controls and API routes may be bundled separately in the same process.
const registry = globalThis as typeof globalThis & { __aglitPrivateSshServices?: Map<string, SshTunnelService> };
const services = registry.__aglitPrivateSshServices ??= new Map<string, SshTunnelService>();
export function sshTunnels(storage: FileStorageManager) {
  let service = services.get(storage.userDataPath);
  if (!service) { service = new SshTunnelService(storage); services.set(storage.userDataPath, service); }
  return service;
}
