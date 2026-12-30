import type { ProjectShareSession } from '../devices/project-smb-session';
import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { launchWindowsSshd, reserveWindowsSshPort, windowsOpenSshBinary, windowsPrivateSshDirectory } from './windows-ssh';
import { startWindowsSshExec } from './windows-ssh-exec';

export const SSH_CHUNK_BYTES = 16384;
const MAX_BUFFER_BYTES = 256 * 1024;
const IDLE_MS = 30_000;
const quote = (value: string) => '"' + value.replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
const windows = process.platform === 'win32';
export const sshHostingSupported = () => windows || (process.platform === 'darwin' && process.getuid?.() !== 0);

async function stopSshProcess(child?: ChildProcess) {
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return;
  await new Promise<void>((resolve, reject) => {
    const done = (error?: Error) => {
      clearTimeout(escalate); clearTimeout(deadline);
      child.off('exit', exited); child.off('error', failed);
      error ? reject(error) : resolve();
    };
    const exited = () => done(), failed = (error: Error) => done(error);
    const escalate = setTimeout(() => child.kill('SIGKILL'), 1000);
    const deadline = setTimeout(() => done(Error('SSH process did not exit after revocation')), 3000);
    child.once('exit', exited); child.once('error', failed);
    child.kill('SIGTERM');
  });
}

/** Private per-user files only. Never changes ~/.ssh, system sshd or Remote Login. */
export async function privateSshDirectory(parent: string) {
  const directory = path.join(parent, 'ssh-tunnel');
  if (windows) return windowsPrivateSshDirectory(directory);
  await fs.mkdir(directory, { mode: 0o700, recursive: true });
  const stat = await fs.lstat(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink() || stat.uid !== process.getuid?.() || (stat.mode & 0o077))
    throw Error('Private SSH directory required');
  return directory;
}
export async function createPrivateSshSession(parent: string, prefix: 'session-' | 'client-') {
  const root = await privateSshDirectory(parent);
  return windows ? windowsPrivateSshDirectory(path.join(root, prefix + randomUUID())) : fs.mkdtemp(path.join(root, prefix));
}
export async function createSshKey(directory: string, name: string) {
  const key = path.join(directory, name);
  const binary = windows ? windowsOpenSshBinary('ssh-keygen') : '/usr/bin/ssh-keygen';
  execFileSync(binary, ['-q', '-t', 'ed25519', '-N', '', '-f', key], { timeout: 10000, stdio: 'ignore', windowsHide: true });
  return key;
}
export async function readSshPublicKey(key: string) {
  const content = (await fs.readFile(key + '.pub', 'utf8')).trim().split(/\s+/).slice(0, 2).join(' ');
  if (!/^ssh-ed25519 [A-Za-z0-9+/]{68}$/.test(content)) throw Error('Ed25519 SSH key required');
  return content;
}

type Entry = {
  project?: ProjectShareSession;
  rawProjectStream?: true;
  /** Holds the share's loopback port from open until its process starts on claim. */
  projectPort?: net.Server;
  claimOffer?: () => void;
  closeOffer?: () => void;
  pendingSshd?: { peer: net.Socket; config: string };
  windowsExec?: { username: string; publicKey: string; key: string };
  pendingWindowsSshd?: string;
  id: string; binding: string; directory?: string; socket?: net.Socket; child?: ChildProcess;
  closed: boolean; output: Buffer; touched: number;
  assertCurrent(): Promise<void>; checking: boolean; timer: NodeJS.Timeout;
  /** Last time the ongoing authorization check was answered and passed. */
  authorizedAt: number; unansweredLoggedAt?: number;
  claimed?: boolean; capture?: (bytes: Buffer) => void;
};
// A live tunnel re-checks authorization every second. An account service that
// does not answer has denied nothing: one slow Staging API switch timed the
// check out once and closed all 18 project mounts (Agle, 2026-12-13). Keep the
// tunnel on the last passed check for this long; any real refusal still closes
// it at once, and so does an unanswered check past the limit.
const UNANSWERED_AUTHORIZATION_MS = 120_000;
function authorizationUnanswered(error: unknown): boolean {
  for (let value: unknown = error, depth = 0; value instanceof Error && depth < 4; value = value.cause, depth += 1) {
    const status = 'status' in value ? Number(value.status) : 0;
    if (value.name === 'TimeoutError' || (value instanceof TypeError && value.message === 'fetch failed') ||
        [408, 429, 500, 502, 503, 504].includes(status) ||
        /timed out|unavailable \(HTTP (?:408|429|5\d\d)\)/.test(value.message)) return true;
  }
  return false;
}
type StreamCloseCause = 'relay-error' | 'relay-close' | 'invalid-frame' | 'stream-error' | 'stream-close' | 'source-socket-error' | 'source-socket-close';
type TunnelCloseCause = StreamCloseCause | 'idle' | 'authorization' | 'share-exit' | 'revoked' | 'app-stop' | 'requested';

