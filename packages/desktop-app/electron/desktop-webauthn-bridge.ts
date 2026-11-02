import * as crypto from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { inspect as inspectCombinedExtension } from '../../chrome-extension/browser-host.cjs';

const DEVELOPMENT_EXTENSION_ID = 'iofbnhmcehcinljmjnjgmneadmpjchag';
const LEASE_MS = 12_000;
const MAX_BYTES = 262_144;
const MAX_PENDING = 8;
const MAX_CANCELLED = 32;
type RecordValue = Record<string, unknown>;
type Request = { requestId: number; type: 'create' | 'get'; requestDetailsJson: string };
export type DesktopWebAuthnCommand = {
  action: 'attach' | 'poll' | 'complete' | 'detach';
  leaseId: string;
  isUvpaa?: boolean;
  requestId?: number;
  responseJson?: string;
  error?: { name: string; message: string };
};
type Command = DesktopWebAuthnCommand;
export type DesktopWebAuthnResult = { success: boolean; error?: string; requests?: Request[]; cancelledRequestIds?: number[] };
export type ManagedExtensionLiveObservation = {
  checkedAt: number; socketId: string; nonce: string; extensionId: string;
  extensionVersion: string; fileAccess: boolean; userScriptsAvailable: boolean;
};
type Result = DesktopWebAuthnResult;
const record = (value: unknown): value is RecordValue =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const keys = (value: RecordValue, allowed: string[]): boolean =>
  Object.keys(value).every(key => allowed.includes(key));
const requestId = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 0;
const boundedString = (value: unknown, max: number): value is string =>
  typeof value === 'string' && Buffer.byteLength(value, 'utf8') <= max;
const errorDetails = (value: unknown): value is NonNullable<Command['error']> =>
  record(value) && keys(value, ['name', 'message']) &&
  typeof value.name === 'string' && /^[A-Za-z]{1,64}Error$/.test(value.name) &&
  boundedString(value.message, 2048);

export const parseDesktopWebAuthnCommand = (value: unknown): Command | null => {
  if (!record(value) || typeof value.leaseId !== 'string' ||
      !/^[A-Za-z0-9_-]{16,128}$/.test(value.leaseId)) return null;
  if (value.action === 'attach') {
    return keys(value, ['action', 'leaseId', 'isUvpaa']) && typeof value.isUvpaa === 'boolean'
      ? value as Command : null;
  }
  if (value.action === 'poll' || value.action === 'detach') {
    return keys(value, ['action', 'leaseId']) ? value as Command : null;
  }
  if (value.action !== 'complete' ||
      !keys(value, ['action', 'leaseId', 'requestId', 'responseJson', 'error']) ||
      !requestId(value.requestId)) return null;
  if (Object.hasOwn(value, 'responseJson') === Object.hasOwn(value, 'error')) return null;
  if (Object.hasOwn(value, 'error')) return errorDetails(value.error) ? value as Command : null;
  if (!boundedString(value.responseJson, MAX_BYTES / 2) || !value.responseJson.length) return null;
  try {
    const response: unknown = JSON.parse(value.responseJson);
    if (!record(response) || response.type !== 'public-key' ||
        typeof response.id !== 'string' || typeof response.rawId !== 'string' ||
        !record(response.response)) return null;
  } catch { return null; }
  return value as Command;
};

