import type { ProjectShareSession } from '../devices/project-smb-session';
import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

export const SSH_CHUNK_BYTES = 16384;
const MAX_BUFFER_BYTES = 256 * 1024;
const IDLE_MS = 30_000;
const MAX_SESSIONS = 4;
const quote = (value: string) => '"' + value.replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
export const sshHostingSupported = () => process.platform === 'darwin' && process.getuid?.() !== 0;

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
  await fs.mkdir(directory, { mode: 0o700, recursive: true });
  const stat = await fs.lstat(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink() || stat.uid !== process.getuid?.() || (stat.mode & 0o077))
    throw Error('Private SSH directory required');
  return directory;
}
export async function createSshKey(directory: string, name: string) {
  const key = path.join(directory, name);
  execFileSync('/usr/bin/ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', key], { timeout: 10000, stdio: 'ignore' });
  return key;
}
export async function readSshPublicKey(key: string) {
  const content = (await fs.readFile(key + '.pub', 'utf8')).trim().split(/\s+/).slice(0, 2).join(' ');
  if (!/^ssh-ed25519 [A-Za-z0-9+/]{68}$/.test(content)) throw Error('Ed25519 SSH key required');
  return content;
}

type Entry = {
  project?: ProjectShareSession;
  pendingSshd?: { peer: net.Socket; config: string };
  id: string; binding: string; directory?: string; socket: net.Socket; child?: ChildProcess;
  closed: boolean; output: Buffer; touched: number;
  assertCurrent(): Promise<void>; checking: boolean; timer: NodeJS.Timeout;
  claimed?: boolean; capture?: (bytes: Buffer) => void;
};

/** Each authenticated viewer session prepares one
 * native sshd over a local TCP socket (macOS auditing requires a socket, not pipes).
 * The listener exists only during the local handoff and never binds a LAN address.
 */
export class SshTunnelStreams {
  private readonly entries = new Map<string, Entry>();
  private opening = 0;
  private readonly closing = new Map<string, { binding: string; pending: Promise<void> }>();
  constructor(private readonly profile: string) {}

  async open(binding: string, publicKey: string, assertCurrent: () => Promise<void>, purpose?: 'smb3', openProject?: () => Promise<ProjectShareSession>) {
    if (purpose !== undefined && purpose !== 'smb3') throw Error('Invalid private SSH purpose');
    if (!sshHostingSupported()) {
      throw Error(process.platform === 'win32'
        ? 'Aglit SSH hosting requires macOS. For this Windows employee, use an authorized private employee request instead.'
        : 'Aglit SSH hosting requires a non-root macOS process.');
    }
    if (this.entries.size + this.opening >= MAX_SESSIONS) throw Error('SSH tunnel capacity reached');
    if (!/^ssh-ed25519 [A-Za-z0-9+/]{68}$/.test(publicKey)) throw Error('Invalid SSH public key');
    this.opening++;
    let openedId: string | undefined;
    let project: ProjectShareSession | undefined;
    let directory: string | undefined, server: net.Server | undefined, socket: net.Socket | undefined, peerSocket: net.Socket | undefined;
    try {
      await assertCurrent();
      const root = await privateSshDirectory(this.profile);
      directory = await fs.mkdtemp(path.join(root, 'session-')); await fs.chmod(directory, 0o700);
      const key = await createSshKey(directory, 'host');
      const username = os.userInfo().username;
      if (!/^[A-Za-z0-9._-]{1,64}$/.test(username)) throw Error('Unsupported local SSH account');
      const authorized = path.join(directory, 'authorized_keys'), config = path.join(directory, 'sshd_config');
      const smb = purpose === 'smb3';
      // A file-sharing session can open the loopback SMB server only.
      // MaxSessions=0 also denies shell, command, and subsystem sessions.
      project = await openProject?.();
      const smbTarget = '127.0.0.1:' + (project?.port ?? 445);
      const keyOptions = smb ? `restrict,port-forwarding,permitopen="${smbTarget}"` : 'restrict,pty';
      await fs.writeFile(authorized, keyOptions + ' ' + publicKey + '\n', { mode: 0o600 });
      await fs.writeFile(config, [
        'HostKey ' + quote(key), 'AuthorizedKeysFile ' + quote(authorized), 'AllowUsers ' + username,
        'AuthenticationMethods publickey', 'PubkeyAuthentication yes', 'PasswordAuthentication no',
        'KbdInteractiveAuthentication no', 'HostbasedAuthentication no', 'GSSAPIAuthentication no',
        'UsePAM no', 'PermitRootLogin no', 'StrictModes yes',
        ...(smb
          ? ['AllowTcpForwarding local', 'PermitOpen ' + smbTarget, 'PermitListen none', 'MaxSessions 0']
          : ['DisableForwarding yes', 'MaxSessions 4', 'Subsystem sftp internal-sftp']),
        'PermitUserRC no', 'PermitUserEnvironment no', 'LoginGraceTime 20', 'MaxAuthTries 2',
        'LogLevel ERROR',
      ].join('\n') + '\n', { mode: 0o600 });
      execFileSync('/usr/sbin/sshd', ['-t', '-f', config], { timeout: 5000, stdio: 'ignore' });
      await assertCurrent();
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
      const id = randomUUID();
      const entry: Entry = { id, binding, directory, socket, pendingSshd: { peer: peerSocket!, config },
        project, closed: false, output: Buffer.alloc(0), touched: Date.now(),
        assertCurrent: async () => { await assertCurrent(); await project?.assertCurrent(); }, checking: false, timer: undefined! };
      this.observe(entry);
      this.entries.set(id, entry); openedId = id;
      void project?.closed.finally(() => this.close(id, binding)).catch(() => undefined);
      console.info('[SshTunnel] opened', id);
      await assertCurrent();
      return { tunnel_id: id, username, host_key: await readSshPublicKey(key),
        ...(project ? { project: { port: project.port, groupId: project.groupId, user: project.user, password: project.password } } : {}) };
    } catch (error) {
      if (openedId) await this.close(openedId, binding);
      else await project?.close();
      server?.close(); socket?.destroy(); peerSocket?.destroy();
      if (directory) await fs.rm(directory, { recursive: true, force: true });
      throw error;
    } finally { this.opening--; }
  }