/** Each authenticated viewer session prepares one
 * SSH endpoint over a local TCP socket (macOS auditing requires a socket, not pipes).
 * The listener exists only during the local handoff and never binds a LAN address.
 */
export class SshTunnelStreams {
  private readonly entries = new Map<string, Entry>();
  private readonly closing = new Map<string, { binding: string; pending: Promise<void> }>();
  constructor(private readonly profile: string) {}

  async open(binding: string, publicKey: string, assertCurrent: () => Promise<void>, purpose?: 'smb3' | 'exec', openProject?: () => Promise<ProjectShareSession>) {
    if (purpose !== undefined && purpose !== 'smb3' && purpose !== 'exec') throw Error('Invalid private SSH purpose');
    if (!sshHostingSupported()) throw Error('Aglit SSH hosting requires Windows or a non-root macOS process.');
    if (!/^ssh-ed25519 [A-Za-z0-9+/]{68}$/.test(publicKey)) throw Error('Invalid SSH public key');
    let openedId: string | undefined;
    let project: ProjectShareSession | undefined, projectPort: net.Server | undefined;
    let directory: string | undefined, server: net.Server | undefined, socket: net.Socket | undefined, peerSocket: net.Socket | undefined;
    try {
      await assertCurrent();
      const sshd = windows ? windowsOpenSshBinary('sshd') : '/usr/sbin/sshd';
      directory = await createPrivateSshSession(this.profile, 'session-');
      const key = await createSshKey(directory, 'host');
      const currentUsername = os.userInfo().username;
      const username = windows ? currentUsername.toLowerCase() : currentUsername;
      if (!/^[A-Za-z0-9._-]{1,64}$/.test(username)) throw Error('Unsupported local SSH account');
      const authorized = path.join(directory, 'authorized_keys'), config = path.join(directory, 'sshd_config');
      const smb = purpose === 'smb3';
      // A file-sharing session can open the loopback SMB server only.
      // MaxSessions=0 also denies shell, command, and subsystem sessions.
      project = await openProject?.();
      if (project) {
        projectPort = net.createServer(peer => peer.destroy());
        await new Promise<void>((resolve, reject) => { projectPort!.once('error', reject); projectPort!.listen(0, '127.0.0.1', resolve); });
      }
      const sharePort = projectPort && (projectPort.address() as net.AddressInfo).port;
      const smbTarget = '127.0.0.1:' + (sharePort ?? 445);
      const keyOptions = smb ? `restrict,port-forwarding,permitopen="${smbTarget}"` : 'restrict,pty';
      await fs.writeFile(authorized, keyOptions + ' ' + publicKey + '\n', { mode: 0o600 });
      const configPath = (value: string) => quote(windows ? value.replace(/\\/g, '/') : value);
      await fs.writeFile(config, [
        'HostKey ' + configPath(key), 'AuthorizedKeysFile ' + configPath(authorized), 'AllowUsers ' + username,
        'AuthenticationMethods publickey', 'PubkeyAuthentication yes', 'PasswordAuthentication no',
        'KbdInteractiveAuthentication no', 'HostbasedAuthentication no', 'StrictModes yes',
        ...(windows
          ? ['ListenAddress 127.0.0.1', 'PidFile none', 'MaxStartups 1', 'LogLevel INFO']
          : ['GSSAPIAuthentication no', 'UsePAM no', 'PermitRootLogin no', 'LogLevel ERROR']),
        ...(smb
          ? ['AllowTcpForwarding local', 'PermitOpen ' + smbTarget, 'PermitListen none', 'MaxSessions 0']
          : ['DisableForwarding yes', 'MaxSessions 4', 'Subsystem sftp internal-sftp']),
        'PermitUserRC no', 'PermitUserEnvironment no', 'LoginGraceTime 20', 'MaxAuthTries 2',
      ].join('\n') + '\n', { mode: 0o600 });
      execFileSync(sshd, ['-t', '-f', config], { timeout: 5000, stdio: 'ignore', windowsHide: true });
      await assertCurrent();
      const windowsExec = windows && purpose === 'exec' ? { username, publicKey, key } : undefined;
      if (!windows || windowsExec) {
        let accept!: () => void;
        const accepted = new Promise<void>(resolve => { accept = resolve; });
        server = net.createServer({ pauseOnConnect: true }, peer => {
          if (peerSocket) { peer.destroy(); return; }
          peerSocket = peer;
          peer.once('error', () => socket?.destroy());
          // A local process racing the handoff cannot authenticate without the
          // ephemeral source private key. Accept exactly one socket and close.
          server!.close();
          accept();
        });
        await new Promise<void>((resolve, reject) => { server!.once('error', reject); server!.listen(0, '127.0.0.1', resolve); });
        const address = server.address(); if (!address || typeof address === 'string') throw Error('Local SSH handoff failed');
        socket = net.createConnection({ host: '127.0.0.1', port: address.port });
        await Promise.all([accepted, new Promise<void>((resolve, reject) => { socket!.once('connect', resolve); socket!.once('error', reject); })]);
      }
      const id = randomUUID();
      const entry: Entry = { id, binding, directory, socket, pendingSshd: peerSocket && { peer: peerSocket, config },
        windowsExec, pendingWindowsSshd: windows && !windowsExec ? config : undefined,
        project, projectPort, closed: false, output: Buffer.alloc(0), touched: Date.now(), authorizedAt: Date.now(),
        assertCurrent: async () => { await assertCurrent(); await project?.assertCurrent(); }, checking: false, timer: undefined! };
      this.observe(entry);
      this.entries.set(id, entry); openedId = id;
      void project?.closed.finally(() => this.close(id, binding, 'share-exit')).catch(() => undefined);
      console.info('[SshTunnel] opened', id);
      await assertCurrent();
      return { tunnel_id: id, username, host_key: await readSshPublicKey(key),
        ...(project ? { project: { port: sharePort, groupId: project.groupId, user: project.user, password: project.password } } : {}) };
    } catch (error) {
      if (openedId) await this.close(openedId, binding);
      else { projectPort?.close(); await project?.close(); }
      server?.close(); socket?.destroy(); peerSocket?.destroy();
      if (directory) await fs.rm(directory, { recursive: true, force: true });
      throw error;
    }
  }

