import { startWindowsProject } from '../devices/windows-project-transport';
import { openProjectShare } from '../devices/project-smb-session';
import { personalDeviceEnrollmentTeam, readEnrolledAccountDevices } from './personal-device-enrollment';
import { currentEnrollmentTeam } from './team-enrollment-trust';
import { privateAccountDeviceChannel } from './private-account-device-channel';
import { trustedSshFingerprint } from './ssh-peer-identity';
import { promises as fs } from 'node:fs';
import type { Duplex } from 'node:stream';
import type WebSocket from 'ws';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { container } from 'tsyringe';
import type { FileStorageManager } from '../core/file-storage-manager';
import { currentModelOwner } from '../provider/user-model-connections';
import { requestPrivateDevice, openPrivateSshWebSocket, preparePrivateSshWebSocket, RemoteModelAuthenticationRequired } from '../provider/remote-model-connection-client';
import { SystemSettingsService } from '../system-settings-service';
import { RemoteSessionService } from './remote-session-service';
import { readRemoteDeviceIdentity } from './remote-device-identity';
import { SshTunnelStreams, createPrivateSshSession, createSshKey, privateSshDirectory, readSshPublicKey, sshHostingSupported } from './ssh-tunnel-stream';
import { getPublicApiBaseUrl, getAppBaseUrl } from '../../config/remote-config';
import { describeSshAccess } from '@aglit-ai/runtime-api/provider/ssh-access';

type Outgoing = {
  id: string; remoteId: string; directory: string; sequence: number; busy: boolean; touched: number;
  stream: Duplex; disconnected(): boolean; assertCurrent(): Promise<unknown>; stopHeartbeat(): void;
  request(operation: 'closeSshTunnel', body: unknown): Promise<Response>;
  authorizedAt: number; idleRounds: number; projectId?: string;
  wakeSequence?: number; wakeRead?: () => void;
};
type RegistrationCheck = { scope: string; expires: number; devices: Promise<ReadonlySet<string>> };
const RETRYABLE_REGISTRATION_STATUSES = new Set([408, 429, 500, 502, 503, 504]);
// A recent successful inventory stays authoritative while a refresh is slow or
// fails transiently. A refresh that completes without the device revokes at once.
// At 60 s, ten concurrent chat tunnels on a loaded Mike all queued behind one
// timed-out account read and dropped together (2026-12-07).
const REGISTRATION_GRACE_MS = 5 * 60_000;
// Each wire exchange used to re-read the owner, settings and registration twice.
// The ProxyCommand polls continuously, so ten tunnels made hundreds of these
// checks a second and starved the main process. Recheck at most this often per
// tunnel; the destination independently re-authorizes its end every second.
const EXCHANGE_AUTHORIZATION_MS = 2_000;
// An idle tunnel (no input, no output last round) waits this long for output
// instead of returning at once, so a quiet session costs ~1 exchange a second.
const IDLE_EXCHANGE_WAIT_MS = 1_000;
const ACTIVE_EXCHANGE_WAIT_MS = 40;
function waitForReadable(entry: Outgoing, ms: number) {
  const { stream } = entry;
  if (entry.wakeSequence === entry.sequence) return Promise.resolve();
  if (stream.readableLength || stream.destroyed || stream.readableEnded) return Promise.resolve();
  return new Promise<void>(resolve => {
    const done = () => {
      entry.wakeRead = undefined;
      clearTimeout(timer);
      for (const event of ['readable', 'end', 'close', 'error']) stream.off(event, done);
      resolve();
    };
    entry.wakeRead = done;
    const timer = setTimeout(done, ms);
    for (const event of ['readable', 'end', 'close', 'error']) stream.once(event, done);
  });
}