  private observe(entry: Entry) {
    const {id, binding} = entry;
    entry.capture = bytes => {
      entry.output = Buffer.concat([entry.output, bytes]);
      if (entry.output.length >= SSH_CHUNK_BYTES) entry.socket.pause();
      if (entry.output.length > MAX_BUFFER_BYTES) void this.close(id, binding);
    };
    entry.socket.on('data', entry.capture);
    entry.socket.on('error', () => { entry.closed = true; }); entry.socket.on('close', () => { entry.closed = true; });
    entry.timer = setInterval(() => {
      if (Date.now() - entry.touched > IDLE_MS) { void this.close(id, binding); return; }
      if (!entry.checking) { entry.checking = true; void entry.assertCurrent().catch(() => this.close(id, binding)).finally(() => { entry.checking = false; }); }
    }, 1000); entry.timer.unref();
  }

  // The caller can select only an admitted registered project. The host
  // allocates both the share and its loopback port inside the owner session.
  async openSmb(binding: string, assertCurrent: () => Promise<void>, acquire: () => Promise<ProjectShareSession>) {
    if (this.entries.size + this.opening >= MAX_SESSIONS) throw Error('Project share capacity reached');
    this.opening++;
    let project: ProjectShareSession | undefined;
    let socket: net.Socket | undefined;
    const id = randomUUID();
    try {
      await assertCurrent();
      project = await acquire();
      socket = net.createConnection({ host: '127.0.0.1', port: project.port });
      await new Promise<void>((resolve,reject) => { socket!.once('connect',resolve); socket!.once('error',reject); });
      const share = project;
      const entry: Entry = { id, binding, socket, project, closed:false, output:Buffer.alloc(0),
        touched:Date.now(), checking:false, timer:undefined!,
        assertCurrent:async () => { await assertCurrent(); await share.assertCurrent(); } };
      this.observe(entry);
      this.entries.set(id, entry);
      void share.closed.finally(() => this.close(id,binding)).catch(() => undefined);
      await entry.assertCurrent();
      return { tunnel_id:id, project:{ groupId:share.groupId, user:share.user, password:share.password } };
    } catch (error) {
      if (this.entries.has(id)) await this.close(id,binding);
      else { socket?.destroy(); await project?.close(); }
      throw error;
    } finally { this.opening--; }
  }

  /** One authenticated WebSocket consumes the prepared OpenSSH socket. No new
   * network listener or destination is selected by the caller. */
  async claim(binding: string, id: string) {
    const entry = this.entries.get(id);
    if (!entry || entry.binding !== binding || entry.claimed || entry.closed) throw Error('SSH stream unavailable');
    entry.claimed = true;
    try {
      await entry.assertCurrent();
      if (this.entries.get(id) !== entry || entry.closed) throw Error('SSH stream unavailable');
      if (entry.pendingSshd) {
        // Start OpenSSH's login clock once the authorized viewer has a transport.
        const { peer, config } = entry.pendingSshd;
        entry.child = spawn('/usr/sbin/sshd', ['-i', '-e', '-f', config], { stdio: [peer, peer, 'ignore'] });
        entry.child.on('error', () => entry.socket.destroy());
        peer.destroy();
        entry.pendingSshd = undefined;
      }
    }
    catch (error) { await this.close(id, binding); throw error; }
    entry.socket.pause();
    if (entry.capture) entry.socket.off('data', entry.capture);
    const initialData = entry.output; entry.output = Buffer.alloc(0);
    return { socket: entry.socket, initialData, touch: () => { entry.touched = Date.now(); }, close: () => this.close(id, binding) };
  }
  async close(id: string, binding: string) {
    const closing = this.closing.get(id);
    if (closing) { if (closing.binding === binding) await closing.pending; return; }
    const entry = this.entries.get(id);
    if (!entry || entry.binding !== binding) return;
    this.entries.delete(id);
    const pending = (async () => {
      clearInterval(entry.timer); entry.socket.destroy(); entry.pendingSshd?.peer.destroy();
      await Promise.all([stopSshProcess(entry.child), entry.project?.close()]);
      if (entry.directory) await fs.rm(entry.directory, { recursive: true, force: true });
      console.info('[SshTunnel] closed', id);
    })().finally(() => { this.closing.delete(id); });
    this.closing.set(id, { binding, pending });
    await pending;
  }
  /** Await every revoked principal's socket/process teardown before acknowledging. */
  async closeRevokedSessions(activeBindings: ReadonlySet<string>) {
    await Promise.all([...this.entries.values()]
      .filter(entry => !activeBindings.has(entry.binding))
      .map(entry => this.close(entry.id, entry.binding)));
    await Promise.all([...this.closing.values()]
      .filter(entry => !activeBindings.has(entry.binding)).map(entry => entry.pending));
  }
  async closeAll() { await Promise.all([
    ...[...this.entries.values()].map(entry => this.close(entry.id, entry.binding)),
    ...[...this.closing.values()].map(value => value.pending),
  ]); }
}