  private observe(entry: Entry) {
    const {id, binding} = entry;
    if (entry.socket) this.observeSocket(entry, entry.socket);
    entry.timer = setInterval(() => {
      // A mounted raw SMB share can sit idle indefinitely and the proxy may
      // answer WebSocket pings itself. Once claimed, follow transport closure
      // and ongoing authorization instead of waiting for filesystem traffic.
      // A managed project forward can miss three 10s keepalives during a
      // relay stall. Give the client its six probes plus a scheduling margin.
      // Ordinary shells and unclaimed connections keep their 30s deadline.
      const idleMs = entry.project && entry.claimed ? 75_000 : IDLE_MS;
      if (!(entry.rawProjectStream && entry.claimed) && Date.now() - entry.touched > idleMs) {
        console.warn('[SshTunnel] closing idle tunnel', { id, project: Boolean(entry.project),
          claimed: Boolean(entry.claimed), idleSeconds: Math.round((Date.now() - entry.touched) / 1000) });
        void this.close(id, binding, 'idle');
        return;
      }
      // A stalled authorization promise must not extend an existing grant forever.
      if (Date.now() - entry.authorizedAt >= UNANSWERED_AUTHORIZATION_MS) {
        void this.close(id, binding, 'authorization');
        return;
      }
      if (!entry.checking) { entry.checking = true; void entry.assertCurrent().then(() => { entry.authorizedAt = Date.now(); }, error => {
        const reason = error instanceof Error ? error.message : 'unknown error';
        const unansweredSeconds = Math.round((Date.now() - entry.authorizedAt) / 1000);
        if (authorizationUnanswered(error) && Date.now() - entry.authorizedAt < UNANSWERED_AUTHORIZATION_MS) {
          if (Date.now() - (entry.unansweredLoggedAt ?? 0) >= 15_000) {
            entry.unansweredLoggedAt = Date.now();
            console.warn('[SshTunnel] authorization check unanswered; keeping the tunnel', { tunnelId: id, reason, unansweredSeconds });
          }
          return;
        }
        console.warn('[SshTunnel] closing tunnel after authorization check:', reason, { tunnelId: id, unansweredSeconds });
        return this.close(id, binding, 'authorization');
      }).finally(() => { entry.checking = false; }); }
    }, 1000); entry.timer.unref();
  }