export class SshTunnelService {
  private readonly incoming: SshTunnelStreams;
  private readonly outgoing = new Map<string, Outgoing>();
  private readonly projectSockets = new Set<{ terminate(): void }>();
  private registrationCheck?: RegistrationCheck;
  private clientSweepAt = 0;
  private lastRegistration?: { scope: string; at: number; devices: ReadonlySet<string> };
  constructor(private readonly storage: FileStorageManager) {
    this.incoming = new SshTunnelStreams(storage.userDataPath);
    container.resolve(RemoteSessionService).onClientRevoked(summary =>
      this.incoming.closeRevokedSessions(new Set(summary.sessions
        .filter(session => session.status === 'active')
        .map(session => JSON.stringify([session.userEmail, session.sessionId])))));

    const timer = setInterval(() => {
      // An exchange in progress is not idle, however long a slow check takes.
      for (const value of this.outgoing.values()) {
        // Match the source's window for established project forwards. The local
        // proxy still needs to deliver six 10s SSH keepalives after an IPC stall.
        const idleMs = value.projectId && value.sequence > 0 ? 75_000 : 30_000;
        if (!value.busy && Date.now() - value.touched > idleMs)
          void this.closeOutgoing(value.id, 'no exchange for ' + idleMs / 1000 + ' s');
      }
    }, 1000); timer.unref();
  }
  private async owner(projectOnly = false) {
    if (projectOnly && process.env.AGLIT_LOCAL_GUEST === '1') {
      const {hasMacGuestProjectControl} = await import('../sdk/computer-use-control');
      if (hasMacGuestProjectControl()) return currentModelOwner(this.storage);
    }
    if (!process.argv.includes('--computer-use') || process.env.AGLIT_LOCAL_GUEST === '1')
      throw Error('SSH requires a personal Computer Use installation');
    return currentModelOwner(this.storage);
  }
  /** The account API marks each computer this account enrolled itself (`owned`).
   * Team ownership is a different fact: a member's own computers in a team someone
   * else owns were refused here, which left their Windows projects unavailable.
   * Recheck during live streams too; a successful upgrade is not a lasting grant. */
  private async assertRegisteredOwner(owner: Awaited<ReturnType<typeof currentModelOwner>>, deviceId: string) {
    const scope = JSON.stringify([owner.ownerId, owner.sessionId, owner.email]);
    let check = this.registrationCheck;
    if (check?.scope !== scope || check.expires <= Date.now()) {
      // The endpoint returns the whole account inventory. Source and peer checks
      // can share a fresh read while still validating each requested device.
      const devices = this.readRegisteredDevices(owner);
      const current: RegistrationCheck = { scope, expires: Infinity, devices };
      check = this.registrationCheck = current;
      void devices.then(value => {
        current.expires = Date.now() + 5000;
        if (this.registrationCheck === current) this.lastRegistration = { scope, at: Date.now(), devices: value };
      }, () => { if (this.registrationCheck === current) this.registrationCheck = undefined; });
    }
    // Live SMB tunnels check every exchange. Awaiting each refresh stalled the wire
    // past the CLI's 45s exchange limit on a slow account API and unmounted Mike's
    // project (2026-11-30). A recent successful answer stays authoritative while the
    // refresh runs; a completed refresh that drops the device still revokes at once.
    const last = this.lastRegistration;
    const devices = check.expires === Infinity && last?.scope === scope && Date.now() - last.at < REGISTRATION_GRACE_MS
      ? last.devices : await check.devices;
    if (!devices.has(deviceId)) throw Error('SSH personal device registration revoked');
  }
  private async readRegisteredDevices(owner: Awaited<ReturnType<typeof currentModelOwner>>) {
    // Share this computer's account roster read (single-flight, owner-checked before
    // and after) instead of a second cache of the same URL: each live tunnel re-read
    // it every 5 s on its own, a large share of the Staging device-list load.
    const read = (refreshOnce: boolean) =>
      readEnrolledAccountDevices(this.storage, undefined, { view: 'enrollment', refreshOnce });
    let devices: Awaited<ReturnType<typeof readEnrolledAccountDevices>>;
    try { devices = await read(false); }
    catch (error) {
      // A slow or transiently failing read is retried once; any other status refuses.
      const status = (error as { status?: number }).status;
      if (status !== undefined && !RETRYABLE_REGISTRATION_STATUSES.has(status))
        throw Error(`SSH owner registration unavailable (HTTP ${status})`);
      devices = await read(true);
    }
    const current = await currentModelOwner(this.storage);
    if (current.ownerId !== owner.ownerId || current.sessionId !== owner.sessionId || current.email !== owner.email) throw Error('SSH account changed');
    // The shared read already drops disabled and local-only computers.
    return new Set<string>(devices.filter(device => device.owned === true).map(device => device.deviceId));
  }
  async status() {
    return this.connectionStatus(false);
  }
  private async connectionStatus(projectOnly: boolean) {
    const owner = await this.owner(projectOnly);
    const settings = await container.resolve(SystemSettingsService).getSettings();
    let fingerprint: string | null = null;
    const allowed = projectOnly ? settings.projectSyncEnabled !== false : settings.enableAnywhereAccess === true;
    if (allowed) fingerprint = (await readRemoteDeviceIdentity(this.storage.userDataPath)).fingerprint;
    const enabled = allowed && sshHostingSupported();
    if (enabled) {
      if (!settings.remoteAccessDeviceId) throw Error('SSH registered device required');
      await this.assertRegisteredOwner(owner, settings.remoteAccessDeviceId);
      const current = await container.resolve(SystemSettingsService).getSettings();
      if ((projectOnly ? current.projectSyncEnabled === false : !current.enableAnywhereAccess) || current.remoteAccessDeviceId !== settings.remoteAccessDeviceId)
        throw Error('Remote Control changed during SSH status');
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
    // Discovery is routing metadata. Reuse the same revision-aware inventory
    // as the tunnel's registration checks instead of polling once per command.
    const devices = await readEnrolledAccountDevices(this.storage, undefined, { view: 'enrollment' });
    const current = await this.owner();
    if (current.ownerId !== owner.ownerId || current.sessionId !== owner.sessionId || current.email !== owner.email) throw Error('SSH account changed');
    return describeSshAccess(devices);
  }
  async assertIncoming(email: string, token: string, expectedSession?: string, projectOnly = false) {
    const owner = await this.owner(projectOnly);
    const settings = await container.resolve(SystemSettingsService).getSettings();
    if (projectOnly && settings.projectSyncEnabled === false) throw Error('Project Sync is off');
    if (!sshHostingSupported() || !settings.enableAnywhereAccess || (!projectOnly && email !== owner.email)) throw Error('SSH owner access denied');
    if (!settings.remoteAccessDeviceId) throw Error('SSH registered device required');
    await this.assertRegisteredOwner(owner, settings.remoteAccessDeviceId);
    const session = (await container.resolve(RemoteSessionService).validateSessionToken({ userEmail: email, sessionToken: token })).session;
    if (!session || expectedSession && session.sessionId !== expectedSession) throw Error('SSH viewer session revoked');
    return session.sessionId;
  }
  async remote(action: 'open' | 'close', email: string, token: string, body: any, peerKey?: string | null, projectOnly = false) {
    const session = await this.assertIncoming(email, token, undefined, projectOnly);
    const binding = JSON.stringify([email, session, projectOnly]);
    if (action === 'open') {
      // The relay cannot inspect the encrypted body. Refuse a shell, bare port
      // forward or phone delegation on the signed computer-to-computer route.
      if (projectOnly && (!body.project_id || body.phone_proof ||
          (body.purpose !== 'project-smb' && body.purpose !== 'smb3')))
        throw Error('Authenticated project stream required');
      const assertCurrent = async () => {
        await this.assertIncoming(email, token, session, projectOnly);
        if (body.project_id && (await container.resolve(SystemSettingsService).getSettings()).projectSyncEnabled === false)
          throw Error('Project Sync is off');
      };
      if (body.project_id) await assertCurrent();
      if (body.purpose === 'project-smb') {
        if (!peerKey || !body.project_id || body.public_key) throw Error('Authenticated project stream required');
        return this.incoming.openSmb(binding, assertCurrent,
          () => openProjectShare(this.storage, body.project_id, peerKey, body.client_platform, email, body.phone_proof ? {proof:body.phone_proof,token} : undefined));
      }
      if (body.project_id && (body.purpose !== 'smb3' || !peerKey)) throw Error('Authenticated project viewer required');
      return this.incoming.open(binding, body.public_key, assertCurrent,
        body.purpose, body.project_id ? () => openProjectShare(this.storage, body.project_id, peerKey!, body.client_platform, email) : undefined);
    }
    await this.incoming.close(body.tunnel_id, binding); return { closed: true };
  }
  async claimStream(email: string, token: string, sessionId: string, tunnelId: string, projectOnly = false) {
    await this.assertIncoming(email, token, sessionId, projectOnly);
    return this.incoming.claim(JSON.stringify([email, sessionId, projectOnly]), tunnelId);
  }
  async mountWindowsProject(record: import('../devices/project-share-registry.cjs').FolderSyncRecord,
      authentication?: {challenge_id:string; code:string}, foreground = false) {
    const group = record.folder.account_group_id, source = record.folder.source;
    if (process.platform !== 'win32' || !group || !source || record.folder.role !== 'follow')
      throw Error('Registered Windows project required');
    const owner = await this.owner();
    const identity = async () => {
      const current = await this.owner();
      const settings = await container.resolve(SystemSettingsService).getSettings();
      if (current.ownerId !== record.scope.ownerId || current.sessionId !== owner.sessionId ||
          settings.projectSyncEnabled === false || settings.remoteAccessDeviceId !== record.scope.deviceId)
        throw Error('Project owner or enrollment changed');
      await this.assertRegisteredOwner(current, record.scope.deviceId);
      return current;
    };
    await identity();
    let closeTunnel: (() => Promise<void>) | undefined;
    const prepare = async () => {
      await identity();
      const team = await currentEnrollmentTeam(this.storage, record.scope.deviceId, 'required');
      if (trustedSshFingerprint(source.device_id,team?.computers ?? []) !== source.identity_fingerprint)
        throw Error('Project source identity changed');
      // The project host matches the signing key to the enrolled computer.
      const deps = {...privateAccountDeviceChannel(this.storage, source, undefined, async () => team),
        nativeDeviceOnly:true, origin:getPublicApiBaseUrl(), consoleOrigin:getAppBaseUrl(), identity};
      const response = await requestPrivateDevice(deps,'openSshTunnel',
        {purpose:'project-smb',project_id:group,client_platform:'win32'},AbortSignal.timeout(25000),authentication,{foreground});
      if (!response.ok) throw Error('Project source declined the SMB connection');
      const {tunnel_id,project} = await response.json() as {tunnel_id:string; project?:{groupId:string;user:string;password:string}};
      if (typeof tunnel_id !== 'string' || !/^[a-f0-9-]{36}$/.test(tunnel_id)) throw Error('Invalid project session');
      let closing: Promise<void> | undefined;
      closeTunnel = () => closing ??= requestPrivateDevice(deps,'closeSshTunnel',{tunnel_id},AbortSignal.timeout(10000)).then(() => {}, () => {});
      if (project?.groupId !== group || project.user !== 'projectmember' || !/^[a-f0-9]{64}$/.test(project.password))
        throw Error('Invalid project credentials');
      return { request: await preparePrivateSshWebSocket(deps, tunnel_id),
        project: { share: group, user: project.user, password: project.password } };
    };
    const transport = startWindowsProject(prepare, identity);
    this.projectSockets.add(transport);
    void transport.closed.then(() => { this.projectSockets.delete(transport); void closeTunnel?.(); });
    try { return await transport.ready; }
    catch (error) { await closeTunnel?.(); throw error; }
  }
  async connect(input: { device_id: string; identity_fingerprint?: string; challenge_id?: string; code?: string; purpose?: 'smb3' | 'exec'; project_id?: string; foreground?: 'true' }) {
    // No fixed tunnel count: idle tunnels have bounded lifetimes and every open
    // tunnel is bound to a live, authorized peer connection.
    return await this.connectPrepared(input);
  }
  private async connectPrepared(input: { device_id: string; identity_fingerprint?: string; challenge_id?: string; code?: string; purpose?: 'smb3' | 'exec'; project_id?: string; foreground?: 'true' }) {
    const projectOnly = input.purpose === 'smb3' && Boolean(input.project_id);
    const owner = await this.owner(projectOnly);
    if (process.platform !== 'win32' && (process.platform !== 'darwin' || process.getuid?.() === 0))
      throw Error('SSH requires a Windows or non-root macOS client.');
    // Hosting is optional for an enrolled client. Project tunnels still require Project Sync.
    const settings = container.resolve(SystemSettingsService);
    const localDeviceId = (await settings.getSettings()).remoteAccessDeviceId;
    if (!localDeviceId) throw Error('SSH local registered device required');
    const assertClientAccess = async () => {
      const access = await settings.getSettings();
      if (projectOnly && access.projectSyncEnabled === false) throw Error('Project Sync is off');
      if (access.remoteAccessDeviceId !== localDeviceId) throw Error('SSH client device changed');
    };
    await assertClientAccess();
    await this.assertRegisteredOwner(owner, localDeviceId);
    await assertClientAccess();
    const team = input.project_id
      ? await currentEnrollmentTeam(this.storage, localDeviceId, 'required')
      : await personalDeviceEnrollmentTeam(this.storage, localDeviceId);
    const fingerprint = trustedSshFingerprint(input.device_id, team?.computers ?? []);
    if (input.identity_fingerprint !== undefined && input.identity_fingerprint !== fingerprint)
      throw Error('SSH target identity changed');
    if (input.project_id) {
      if (!projectOnly) throw Error('Project access requires an SMB tunnel');
      const { folderSync } = await import('../devices/folder-sync-service');
      const { record } = await folderSync(this.storage).account.admission(input.project_id);
      if (record.folder.role !== 'follow' || record.folder.source?.device_id !== input.device_id ||
          record.folder.source.identity_fingerprint !== fingerprint)
        throw Error('Project source identity changed');
    }
    const refreshed = await this.owner(projectOnly);
    if (refreshed.ownerId !== owner.ownerId || refreshed.sessionId !== owner.sessionId ||
        refreshed.email !== owner.email) throw Error('SSH account changed during identity resolution');
    const endpoint = { device_id: input.device_id, identity_fingerprint: fingerprint };
    const identity = async (requireEnabled: boolean) => {
      const current = await this.owner(projectOnly);
      if (current.ownerId !== owner.ownerId || current.sessionId !== owner.sessionId || current.email !== owner.email)
        throw Error('SSH account changed');
      if (requireEnabled) {
        await assertClientAccess();
        await this.assertRegisteredOwner(current, localDeviceId);
        await assertClientAccess();
      }
      return current;
    };
    // Present the same enrolled client certificate as employee requests. Without it
    // SSH depended on an employee read having authenticated the shared in-memory client
    // first; after a restart or a slow peer it fell back to a fresh code challenge.
    const channel = privateAccountDeviceChannel(this.storage, endpoint, undefined,
      input.project_id ? async () => team : undefined);
    const deps = { ...channel,
      nativeDeviceOnly: Boolean(input.project_id), endpoint, origin: getPublicApiBaseUrl(), consoleOrigin: getAppBaseUrl(),
      identity: () => identity(true),
      assertDevice: input.project_id ? channel.assertDevice :
        async (deviceId: string) => this.assertRegisteredOwner(await identity(true), deviceId) };
    await this.sweepClientDirectories();
    const directory = await createPrivateSshSession(this.storage.userDataPath, 'client-');
    let remoteId: string | undefined;
    let socket: WebSocket | undefined;
    let heartbeat: NodeJS.Timeout | undefined;
    // Without a real challenge response, allow the enrolled client to present
    // its certificate even on the first owner SSH request after a restart.
    const authentication = input.challenge_id && input.code
      ? { challenge_id: input.challenge_id, code: input.code } : undefined;
    const request = (operation: 'openSshTunnel' | 'closeSshTunnel', body: unknown) =>
      requestPrivateDevice(operation === 'closeSshTunnel' ? { ...deps, identity: () => identity(false) } : deps,
        operation, body, AbortSignal.timeout(20000), authentication,
        { foreground: input.foreground === 'true' && operation === 'openSshTunnel' });
    try {
      const identityFile = await createSshKey(directory, 'identity');
      const public_key = await readSshPublicKey(identityFile);
      let response = await request('openSshTunnel', { public_key, ...(input.purpose ? { purpose: input.purpose } : {}), ...(input.project_id ? { project_id: input.project_id, client_platform: process.platform } : {}) });
      // Older desktops reject unknown purposes before opening a tunnel.
      // Never retry an authentication failure or a command that already ran.
      if (input.purpose === 'exec' && response.status === 400) {
        response = await request('openSshTunnel', { public_key });
      }
      if (!response.ok) throw Error(`SSH tunnel request failed (HTTP ${response.status})`);
      const result = await response.json() as { tunnel_id: string; username: string; host_key: string; project?: { port: number; groupId: string; user: string; password: string } };
      if (!/^[a-f0-9-]{36}$/.test(result.tunnel_id) || !/^[A-Za-z0-9._-]{1,64}$/.test(result.username) || !/^ssh-ed25519 [A-Za-z0-9+/]{68}$/.test(result.host_key))
        throw Error('Invalid SSH endpoint identity');
      remoteId = result.tunnel_id;
      const knownHostsFile = path.join(directory, 'known_hosts'), host = 'aglit-' + input.device_id;
      await fs.writeFile(knownHostsFile, host + ' ' + result.host_key + '\n', { mode: 0o600 });
      const id = randomUUID();
      let projectMount;
      if (input.project_id) {
        const share = result.project;
        if (!share || share.groupId !== input.project_id || !Number.isInteger(share.port) || share.port < 1024 || share.port > 65535 ||
            share.user !== 'projectmember' || !/^[a-f0-9]{64}$/.test(share.password)) throw Error('Invalid project share response');
        const secretFile = path.join(directory, 'smb-password');
        await fs.writeFile(secretFile, share.password, { flag: 'wx', mode: 0o600 });
        projectMount = { port: share.port, share: share.groupId, user: share.user, secret_file: secretFile };
      }
      const connection = await openPrivateSshWebSocket(deps, remoteId);
      socket = connection.socket;
      await identity(true);
      const stream = connection.stream;
      stream.on('error', () => { /* Report connection failure on the next native read. */ });
      // A busy relay or source can answer one ping late. Two missed pongs (30 s)
      // mean the relay is gone; OpenSSH keepalives cover a dead destination.
      let missed = 0;
      socket.on('pong', () => { missed = 0; });
      heartbeat = setInterval(() => { if (missed >= 2) { socket!.terminate(); return; } missed++; if (socket!.readyState === 1) socket!.ping(); }, 15000); heartbeat.unref();
      this.outgoing.set(id, { id, remoteId, directory, sequence: 0, busy: false, touched: Date.now(), request, stream, disconnected: () => socket!.readyState === 3,
        assertCurrent: () => identity(true), stopHeartbeat: () => clearInterval(heartbeat), authorizedAt: Date.now(), idleRounds: 0, projectId: input.project_id });
      return { tunnel_id: id, username: result.username, host, identity_file: identityFile, known_hosts_file: knownHostsFile, ...(projectMount ? { project_mount: projectMount } : {}) };
    } catch (error) {
      clearInterval(heartbeat); socket?.terminate();
      if (remoteId) await request('closeSshTunnel', { tunnel_id: remoteId }).catch(() => undefined);
      await fs.rm(directory, { recursive: true, force: true });
      if (error instanceof RemoteModelAuthenticationRequired) return { authentication_required: true, challenge_id: error.challengeId, console_url: error.consoleUrl };
      throw error;
    }
  }
  async exchangeOutgoing(input: { tunnel_id: string; sequence: number; data: string; eof: boolean; wake?: boolean; wideRead?: boolean }) {
    const entry = this.outgoing.get(input.tunnel_id);
    // A local write may arrive during an idle read. Only interrupt that exact
    // poll. Never move bytes, extend a lease or consume a sequence on a wake.
    if (input.wake) {
      if (entry?.projectId && !input.data && !input.eof && entry.sequence === input.sequence) {
        entry.wakeSequence = input.sequence;
        entry.wakeRead?.();
      }
      return {woken:true};
    }
    if (!entry || entry.busy || entry.sequence !== input.sequence) throw Error('SSH source tunnel unavailable or out of sequence');
    entry.busy = true; entry.touched = Date.now();
    try {
      const authorize = async () => {
        if (Date.now() - entry.authorizedAt < EXCHANGE_AUTHORIZATION_MS) return;
        await entry.assertCurrent(); entry.authorizedAt = Date.now();
      };
      await authorize();
      const bytes = Buffer.from(input.data, 'base64');
      if (bytes.length > 16384 || bytes.toString('base64') !== input.data) throw Error('Invalid SSH input');
      if (bytes.length) await new Promise<void>((resolve, reject) => entry.stream.write(bytes, error => error ? reject(error) : resolve()));
      if (input.eof && !entry.stream.writableEnded) entry.stream.end();
      // Wait briefly while bytes are flowing; once a round passed with nothing
      // either way, hold the request until output arrives (long poll).
      if (!bytes.length) await waitForReadable(entry, entry.idleRounds ? IDLE_EXCHANGE_WAIT_MS : ACTIVE_EXCHANGE_WAIT_MS);
      await authorize();
      // Drain bytes already available without waiting to fill a larger frame.
      // Older proxies and non-project tunnels retain the 16 KiB wire limit.
      const wideRead = entry.projectId && input.wideRead === true;
      const bytesRead = Math.min(wideRead ? 65536 : 16384, entry.stream.readableLength);
      const output: Buffer = bytesRead ? entry.stream.read(bytesRead) : Buffer.alloc(0);
      entry.idleRounds = bytes.length || output.length ? 0 : entry.idleRounds + 1;
      const result = { ...(entry.projectId ? { canWake:true, canRead64KiB:true, moreBuffered:entry.stream.readableLength > 0 } : {}), sequence: input.sequence, data: output.toString('base64'), closed: (entry.disconnected() || entry.stream.destroyed || entry.stream.readableEnded) && !entry.stream.readableLength };
      entry.sequence++; entry.touched = Date.now();
      if (result.closed) await this.closeOutgoing(entry.id, entry.disconnected() ? 'relay connection closed' : 'stream ended');
      return result;
    } catch (error) { await this.closeOutgoing(entry.id, error instanceof Error ? error.message : 'exchange failed'); throw error; }
    finally { entry.busy = false; }
  }
  /** Outgoing tunnel folders are removed on close, but an app quit, crash or killed mount
   *  worker skipped that (Miki kept 47, the oldest from Nov 18). OpenSSH reads the key and
   *  known_hosts only while connecting, so a folder an hour old is safe to remove. */
  private async sweepClientDirectories() {
    if (Date.now() - this.clientSweepAt < 60 * 60_000) return;
    this.clientSweepAt = Date.now();
    try {
      const root = await privateSshDirectory(this.storage.userDataPath);
      const live = new Set([...this.outgoing.values()].map(entry => path.resolve(entry.directory)));
      for (const name of await fs.readdir(root)) {
        const directory = path.join(root, name);
        if (!name.startsWith('client-') || live.has(path.resolve(directory))) continue;
        const stats = await fs.lstat(directory).catch(() => undefined);
        if (stats?.isDirectory() && Date.now() - stats.mtimeMs > 60 * 60_000)
          await fs.rm(directory, { recursive: true, force: true }).catch(() => undefined);
      }
    } catch (error) { console.warn('[SSH] Tunnel folder cleanup failed:', error instanceof Error ? error.message : error); }
  }
  /** `reason` is set when this computer ends the tunnel on its own; a requested close passes none.
   *  Logged for project shares only: it is this follower's record of why its mount dropped. */
  async closeOutgoing(id: string, reason?: string) {
    const entry = this.outgoing.get(id); if (!entry) return;
    if (reason && entry.projectId) console.warn('[SSH] Closing project share tunnel', { tunnelId: id, sourceTunnelId: entry.remoteId,
      projectId: entry.projectId, reason, exchanges: entry.sequence, pid: process.pid });
    this.outgoing.delete(id); entry.stopHeartbeat(); entry.stream.destroy();
    await entry.request('closeSshTunnel', { tunnel_id: entry.remoteId }).catch(() => undefined);
    await fs.rm(entry.directory, { recursive: true, force: true });
  }
  async stopIncoming() {
    await this.incoming.closeAll();
  }
  async stopProjects() {
    for (const socket of this.projectSockets) socket.terminate();
    await Promise.all([this.incoming.closeProjects(), ...[...this.outgoing.values()]
      .filter(entry => entry.projectId).map(entry => this.closeOutgoing(entry.id, 'Project Sync disabled'))]);
  }
  async stop() { for (const socket of this.projectSockets) socket.terminate(); this.registrationCheck = undefined; this.lastRegistration = undefined; await this.incoming.closeAll(); await Promise.all([...this.outgoing.keys()].map(id => this.closeOutgoing(id, 'app stopping'))); }
}
// Native controls and API routes may be bundled separately in the same process.
const registry = globalThis as typeof globalThis & { __aglitPrivateSshServices?: Map<string, SshTunnelService> };
const services = registry.__aglitPrivateSshServices ??= new Map<string, SshTunnelService>();
export function sshTunnels(storage: FileStorageManager) {
  let service = services.get(storage.userDataPath);
  if (!service) { service = new SshTunnelService(storage); services.set(storage.userDataPath, service); }
  return service;
}