/** Local-only Chrome proxy transport. The caller must authenticate and scope its renderer IPC. */
export class DesktopWebAuthnBridge {
  private server: net.Server | null = null;
  private socket: net.Socket | null = null;
  private sockets = new Set<net.Socket>();
  private init: Promise<void> | null = null;
  private closing: Promise<void> | null = null;
  private cleaning: Promise<void> | null = null;
  private operations: Promise<unknown> = Promise.resolve();
  private queuedOperations = 0;
  private disposed = false;
  private readonly secret = crypto.randomBytes(32).toString('hex');
  private readonly configPath: string;
  private extensionId = DEVELOPMENT_EXTENSION_ID;
  private expectedVersion = '';
  private socketId: string | null = null;
  private socketObservations = false;
  private socketFocus = false;
  private observing = false;
  private observation: { nonce: string; resolve: (value: ManagedExtensionLiveObservation) => void;
    reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> } | null = null;
  private socketDirectory: string | null = null;
  private lease: { id: string; expiresAt: number; isUvpaa: boolean } | null = null;
  private watchdog: ReturnType<typeof setInterval> | null = null;
  private requests = new Map<number, Request>();
  private queued: Request[] = [];
  private cancelled: number[] = [];
  private commands = new Map<string, {
    resolve: (value: RecordValue) => void;
    reject: (error: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  }>();

  constructor(private readonly userDataPath: string) {
    this.configPath = path.join(userDataPath, 'ipc', 'desktop-webauthn.json');
  }

  /** Native main-process metadata observation; this grants no FIDO lease. */
  async observeManagedExtension(): Promise<ManagedExtensionLiveObservation> {
    if (this.disposed || this.observing) throw new Error('Managed extension observation unavailable.');
    this.observing = true;
    try {
      if (this.closing) await this.closing;
      if (!this.init) this.init = this.start().catch(async error => {
        this.server?.close(); this.server = null; await this.cleanup(); this.init = null; throw error;
      });
      await this.init;
      const deadline = Date.now() + 5000;
      while (!this.socket && Date.now() < deadline && !this.disposed) await new Promise(resolve => setTimeout(resolve, 100));
      if (!this.socket || !this.socketId || !this.socketObservations || this.disposed) throw new Error('Managed extension observation protocol is unavailable.');
      const nonce = crypto.randomUUID();
      return await new Promise<ManagedExtensionLiveObservation>((resolve, reject) => {
        const timer = setTimeout(() => {
          this.observation = null;
          reject(new Error('Managed extension observation timed out.'));
        }, 2500);
        timer.unref();
        this.observation = { nonce, resolve, reject, timer };
        try { this.write({ type: 'observe', nonce }); }
        catch (error) { clearTimeout(timer); this.observation = null; reject(error); }
      });
    } finally { this.observing = false; }
  }

  /** Separate native capability: never enables a passkey lease or site scripting. */
  async focusTab(tabId:number):Promise<{success:boolean;error?:string}> {
    if(!Number.isSafeInteger(tabId)||tabId<=0||this.disposed||this.queuedOperations>=8)return{success:false,error:'Native tab focus unavailable.'};
    this.queuedOperations++;
    try{
      if(this.closing)await this.closing;
      if(!this.init)this.init=this.start().catch(async error=>{this.server?.close();this.server=null;await this.cleanup();this.init=null;throw error;});
      await this.init;
      const deadline=Date.now()+5000;
      while(!this.socket&&Date.now()<deadline&&!this.disposed)await new Promise(resolve=>setTimeout(resolve,100));
      if(!this.socket||!this.socketFocus||this.sockets.size!==1||this.disposed)throw Error('One verified Chrome focus connection required.');
      const original=this.socket;
      await this.sendCommand({type:'focus-tab',tabId});
      if(this.socket!==original||this.disposed)throw Error('Original Chrome focus connection changed.');
      return{success:true};
    }catch{return{success:false,error:'Exact native Chrome tab focus could not be verified.'};}
    finally{this.queuedOperations--;}
  }

  private rejectObservation(): void {
    if (!this.observation) return;
    clearTimeout(this.observation.timer);
    this.observation.reject(new Error('Managed extension connection changed.'));
    this.observation = null;
  }

  handle(input: unknown): Promise<Result> {
    const command = parseDesktopWebAuthnCommand(input);
    if (!command) return Promise.resolve({ success: false, error: 'Invalid FIDO2 bridge command.' });
    if (this.queuedOperations >= 32) return Promise.resolve({ success: false, error: 'FIDO2 bridge is busy.' });
    this.queuedOperations += 1;
    const next = this.operations.then(async (): Promise<Result> => {
      try {
        if (this.closing) await this.closing;
        if (this.disposed) return { success: false, error: 'FIDO2 bridge is closed.' };
        return await this.run(command);
      }
      catch (error) {
        return { success: false, error: error instanceof Error ? error.message : 'FIDO2 bridge failed.' };
      }
    });
    this.operations = next.finally(() => { this.queuedOperations -= 1; });
    return next;
  }

  private async run(command: Command): Promise<Result> {
    this.expireLease();
    if (command.action === 'attach') {
      if (this.lease && this.lease.id !== command.leaseId) {
        throw new Error('FIDO2 is already enabled for another desktop viewer.');
      }
      if (this.lease) {
        if (this.lease.isUvpaa !== command.isUvpaa) throw new Error('FIDO2 viewer capabilities changed. Reconnect the session.');
        this.heartbeat();
        return { success: true };
      }
      if (!this.init) this.init = this.start().catch(async error => {
        this.server?.close();
        this.server = null;
        await this.cleanup();
        this.init = null;
        throw error;
      });
      await this.init;
      // Native messaging retries its private socket when the desktop starts lazily.
      const deadline = Date.now() + 3500;
      while (!this.socket && Date.now() < deadline && !this.disposed) {
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      if (!this.socket || this.disposed) {
        throw new Error('Chrome FIDO2 proxy is not connected. Open its extension popup and choose Connect, then retry.');
      }
      this.lease = { id: command.leaseId, expiresAt: Date.now() + LEASE_MS, isUvpaa: command.isUvpaa! };
      try {
        await this.sendCommand({ type: 'attach', leaseId: command.leaseId, expiresInMs: LEASE_MS, isUvpaa: command.isUvpaa });
      } catch (error) {
        this.releaseLease();
        throw error;
      }
      return { success: true };
    }
    if (command.action === 'detach' && !this.lease) return { success: true };
    if (!this.lease || this.lease.id !== command.leaseId || !this.socket) {
      throw new Error('This desktop viewer does not own an active FIDO2 session.');
    }
    if (command.action === 'detach') {
      this.releaseLease();
      return { success: true };
    }
    this.heartbeat();
    if (command.action === 'poll') {
      return { success: true, requests: this.queued.splice(0), cancelledRequestIds: this.cancelled.splice(0) };
    }
    if (!this.requests.has(command.requestId!)) {
      throw new Error('The FIDO2 request is no longer pending.');
    }
    await this.sendCommand({
      type: 'complete', leaseId: command.leaseId, requestId: command.requestId,
      ...(command.error ? { error: command.error } : { responseJson: command.responseJson }),
    });
    this.requests.delete(command.requestId!);
    this.queued = this.queued.filter(item => item.requestId !== command.requestId);
    return { success: true };
  }

  private matchesExtensionIdentity(id: unknown, version: unknown): boolean {
    if (id === this.extensionId && version === this.expectedVersion) return true;
    try {
      const installed = inspectCombinedExtension(this.userDataPath);
      return installed.installed && installed.enabled && installed.id === id && installed.version === version;
    } catch { return false; }
  }

  private async start(): Promise<void> {
    // An idle bridge can reopen after an update. Derive identity afresh rather
    // than retaining managed metadata that may have been removed or replaced.
    this.extensionId = DEVELOPMENT_EXTENSION_ID;
    this.expectedVersion = '';
    const root = path.join(this.userDataPath, 'deploy', 'chrome-extension-managed');
    const metadataPath = path.join(root, 'metadata.json');
    let metadataExists = true;
    try { await fs.access(metadataPath); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') metadataExists = false; else throw error; }
    if (metadataExists) {
      const stat = await fs.lstat(metadataPath);
      const keyPath = path.join(root, 'managed-extension.pem');
      const keyStat = await fs.lstat(keyPath);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 4096 ||
          !keyStat.isFile() || keyStat.isSymbolicLink() || keyStat.size > 16384) throw new Error('Managed extension identity needs recovery.');
      const metadata: unknown = JSON.parse(await fs.readFile(metadataPath, 'utf8'));
      const der = crypto.createPublicKey(crypto.createPrivateKey(await fs.readFile(keyPath))).export({ type: 'spki', format: 'der' });
      const id = [...crypto.createHash('sha256').update(der).digest().subarray(0, 16)]
        .map(byte => String.fromCharCode(97 + (byte >> 4), 97 + (byte & 15))).join('');
      if (!record(metadata) || metadata.extensionId !== id || typeof metadata.version !== 'string' ||
          !/^\d+(\.\d+){2,3}$/.test(metadata.version)) throw new Error('Managed extension identity does not match its original key.');
      this.extensionId = id;
      this.expectedVersion = metadata.version;
    } else {
      const prepared = inspectCombinedExtension(this.userDataPath);
      this.extensionId = prepared.id;
      this.expectedVersion = prepared.version;
    }
    await fs.mkdir(path.dirname(this.configPath), { recursive: true, mode: 0o700 });
    // Serialize generation startup. A live predecessor retains its descriptor and socket.
    // A crash during this brief critical section leaves a lock for explicit recovery.
    const lockPath = `${this.configPath}.lock`;
    try { await fs.mkdir(lockPath, { mode: 0o700 }); }
    catch { throw new Error('Another desktop runtime is initializing FIDO2, or a previous initialization lock needs recovery.'); }
    try {
      await this.rejectLiveRuntime();
      await this.startServer();
    } finally { await fs.rmdir(lockPath).catch(() => undefined); }
  }

  private async rejectLiveRuntime(): Promise<void> {
    let stat;
    try { stat = await fs.lstat(this.configPath); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw new Error('The FIDO2 runtime descriptor could not be read.');
    }
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 4096) {
      throw new Error('The existing FIDO2 runtime descriptor needs recovery.');
    }
    let prior: unknown;
    try { prior = JSON.parse(await fs.readFile(this.configPath, 'utf8')); }
    catch { throw new Error('The existing FIDO2 runtime descriptor needs recovery.'); }
    if (!record(prior) || !Number.isSafeInteger(prior.pid) || Number(prior.pid) <= 0 ||
        prior.version !== 1 || typeof prior.secret !== 'string' || !/^[0-9a-f]{64}$/.test(prior.secret)) {
      throw new Error('The existing FIDO2 runtime descriptor needs recovery.');
    }
    try { process.kill(Number(prior.pid), 0); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ESRCH') {
        await fs.rm(this.configPath);
        return;
      }
    }
    throw new Error('Another live desktop runtime owns the FIDO2 bridge. Stop that runtime before changing runtime generations.');
  }