  private observeSocket(entry: Entry, socket: net.Socket) {
    entry.capture = bytes => {
      entry.output = Buffer.concat([entry.output, bytes]);
      if (entry.output.length >= SSH_CHUNK_BYTES) socket.pause();
      if (entry.output.length > MAX_BUFFER_BYTES) void this.close(entry.id, entry.binding);
    };
    socket.on('data', entry.capture);
    socket.on('error', () => { entry.closed = true; }); socket.on('close', () => { entry.closed = true; });
  }

  /** The share process exists only while a viewer holds its tunnel. */
  private async startProject(entry: Entry, project: ProjectShareSession) {
    const live = () => this.entries.get(entry.id) === entry && !entry.closed;
    const hold = entry.projectPort;
    let port = 0;
    if (hold) {
      port = (hold.address() as net.AddressInfo).port;
      entry.projectPort = undefined;
      await new Promise<void>(resolve => { hold.close(() => resolve()); });
    }
    try { port = await project.start(port); }
    catch (error) {
      if (live()) console.warn('[SshTunnel] project share did not start', { tunnelId: entry.id, projectId: project.groupId,
        reason: error instanceof Error ? error.message : 'unknown error' });
      throw error;
    }
    // Access can end while the process starts.
    await entry.assertCurrent();
    if (!live()) throw Error('SSH stream unavailable');
    if (!entry.rawProjectStream) return;
    const socket = net.createConnection({ host: '127.0.0.1', port });
    entry.socket = socket;
    this.observeSocket(entry, socket);
    await new Promise<void>((resolve, reject) => {
      socket.once('connect', resolve); socket.once('error', reject);
      socket.once('close', () => reject(Error('Project share handoff closed')));
    });
  }

  // The caller can select only an admitted registered project. The host
  // allocates both the share and its loopback port inside the owner session.
  async openSmb(binding: string, assertCurrent: () => Promise<void>, acquire: () => Promise<ProjectShareSession>) {
    let project: ProjectShareSession | undefined;
    const id = randomUUID();
    try {
      await assertCurrent();
      project = await acquire();
      const share = project;
      const entry: Entry = { id, binding, project, rawProjectStream: true, closed:false, output:Buffer.alloc(0),
        touched:Date.now(), authorizedAt:Date.now(), checking:false, timer:undefined!,
        assertCurrent:async () => { await assertCurrent(); await share.assertCurrent(); } };
      this.observe(entry);
      this.entries.set(id, entry);
      void share.closed.finally(() => this.close(id, binding, 'share-exit')).catch(() => undefined);
      await entry.assertCurrent();
      return { tunnel_id:id, project:{ groupId:share.groupId, user:share.user, password:share.password } };
    } catch (error) {
      if (this.entries.has(id)) await this.close(id,binding);
      else await project?.close();
      throw error;
    }
  }

  /** One authenticated WebSocket consumes the prepared OpenSSH socket. No new
   * network listener or destination is selected by the caller. */
  async offer(id: string, peerKey: string) {
    const entry = this.entries.get(id);
    if (!entry || entry.closed || entry.claimed) throw Error('SSH stream unavailable');
    const { offerPeerStream } = await import('./peer-stream-listener');
    const offer = await offerPeerStream(id, peerKey);
    if (!offer) return;
    if (this.entries.get(id) !== entry || entry.closed || entry.claimed) {
      offer.close();
      throw Error('SSH stream expired');
    }
    entry.closeOffer = offer.close;
    entry.claimOffer = offer.claim;
    return offer.route;
  }

  async claim(binding: string, id: string) {
    const entry = this.entries.get(id);
    if (!entry || entry.binding !== binding || entry.claimed || entry.closed) throw Error('SSH stream unavailable');
    entry.claimed = true;
    entry.claimOffer?.();
    entry.touched = Date.now();
    try {
      await entry.assertCurrent();
      if (this.entries.get(id) !== entry || entry.closed) throw Error('SSH stream unavailable');
      if (entry.project) await this.startProject(entry, entry.project);
      if (entry.windowsExec && entry.pendingSshd) {
        const { key, username, publicKey } = entry.windowsExec;
        startWindowsSshExec(entry.pendingSshd.peer, key, username, publicKey, entry.assertCurrent,
          child => { entry.child = child; });
      } else if (entry.pendingWindowsSshd) {
        const port = await reserveWindowsSshPort();
        if (this.entries.get(id) !== entry || entry.closed) throw Error('SSH stream unavailable');
        const { child, ready } = launchWindowsSshd(entry.pendingWindowsSshd, port);
        entry.child = child;
        child.once('exit', () => entry.socket?.destroy());
        await ready;
        await entry.assertCurrent();
        if (this.entries.get(id) !== entry || entry.closed || child.exitCode !== null || child.signalCode !== null) throw Error('SSH stream unavailable');
        const socket = net.createConnection({ host: '127.0.0.1', port });
        entry.socket = socket;
        this.observeSocket(entry, socket);
        await new Promise<void>((resolve, reject) => {
          socket.once('connect', resolve);
          socket.once('error', reject);
          socket.once('close', () => reject(Error('Windows SSH loopback handoff closed')));
        });
        entry.pendingWindowsSshd = undefined;
      } else if (entry.pendingSshd) {
        // Start OpenSSH's login clock once the authorized viewer has a transport.
        const { peer, config } = entry.pendingSshd;
        entry.child = spawn('/usr/sbin/sshd', ['-i', '-e', '-f', config], { stdio: [peer, peer, 'ignore'] });
        entry.child.on('error', () => entry.socket?.destroy());
        peer.destroy();
        entry.pendingSshd = undefined;
      }
      if (!entry.socket || this.entries.get(id) !== entry || entry.closed) throw Error('SSH stream unavailable');
    }
    catch (error) { await this.close(id, binding); throw error; }
    entry.socket.pause();
    if (entry.capture) entry.socket.off('data', entry.capture);
    const initialData = entry.output; entry.output = Buffer.alloc(0);
    return { socket: entry.socket, initialData, touch: () => { entry.touched = Date.now(); },
      close: (cause?: StreamCloseCause) => this.close(id, binding, cause) };
  }
  async close(id: string, binding: string, cause: TunnelCloseCause = 'requested') {
    const closing = this.closing.get(id);
    if (closing) { if (closing.binding === binding) await closing.pending; return; }
    const entry = this.entries.get(id);
    if (!entry || entry.binding !== binding) return;
    this.entries.delete(id);
    // Warn level: Staging and Production logs keep warnings only, and this line is the
    // source's only record of why a follower's mount dropped.
    if (entry.project) console.warn('[SshTunnel] closing project stream', { tunnelId: id, projectId: entry.project.groupId,
      cause, claimed: Boolean(entry.claimed), pid: process.pid, idleSeconds: Math.round((Date.now() - entry.touched) / 1000) });
    const pending = (async () => {
      clearInterval(entry.timer); entry.closeOffer?.(); entry.projectPort?.close(); entry.socket?.destroy(); entry.pendingSshd?.peer.destroy();
      await Promise.all([stopSshProcess(entry.child), entry.project?.close()]);
      if (entry.directory) await fs.rm(entry.directory, { recursive: true, force: true, maxRetries: windows ? 3 : 0 });
      console.info('[SshTunnel] closed', id);
    })().finally(() => { this.closing.delete(id); });
    this.closing.set(id, { binding, pending });
    await pending;
  }
  /** Await every revoked principal's socket/process teardown before acknowledging. */
  async closeRevokedSessions(activeBindings: ReadonlySet<string>) {
    await Promise.all([...this.entries.values()]
      .filter(entry => !activeBindings.has(entry.binding))
      .map(entry => this.close(entry.id, entry.binding, 'revoked')));
    await Promise.all([...this.closing.values()]
      .filter(entry => !activeBindings.has(entry.binding)).map(entry => entry.pending));
  }
  async closeProjects() {
    await Promise.all([...this.entries.values()].filter(entry => entry.project)
      .map(entry => this.close(entry.id, entry.binding, 'requested')));
  }
  async closeAll() { await Promise.all([
    ...[...this.entries.values()].map(entry => this.close(entry.id, entry.binding, 'app-stop')),
    ...[...this.closing.values()].map(value => value.pending),
  ]); }
}