  private async startServer(): Promise<void> {
    let address: string;
    if (process.platform === 'win32') {
      address = `\\\\.\\pipe\\aglit-fido-${crypto.randomUUID()}`;
    } else {
      this.socketDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'af-'));
      await fs.chmod(this.socketDirectory, 0o700);
      address = path.join(this.socketDirectory, 's');
      if (Buffer.byteLength(address) > 100) throw new Error('Temporary path is too long for the FIDO2 socket.');
    }
    if (this.disposed) throw new Error('FIDO2 bridge is closed.');
    const server = net.createServer(socket => this.accept(socket));
    this.server = server;
    await new Promise<void>((resolve, reject) => {
      const failed = () => reject(new Error('Could not start the private FIDO2 bridge.'));
      server.once('error', failed);
      server.listen(address, () => { server.off('error', failed); resolve(); });
    });
    server.on('error', () => this.releaseLease());
    server.unref();
    if (process.platform !== 'win32') await fs.chmod(address, 0o600);
    await fs.writeFile(this.configPath,
      JSON.stringify({ version: 1, pid: process.pid, address, secret: this.secret }), { mode: 0o600, flag: 'wx' });
    if (this.disposed) { await this.cleanup(); throw new Error('FIDO2 bridge is closed.'); }
    this.watchdog = setInterval(() => {
      this.expireLease();
      // Retained chat runtimes must not pin the global browser transport after
      // the viewer disables authentication. Never interrupt a lease or command.
      if (!this.lease && !this.observing && this.queuedOperations === 0 && this.commands.size === 0 && !this.closing) {
        this.closing = this.closeIdleTransport().catch(() => undefined)
          .finally(() => { this.closing = null; });
      }
    }, 1000);
    this.watchdog.unref();
  }

  private accept(socket: net.Socket): void {
    if (this.disposed || this.sockets.size >= 4) { socket.destroy(); return; }
    this.sockets.add(socket);
    socket.unref();
    let authenticated = false;
    let pending = Buffer.alloc(0);
    const timer = setTimeout(() => { if (!authenticated) socket.destroy(); }, 3000);
    timer.unref();
    socket.on('data', chunk => {
      const bytes = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk;
      if (pending.length + bytes.length > MAX_BYTES) { socket.destroy(); return; }
      pending = Buffer.concat([pending, bytes]);
      let newline: number;
      while ((newline = pending.indexOf(10)) >= 0) {
        const frame = pending.subarray(0, newline);
        pending = pending.subarray(newline + 1);
        let message: unknown;
        try { message = JSON.parse(frame.toString('utf8')); }
        catch { socket.destroy(); return; }
        if (!authenticated) {
          if (!record(message) || !keys(message, ['type', 'version', 'extensionId', 'extensionVersion', 'secret', 'supported', 'observationProtocol', 'focusProtocol']) ||
              message.type !== 'hello' || message.version !== 1 || message.supported !== true ||
              !this.matchesExtensionIdentity(message.extensionId, message.extensionVersion) || typeof message.extensionVersion !== 'string' ||
              !/^\d+(\.\d+){2,3}$/.test(message.extensionVersion) || typeof message.secret !== 'string' ||
              !/^[0-9a-f]{64}$/.test(message.secret) ||
              !crypto.timingSafeEqual(Buffer.from(message.secret), Buffer.from(this.secret)) || this.socket ||
              (message.observationProtocol !== undefined && message.observationProtocol !== 1) ||
              (message.focusProtocol !== undefined && message.focusProtocol !== 1)) {
            socket.destroy(); return;
          }
          authenticated = true;
          this.extensionId = message.extensionId as string;
          this.expectedVersion = message.extensionVersion as string;
          clearTimeout(timer);
          this.socket = socket;
          this.socketId = crypto.randomUUID();
          this.socketObservations = message.observationProtocol === 1;
          this.socketFocus = message.focusProtocol === 1;
          this.write({ type: 'ready', expectedVersion: this.expectedVersion });
        } else if (!this.receive(message)) { socket.destroy(); return; }
      }
    });
    socket.on('error', () => socket.destroy());
    socket.on('close', () => {
      clearTimeout(timer);
      this.sockets.delete(socket);
      if (this.socket !== socket) return;
      this.socket = null;
      this.socketId = null;
      this.socketObservations = false;
      this.socketFocus = false;
      this.rejectObservation();
      this.releaseLease();
      for (const command of this.commands.values()) {
        clearTimeout(command.timer);
        command.reject(new Error('Chrome FIDO2 proxy disconnected.'));
      }
      this.commands.clear();
    });
  }

  private receive(message: unknown): boolean {
    if (!record(message)) return false;
    if (message.type === 'observation') {
      if (Object.keys(message).length !== 6 || !keys(message, ['type', 'nonce', 'extensionId', 'extensionVersion', 'fileAccess', 'userScriptsAvailable']) ||
          typeof message.nonce !== 'string' || !/^[0-9a-f-]{36}$/.test(message.nonce) ||
          message.extensionId !== this.extensionId || typeof message.extensionVersion !== 'string' ||
          !/^\d+(\.\d+){2,3}$/.test(message.extensionVersion) || typeof message.fileAccess !== 'boolean' ||
          typeof message.userScriptsAvailable !== 'boolean') return false;
      const pending = this.observation;
      if (!pending || pending.nonce !== message.nonce || !this.socketId) return true;
      clearTimeout(pending.timer); this.observation = null;
      pending.resolve({ checkedAt: Date.now(), socketId: this.socketId, nonce: pending.nonce,
        extensionId: message.extensionId as string, extensionVersion: message.extensionVersion,
        fileAccess: message.fileAccess, userScriptsAvailable: message.userScriptsAvailable });
      return true;
    }
    if (message.type === 'ack') {
      if (!keys(message, ['type', 'commandId', 'success', 'error']) ||
          typeof message.commandId !== 'string' || typeof message.success !== 'boolean' ||
          (message.error !== undefined && !boundedString(message.error, 256))) return false;
      const command = this.commands.get(message.commandId);
      if (!command) return true;
      clearTimeout(command.timer);
      this.commands.delete(message.commandId);
      if (message.success) command.resolve(message);
      else command.reject(new Error(typeof message.error === 'string' ? message.error : 'Chrome rejected the FIDO2 request.'));
      return true;
    }
    if (message.type === 'detached') {
      if (!keys(message, ['type', 'leaseId']) || typeof message.leaseId !== 'string') return false;
      if (this.lease?.id === message.leaseId) this.releaseLease();
      return true;
    }
    if (!this.lease || message.leaseId !== this.lease.id) return false;
    if (message.type === 'cancelled') {
      if (!keys(message, ['type', 'leaseId', 'requestId']) || !requestId(message.requestId)) return false;
      this.requests.delete(message.requestId);
      this.queued = this.queued.filter(item => item.requestId !== message.requestId);
      if (this.cancelled.length >= MAX_CANCELLED) { this.releaseLease(); return true; }
      this.cancelled.push(message.requestId);
      return true;
    }
    if (message.type !== 'request' || !keys(message, ['type', 'leaseId', 'request']) ||
        !record(message.request)) return false;
    const request = message.request;
    if (!keys(request, ['requestId', 'type', 'requestDetailsJson']) || !requestId(request.requestId) ||
        (request.type !== 'create' && request.type !== 'get') ||
        !boundedString(request.requestDetailsJson, MAX_BYTES / 2)) return false;
    // Chrome supplies these after its own RP/origin validation. Do not synthesize either value.
    try {
      const options: unknown = JSON.parse(request.requestDetailsJson);
      if (!record(options) || !record(options.extensions) ||
          !record(options.extensions.remoteDesktopClientOverride)) return false;
      const override = options.extensions.remoteDesktopClientOverride;
      if (typeof override.origin !== 'string' || typeof override.sameOriginWithAncestors !== 'boolean') return false;
      const origin = new URL(override.origin);
      if (origin.origin !== override.origin || origin.protocol !== 'https:') return false;
    } catch { return false; }
    if (this.requests.size >= MAX_PENDING || this.requests.has(request.requestId)) return false;
    const next = request as Request;
    this.requests.set(next.requestId, next);
    this.queued.push(next);
    return true;
  }

  private write(message: RecordValue): void {
    const socket = this.socket;
    if (!socket || socket.destroyed) throw new Error('Chrome FIDO2 proxy is disconnected.');
    const frame = JSON.stringify(message) + '\n';
    if (Buffer.byteLength(frame) > MAX_BYTES || socket.writableLength > MAX_BYTES * 2) {
      socket.destroy();
      throw new Error('FIDO2 bridge capacity exceeded.');
    }
    socket.write(frame);
  }

  private sendCommand(message: RecordValue): Promise<RecordValue> {
    if (this.commands.size >= MAX_PENDING) return Promise.reject(new Error('FIDO2 bridge is busy.'));
    const commandId = crypto.randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.commands.delete(commandId);
        this.socket?.destroy();
        reject(new Error('Chrome FIDO2 proxy did not respond.'));
      }, 4000);
      timer.unref();
      this.commands.set(commandId, { resolve, reject, timer });
      try { this.write({ ...message, commandId }); }
      catch (error) {
        clearTimeout(timer);
        this.commands.delete(commandId);
        reject(error);
      }
    });
  }

  private heartbeat(): void {
    if (!this.lease) return;
    this.lease.expiresAt = Date.now() + LEASE_MS;
    this.write({ type: 'heartbeat', leaseId: this.lease.id, expiresInMs: LEASE_MS });
  }

  private expireLease(): void {
    if (this.lease && this.lease.expiresAt <= Date.now()) this.releaseLease();
  }

  private releaseLease(): void {
    const id = this.lease?.id;
    this.lease = null;
    this.requests.clear();
    this.queued = [];
    this.cancelled = [];
    if (id && this.socket && !this.socket.destroyed) {
      try { this.write({ type: 'detach', leaseId: id }); } catch { this.socket.destroy(); }
    }
  }

  private async closeIdleTransport(): Promise<void> {
    if (this.watchdog) clearInterval(this.watchdog);
    this.watchdog = null;
    this.init = null;
    this.socket = null;
    this.socketId = null;
    this.socketObservations = false;
    this.socketFocus = false;
    this.rejectObservation();
    for (const socket of this.sockets) socket.destroy();
    this.server?.close();
    this.server = null;
    await this.cleanup();
    this.socketDirectory = null;
  }

  dispose(): void {
    this.disposed = true;
    this.rejectObservation();
    this.releaseLease();
    if (this.watchdog) clearInterval(this.watchdog);
    for (const socket of this.sockets) socket.destroy();
    this.server?.close();
    void this.cleanup();
  }

  private cleanup(): Promise<void> {
    // Startup failure, idle shutdown and app disposal can converge here. One
    // cleanup at a time prevents an old overlapping cleanup from unlinking a
    // descriptor published after the first cleanup released this runtime's file.
    if (!this.cleaning) {
      this.cleaning = this.performCleanup().finally(() => { this.cleaning = null; });
    }
    return this.cleaning;
  }

  private async performCleanup(): Promise<void> {
    try {
      const config = JSON.parse(await fs.readFile(this.configPath, 'utf8'));
      if (config.secret === this.secret) await fs.rm(this.configPath, { force: true });
    } catch { /* A stopped or replaced runtime owns no config. */ }
    if (this.socketDirectory) await fs.rm(this.socketDirectory, { recursive: true, force: true }).catch(() => undefined);
  }
}
