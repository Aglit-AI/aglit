import type { CustomerHostVmCloseIntent } from '../../host-setup-shared/src/contracts/customer-host-vm-lifecycle';
import { ANYWHERE_ACCESS_APPROVAL_HEADER, forwardAnywhereAccessApproval } from '../../host-setup-shared/src/native/anywhere-access-approval';
import { CUSTOMER_HOST_SOURCE_UI_PREFIX } from '../../host-setup-shared/src/contracts/customer-host-console';
import {isNativeCustomerFactoryActivation} from './customer-mac-guest-authority';
import { spawn, spawnSync, type ChildProcess } from 'child_process';
import { randomBytes, timingSafeEqual } from 'crypto';
import * as fs from 'fs';
import * as http from 'http';
import * as net from 'net';
import * as os from 'os';
import * as path from 'path';
import type { CustomerGuestActivation, CustomerGuestAuthority } from './customer-mac-guest-provisioning';
import { customerGuestSshOptions } from './customer-mac-guest-provisioning';
import { customerViewerRequestHeaders, openCustomerViewerAuthorization, closeManagedViewerAuthorization, assertCustomerViewerAuthorizationLive } from './customer-managed-viewer-authorization';
import { isManagedMacGuestActivation } from './customer-managed-mac-adoption';

export type LocalMacGuestStatus = {
  mode: 'local' | 'remote';
  state: 'stopped' | 'starting' | 'ready' | 'recovering' | 'error';
  vmId?: string;
  error?: string;
};

export type LocalMacGuestOptions = {
  vmId: string;
  sshUser: string;
  sshIdentityFile: string;
  sshKnownHostsFile: string;
  guestApiPort?: number;
};

const validName = (value: string): boolean => /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(value);

export const validateLocalMacGuestOptions = (value: unknown): LocalMacGuestOptions => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Guest connection settings are required');
  }
  const input = value as Record<string, unknown>;
  if (
    Object.keys(input).some(
      key =>
        !['vmId', 'sshUser', 'sshIdentityFile', 'sshKnownHostsFile', 'guestApiPort'].includes(key)
    )
  ) {
    throw new Error('Unknown guest connection setting');
  }
  if (
    typeof input.vmId !== 'string' ||
    !validName(input.vmId) ||
    typeof input.sshUser !== 'string' ||
    !validName(input.sshUser)
  ) {
    throw new Error('Invalid VM name or SSH user');
  }
  if (
    typeof input.sshIdentityFile !== 'string' ||
    !path.isAbsolute(input.sshIdentityFile) ||
    typeof input.sshKnownHostsFile !== 'string' ||
    !path.isAbsolute(input.sshKnownHostsFile)
  ) {
    throw new Error('Guest SSH identity and known-hosts paths must be absolute');
  }
  const guestApiPort = input.guestApiPort ?? 49117;
  if (
    !Number.isInteger(guestApiPort) ||
    (guestApiPort as number) < 1 ||
    (guestApiPort as number) > 65535
  ) {
    throw new Error('Invalid guest API port');
  }
  return {
    vmId: input.vmId,
    sshUser: input.sshUser,
    sshIdentityFile: input.sshIdentityFile,
    sshKnownHostsFile: input.sshKnownHostsFile,
    guestApiPort: guestApiPort as number,
  };
};

const runTart = (args: string[], executable: string): string => {
  const result = spawnSync(executable, args, { encoding: 'utf8', timeout: 15000 });
  if (result.error || result.status !== 0) {
    throw new Error(
      `Tart ${args[0]} failed: ${result.error?.message || result.stderr?.trim() || 'unknown error'}`
    );
  }
  return result.stdout.trim();
};

export const isTartVmRunning = (metadata: unknown): boolean => {
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) {
    throw new Error('Invalid Tart VM status');
  }
  const running = (metadata as Record<string, unknown>).Running;
  if (typeof running !== 'boolean') throw new Error('Invalid Tart VM status');
  return running;
};

export const isLocalMacGuestHostRendererUrl = (
  rendererUrl: string,
  apiPort: number,
  devPort?: number
): boolean => {
  try {
    const parsed = new URL(rendererUrl);
    return (
      parsed.protocol === 'http:' &&
      ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname.toLowerCase()) &&
      (Number(parsed.port) === apiPort ||
        (devPort !== undefined && Number(parsed.port) === devPort))
    );
  } catch {
    return false;
  }
};

export const canControlLocalMacGuest = (input: {
  senderIsMainWindow: boolean;
  frameIsMainFrame: boolean;
  frameUrl: string;
  currentUrl: string;
  apiPort: number;
  devPort?: number;
}): boolean =>
  input.senderIsMainWindow &&
  input.frameIsMainFrame &&
  input.frameUrl === input.currentUrl &&
  isLocalMacGuestHostRendererUrl(input.frameUrl, input.apiPort, input.devPort) &&
  isLocalMacGuestHostRendererUrl(input.currentUrl, input.apiPort, input.devPort);

export const GUEST_PUBLISHING_PREFLIGHT_COMMAND =
  'test ! -e "$HOME/Library/Application Support/Aglit AI/app-rsa-key.pem" && printf \'AGLIT_LOCAL_GUEST=%s\\nAGLIT_LOCAL_GUEST_REMOTE_PUBLISHING_ENABLED=%s\\nAGLIT_REMOTE_ACCESS_DEVICE_ID=%s\\nAGLIT_MANAGED_DEVICE_ID=%s\\nAGLIT_MANAGED_DEVICE=%s\\nAGLIT_MANAGED_RUNTIME=%s\\n\' "${AGLIT_LOCAL_GUEST-}" "${AGLIT_LOCAL_GUEST_REMOTE_PUBLISHING_ENABLED-}" "${AGLIT_REMOTE_ACCESS_DEVICE_ID-}" "${AGLIT_MANAGED_DEVICE_ID-}" "${AGLIT_MANAGED_DEVICE-}" "${AGLIT_MANAGED_RUNTIME-}"';

const isDisabledGuestEnv = (value: string | undefined): boolean => {
  const normalized = (value || '').trim().toLowerCase();
  return ['', '0', 'false', 'no', 'off'].includes(normalized);
};

export const parseGuestRuntimeEnv = (stdout: string): Record<string, string> => {
  const env: Record<string, string> = {};
  for (const line of stdout.split(/\r?\n/)) {
    const separator = line.indexOf('=');
    if (separator <= 0) continue;
    env[line.slice(0, separator)] = line.slice(separator + 1);
  }
  return env;
};

export const assertGuestPublishingPreflight = (env: Record<string, string>): void => {
  if (env.AGLIT_LOCAL_GUEST !== '1') {
    throw new Error('Guest is not an isolated, remote-disabled local guest');
  }
  if (!isDisabledGuestEnv(env.AGLIT_LOCAL_GUEST_REMOTE_PUBLISHING_ENABLED)) {
    throw new Error('Guest remote publishing is enabled');
  }
  if (
    (env.AGLIT_REMOTE_ACCESS_DEVICE_ID || '').trim() !== '' ||
    (env.AGLIT_MANAGED_DEVICE_ID || '').trim() !== ''
  ) {
    throw new Error('Guest has a remote access device identity');
  }
  if (
    !isDisabledGuestEnv(env.AGLIT_MANAGED_DEVICE) ||
    !isDisabledGuestEnv(env.AGLIT_MANAGED_RUNTIME)
  ) {
    throw new Error('Guest inherited managed device identity');
  }
};

export class LocalMacGuestController {
  private status: LocalMacGuestStatus = { mode: 'local', state: 'stopped' };
  private tunnel: ChildProcess | null = null;
  private tunnelSettlement: Promise<void> | null = null;
  private guestProcess: ChildProcess | null = null;
  private proxy: http.Server | null = null;
  private readonly connections = new Set<net.Socket>();
  private socketDirectory: string | null = null;
  private token: Buffer | null = null;
  private pending: Promise<{ status: LocalMacGuestStatus; url: string; token: string }> | null =
    null;

  private generation = 0;
  private activation: CustomerGuestActivation | null = null;
  // Retain native custody until close succeeds, including startup-failure cleanup.
  private cleanupActivation: CustomerGuestActivation | null = null;
  private unsubscribe: (() => void) | null = null;
  private authorizationTimer: NodeJS.Timeout | null = null;
  private checkingAuthorization = false;
  private viewerAuthorized = false;
  private cancellation: AbortController | null = null;
  private stopping: Promise<LocalMacGuestStatus> | null = null;
  private tartExecutable = '';

  constructor(
    private readonly onStatus: (status: LocalMacGuestStatus) => void = () => {},
    private readonly authority?: CustomerGuestAuthority,
    private readonly resolveTart?: () => Promise<string>
  ) {}

  private async assertActivation(generation: number): Promise<void> {
    if (generation !== this.generation || !this.activation)
      throw new Error('Customer guest activation revoked');
    await this.activation.assertLive();
    if(this.viewerAuthorized)assertCustomerViewerAuthorizationLive(this.activation);
    if (generation !== this.generation || !this.activation)
      throw new Error('Customer guest activation revoked');
  }

  private revoke(): void {
    if(this.activation)closeManagedViewerAuthorization(this.activation);this.viewerAuthorized=false;
    this.generation += 1;
    this.cancellation?.abort();
    this.token?.fill(0); this.token = null;
    for (const connection of this.connections) connection.destroy();
    this.tunnel?.kill();
    void this.stop().catch(() => undefined);
  }

  private async startAuthorized(options: LocalMacGuestOptions, generation: number) {
    if (!this.authority) throw new Error(
      'Local guest activation is unavailable until preboot provisioning, live publisher attestation, and host enrollment are verified'
    );
    const activation = await this.authority.resolve(Object.freeze({ ...options }));
    let enrolled: LocalMacGuestOptions;
    try {
      if (generation !== this.generation) throw new Error('Customer guest activation revoked');
      if (!isManagedMacGuestActivation(activation) && (
        !isDisabledGuestEnv(process.env.AGLIT_MANAGED_DEVICE) ||
        !isDisabledGuestEnv(process.env.AGLIT_MANAGED_RUNTIME) || Boolean(process.env.AGLIT_MANAGED_DEVICE_ID)
      )) throw new Error('Fresh guest control is available only on unmanaged macOS hosts');
      if (!activation.ownedVm) {
        if (!this.resolveTart) throw new Error('Verified native Tart installation required');
        this.tartExecutable = await this.resolveTart();
        if (!path.isAbsolute(this.tartExecutable)) throw new Error('Verified native Tart installation required');
      }
      enrolled = validateLocalMacGuestOptions(activation.options);
      if (Object.keys(options).some(key => options[key as keyof LocalMacGuestOptions] !== enrolled[key as keyof LocalMacGuestOptions]))
        throw new Error('Guest settings do not match authenticated enrollment');
    } catch (error) {
      // Resolve may finish after Stop, or return unusable enrollment. The controller
      // has not adopted this capability yet, so its ordinary stop path cannot close it.
      try { await activation.close(); }
      catch (closeError) {
        this.cleanupActivation = activation;
        throw closeError;
      }
      throw error;
    }
    this.activation = activation;
    const unsubscribe = activation.onRevoked(() => {
      if (generation === this.generation) this.revoke();
    });
    if (generation !== this.generation) {
      unsubscribe();
      throw new Error('Customer guest activation revoked');
    }
    this.unsubscribe = unsubscribe;
    await this.assertActivation(generation);
    return this.startGuest(enrolled, generation);
  }

  getStatus(): LocalMacGuestStatus {
    return { ...this.status };
  }

  private setStatus(status: LocalMacGuestStatus): void {
    this.status = status;
    this.onStatus(this.getStatus());
  }

  async start(
    input: unknown
  ): Promise<{ status: LocalMacGuestStatus; url: string; token: string }> {
    if (
      process.platform !== 'darwin'
    ) {
      throw new Error('Local guest control is available only on unmanaged macOS hosts');
    }
    if (this.pending || this.stopping || this.cleanupActivation || (this.guestProcess && this.status.state === 'error') || !['stopped', 'error', 'recovering'].includes(this.status.state)) {
      throw new Error('Guest is already starting or running');
    }
    const options = validateLocalMacGuestOptions(input);
    if (this.status.state === 'recovering') {
      await this.stop(options.vmId);
      if (this.pending || this.getStatus().state !== 'stopped')
        throw new Error('Guest is already starting or running');
    }
    const generation = ++this.generation;
    this.cancellation = new AbortController();
    this.pending = this.startWithCleanup(options, generation);
    try {
      return await this.pending;
    } finally {
      this.pending = null;
    }
  }

  private async startWithCleanup(options: LocalMacGuestOptions, generation: number) {
    try {
      return await this.startAuthorized(options, generation);
    } catch (error) {
      let cleanupError: unknown;
      try { await this.cleanup(); } catch (error) { cleanupError = error; }
      if (this.guestProcess) {
        try {
          runTart(['stop', options.vmId], this.tartExecutable);
          this.guestProcess = null;
        } catch (error) { cleanupError ??= error; }
      }
      this.setStatus({
        mode: 'local',
        state: 'error',
        vmId: options.vmId,
        error: cleanupError ? 'Guest cleanup failed; native service cleanup is required' : error instanceof Error ? error.message : String(error),
      });
      throw error;
    }
  }

  private async startGuest(
    options: LocalMacGuestOptions,
    generation: number
  ): Promise<{ status: LocalMacGuestStatus; url: string; token: string }> {
    this.setStatus({ mode: 'local', state: 'starting', vmId: options.vmId });
    for (const file of [options.sshIdentityFile, options.sshKnownHostsFile]) {
      const stat = fs.lstatSync(file);
      if (!stat.isFile() || stat.isSymbolicLink() || (stat.mode & 0o077) !== 0 ||
          (process.getuid && stat.uid !== process.getuid()))
        throw new Error('Guest SSH trust files must be private and owned by the host user');
    }
    let guestIp = '';
    if (this.activation!.ownedVm) {
      // Main-only native capability retains the original factory child/private
      // home. Never resolve, run or stop another Tart process by a claimed name.
      guestIp = await this.activation!.ownedVm.privateAddress(this.cancellation!.signal);
      await this.assertActivation(generation);
    } else {
      const metadata = JSON.parse(runTart(['get', options.vmId, '--format', 'json'], this.tartExecutable)) as Record<
        string,
        unknown
      >;
      await this.assertActivation(generation);
      if (!isTartVmRunning(metadata)) {
        // Product display is an independently detachable shared stream. A future
        // VM start must not leave a second native viewer rendering in the host.
        // First-run setup windows remain owned by the separate setup custody.
        this.guestProcess = spawn(this.tartExecutable, ['run', options.vmId, '--no-graphics'], {
          stdio: 'ignore',
        });
        this.guestProcess.on('error', () =>
          this.setStatus({
            mode: 'local',
            state: 'error',
            vmId: options.vmId,
            error: 'Tart guest exited',
          })
        );
        this.guestProcess.once('exit', () => {
          if (generation === this.generation) this.revoke();
        });
      }
      for (let attempt = 0; attempt < 30; attempt += 1) {
        await this.assertActivation(generation);
        try {
          guestIp = runTart(['ip', options.vmId], this.tartExecutable);
          if (net.isIP(guestIp) && (guestIp.startsWith('192.168.') || guestIp.startsWith('10.')))
            break;
        } catch {}
        await new Promise(resolve => setTimeout(resolve, 1000));
      }
    }
    if (net.isIP(guestIp) !== 4 || !(guestIp.startsWith('192.168.') || guestIp.startsWith('10.'))) {
      throw new Error('Tart guest did not obtain a private vmnet address');
    }
    const sshOptions = customerGuestSshOptions(options);
    const managed = isManagedMacGuestActivation(this.activation!);
    const identityCheck = managed ? undefined : spawnSync(
      'ssh',
      [...sshOptions, `${options.sshUser}@${guestIp}`,
        'test ! -e "$HOME/Library/Application Support/Aglit AI/app-rsa-key.pem"'],
      { timeout: 12000, encoding: 'utf8' }
    );
    if (identityCheck && identityCheck.status !== 0) {
      throw new Error(
        'Guest SSH trust failed or guest contains a pre-seeded managed device identity'
      );
    }
    await this.assertActivation(generation);
    await this.activation!.install(customerGuestSshOptions(options, 'bootstrap'), `${options.sshUser}@${guestIp}`, this.cancellation!.signal);
    await this.assertActivation(generation);
    this.socketDirectory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-guest-')));
    fs.chmodSync(this.socketDirectory, 0o700);
    const socketPath = path.join(this.socketDirectory, 'api.sock');
    const sourceUiSocket = this.activation!.sourceDevelopment ? path.join(this.socketDirectory, 'source-ui.sock') : undefined;
    const activation=this.activation!,cancellation=this.cancellation!,directory=this.socketDirectory;
    const directoryIdentity=fs.lstatSync(directory);
    const sockets=new Map<string,string>(),ownedTunnels=new WeakSet<ChildProcess>(),closedTunnels=new WeakSet<ChildProcess>(),tunnelErrors=new WeakMap<ChildProcess,Error>();
    const socketStamp=(info:fs.Stats)=>[info.dev,info.ino,info.uid,info.gid,info.mode,info.nlink,info.mtimeMs,info.ctimeMs].join(':');
    let renewAt=Date.now()+10*60*1000,transportNeeded=false,transportFailures=0,nextTransportAt=0;
    const assertOriginalTransport=async()=>{
      if(this.activation!==activation||this.cancellation!==cancellation||cancellation.signal.aborted)throw Error('Original guest transport revoked');
      await this.assertActivation(generation);
      if(this.activation!==activation||this.cancellation!==cancellation||cancellation.signal.aborted)throw Error('Original guest transport revoked');
    };
    const assertSocketDirectory=()=>{
      const current=fs.lstatSync(directory);
      if(this.socketDirectory!==directory||!current.isDirectory()||current.isSymbolicLink()||current.uid!==process.getuid!()||
          (current.mode&0o777)!==0o700||current.dev!==directoryIdentity.dev||current.ino!==directoryIdentity.ino||fs.realpathSync(directory)!==directory)
        throw Error('Original guest transport directory changed');
    };
    const captureSockets=()=>{
      assertSocketDirectory();
      for(const file of [socketPath,...(sourceUiSocket?[sourceUiSocket]:[])]){
        let info:fs.Stats;try{info=fs.lstatSync(file);}catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')continue;throw error;}
        if(!info.isSocket()||info.isSymbolicLink()||info.uid!==process.getuid!()||info.nlink!==1||sockets.has(file)&&sockets.get(file)!==socketStamp(info))
          throw Error('Original guest transport socket changed');
        sockets.set(file,socketStamp(info));
      }
    };
    const denyViewerConnection=()=>{
      if(generation!==this.generation||this.activation!==activation)return;
      closeManagedViewerAuthorization(activation);this.viewerAuthorized=false;renewAt=Date.now()+30000;
      for(const connection of this.connections)connection.destroy();
      this.setStatus({mode:'local',state:'recovering',vmId:options.vmId,error:'Mini computer authorization is reconnecting'});
    };
    const openOriginalTunnel=async()=>{
      await assertOriginalTransport();
      const previous=this.tunnel,settlement=this.tunnelSettlement;
      if(previous&&!ownedTunnels.has(previous))throw Error('Unknown guest SSH transport preserved');
      const continuing=previous&&previous.exitCode===null&&previous.signalCode===null&&!closedTunnels.has(previous);
      if(previous&&!continuing){
        if(!settlement)throw Error('Original guest SSH closure unavailable');
        await settlement;await assertOriginalTransport();
        if(this.tunnel!==previous)throw Error('Original guest SSH transport changed');
        assertSocketDirectory();
        for(const file of [socketPath,...(sourceUiSocket?[sourceUiSocket]:[])]){
          let info:fs.Stats;try{info=fs.lstatSync(file);}catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT'){sockets.delete(file);continue;}throw error;}
          if(!sockets.has(file)||sockets.get(file)!==socketStamp(info)||!info.isSocket()||info.isSymbolicLink())throw Error('Unknown guest transport socket preserved');
          fs.unlinkSync(file);sockets.delete(file);
        }
        if(activation.ownedVm)guestIp=await activation.ownedVm.privateAddress(cancellation.signal);
        await assertOriginalTransport();
        if(net.isIP(guestIp)!==4||!(guestIp.startsWith('192.168.')||guestIp.startsWith('10.')))throw Error('Original private guest address unavailable');
      }
      let child=previous;
      if(!continuing){
      assertSocketDirectory();
      for(const file of [socketPath,...(sourceUiSocket?[sourceUiSocket]:[])]){
        try{fs.lstatSync(file);throw Error('Unknown guest transport socket preserved');}
        catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
      }
      child = spawn(
      'ssh',
      [
        '-N',
        ...sshOptions,
        '-o',
        'ExitOnForwardFailure=yes',
        '-o', 'ServerAliveInterval=10', '-o', 'ServerAliveCountMax=2',
        '-L',
        `${socketPath}:127.0.0.1:${options.guestApiPort}`,
        ...(sourceUiSocket ? ['-L', sourceUiSocket + ':127.0.0.1:5174'] : []),
        `${options.sshUser}@${guestIp}`,
      ],
      { stdio: 'ignore' }
    );
      const spawned=child;ownedTunnels.add(spawned);this.tunnel=spawned;
      this.tunnelSettlement=new Promise<void>(resolve=>spawned.once('close',()=>{closedTunnels.add(spawned);resolve();}));
      spawned.on('error',error=>{tunnelErrors.set(spawned,error);});
      spawned.on('exit',()=>{
        if(generation!==this.generation||this.activation!==activation||this.tunnel!==spawned)return;
        if(this.status.state==='ready'||this.status.state==='recovering'){
          transportNeeded=true;nextTransportAt=0;denyViewerConnection();
        }
      });
      }
      if(!child)throw Error('Original guest SSH transport unavailable');
    for (let attempt = 0; attempt < 30; attempt += 1) {
      await assertOriginalTransport();
      const tunnelError=tunnelErrors.get(child);if(tunnelError)throw tunnelError;
      if (this.tunnel !== child || child.exitCode !== null || child.signalCode !== null)
        throw new Error('Authenticated guest SSH connection failed');
      captureSockets();
      if (fs.existsSync(socketPath)) {
        try {
          const ready = await new Promise<boolean>((resolve, reject) => {
            const request = http.get({ socketPath, path: '/health', timeout: 2000 }, response => {
              const chunks: Buffer[] = []; let bytes = 0;
              response.on('data', chunk => {
                bytes += chunk.length;
                if (bytes > 65536) { response.destroy(); reject(new Error('Guest health exceeded its bound')); }
                else chunks.push(Buffer.from(chunk));
              });
              response.on('error', reject);
              response.on('end', () => {
                let health: { localGuestSafe?: boolean; status?: string; server?: string; runtimeReady?: boolean } = {};
                try {
                  health = JSON.parse(Buffer.concat(chunks).toString('utf8'));
                } catch {}
                if (response.statusCode === 200 && (managed ? health.status === 'ok' : health.localGuestSafe === true)) resolve(true);
                else if (!managed && [200, 503].includes(response.statusCode ?? 0) &&
                  health.server === 'deploy-supervisor' && health.runtimeReady === false &&
                  (health.status === 'starting' || response.statusCode === 503 && health.status === 'unavailable')) {
                  // A starting supervisor has not established isolation yet. Keep
                  // checking original native custody; do not expose the viewer.
                  resolve(false);
                } else reject(new Error(managed&&response.statusCode===503?'Guest API did not become healthy':'Guest is not an isolated, remote-disabled local guest'));
              });
            });
            request.on('error', reject);
            request.on('timeout', () => request.destroy(new Error('Guest health timed out')));
          });
          if (ready) break;
        } catch (error) {
          if (
            error instanceof Error &&
            error.message === 'Guest is not an isolated, remote-disabled local guest'
          ) {
            throw error;
          }
        }
      }
      if (attempt === 29) throw new Error('Guest API did not become healthy');
      await new Promise(resolve => setTimeout(resolve, 1000));
    }
      await assertOriginalTransport();captureSockets();
      if([socketPath,...(sourceUiSocket?[sourceUiSocket]:[])].some(file=>!sockets.has(file)))throw Error('Original guest transport sockets unavailable');
      if(this.tunnel!==child||child.exitCode!==null||child.signalCode!==null)throw Error('Original guest SSH transport closed');
    };
    await openOriginalTunnel();
    await this.assertActivation(generation);
    if(!managed)await openCustomerViewerAuthorization(this.activation!,sshOptions,`${options.sshUser}@${guestIp}`,this.cancellation!.signal);
    this.viewerAuthorized=true;
    await this.assertActivation(generation);
    this.token = randomBytes(32);
    const token = this.token.toString('hex');
    const authorized = (request: http.IncomingMessage): boolean => {
      const supplied = request.headers['x-aglit-local-guest-token'];
      const candidate =
        typeof supplied === 'string' && /^[0-9a-f]{64}$/.test(supplied)
          ? Buffer.from(supplied, 'hex')
          : Buffer.alloc(32);
      return Boolean(generation === this.generation && this.viewerAuthorized && this.token && timingSafeEqual(candidate, this.token));
    };
    this.proxy = http.createServer(async (request, response) => {
      if(!authorized(request)){response.writeHead(401).end();return;}
      try{await this.assertActivation(generation);}catch{response.writeHead(401).end();denyViewerConnection();return;}
      if (!authorized(request)) {
        response.writeHead(401).end();
        return;
      }
      const sourceUi = Boolean(sourceUiSocket && request.url?.startsWith(CUSTOMER_HOST_SOURCE_UI_PREFIX + '/'));
      if(sourceUi){
        await this.activation!.sourceDevelopment!.assertOriginal();
        if(!['GET','HEAD'].includes(request.method ?? 'GET')){response.writeHead(405).end();return;}
      }
      // Source static files never receive SDK, cookie or caller authorization headers.
      const headers: http.OutgoingHttpHeaders = sourceUi
        ? {accept:request.headers.accept ?? '*/*',host:'127.0.0.1:5174'}
        : customerViewerRequestHeaders(this.activation!, request.method ?? 'GET', request.url ?? '/', request.headers);
      delete headers['x-aglit-local-guest-token'];
      const osApproval = request.headers[ANYWHERE_ACCESS_APPROVAL_HEADER];
      delete headers[ANYWHERE_ACCESS_APPROVAL_HEADER];
      if (osApproval !== undefined) {
        try {
          if (request.method !== 'PUT' || !/^\/(?:api\/)?system\/settings\/anywhere-access$/.test(new URL(request.url!, 'http://local.invalid').pathname) ||
            typeof headers['x-aglit-sdk-authorization'] !== 'string') throw Error('Local settings approval scope denied');
          headers[ANYWHERE_ACCESS_APPROVAL_HEADER] = forwardAnywhereAccessApproval(token,
            headers['x-aglit-sdk-authorization'], osApproval);
        } catch { response.writeHead(403).end(); return; }
      }
      const upstream = http.request(
        { socketPath:sourceUi ? sourceUiSocket : socketPath, path:sourceUi ? request.url!.slice(CUSTOMER_HOST_SOURCE_UI_PREFIX.length) : request.url, method: request.method, headers },
        guestResponse => {
          if(managed&&guestResponse.statusCode===401&&typeof headers['x-aglit-sdk-authorization']==='string')denyViewerConnection();
          response.writeHead(guestResponse.statusCode || 502, guestResponse.headers);
          guestResponse.pipe(response);
        }
      );
      upstream.on('error', () => {if(managed&&!response.destroyed)denyViewerConnection();if(!response.headersSent)response.writeHead(502);response.end();});
      response.once('close',()=>upstream.destroy());
      request.pipe(upstream);
    });
    this.proxy.on('connection', socket => {
      this.connections.add(socket);
      socket.on('close', () => this.connections.delete(socket));
    });
    this.proxy.on('upgrade', async (request, socket, head) => {
      if(!authorized(request)){socket.destroy();return;}
      try{await this.assertActivation(generation);}catch{socket.destroy();denyViewerConnection();return;}
      if (!authorized(request)) {
        socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
        return;
      }
      const headers = customerViewerRequestHeaders(this.activation!, request.method ?? 'GET', request.url ?? '/', request.headers);
      delete headers['x-aglit-local-guest-token'];
      const upstream = http.request({
        socketPath,
        path: request.url,
        method: request.method,
        headers,
      });
      upstream.on('upgrade', (response, guestSocket, guestHead) => {
        if (!authorized(request) || socket.destroyed) {
          guestSocket.destroy();
          socket.destroy();
          return;
        }
        socket.write(`HTTP/1.1 ${response.statusCode} Switching Protocols\r\n`);
        for (const [name, value] of Object.entries(response.headers)) {
          if (value !== undefined) socket.write(`${name}: ${value}\r\n`);
        }
        socket.write('\r\n');
        if (guestHead.length) socket.write(guestHead);
        if (head.length) guestSocket.write(head);
        socket.on('close', () => guestSocket.destroy());
        guestSocket.pipe(socket).pipe(guestSocket);
      });
      upstream.on('response', response => {
        if(managed&&response.statusCode===401&&typeof headers['x-aglit-sdk-authorization']==='string')denyViewerConnection();
        response.resume();socket.end('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n');
      });
      upstream.on('error', () => {if(managed&&!socket.destroyed)denyViewerConnection();socket.destroy();});
      upstream.end();
    });
    const port = await new Promise<number>((resolve, reject) => {
      this.proxy!.once('error', reject);
      this.proxy!.listen(0, '127.0.0.1', () =>
        resolve((this.proxy!.address() as net.AddressInfo).port)
      );
    });
    await this.assertActivation(generation);
    // Renew before the bounded SDK lease expires. This private refresh never
    // recreates/reassigns the VM and atomically swaps only the main-owned token.
    this.authorizationTimer = setInterval(() => {
      if (this.checkingAuthorization) return;
      this.checkingAuthorization = true;
      void (async()=>{
        await assertOriginalTransport();
        if(transportNeeded){
          if(Date.now()<nextTransportAt)return;
          await openOriginalTunnel();renewAt=0;
        }
        if(Date.now()<renewAt)return;
        const child=this.tunnel;
        if(!child||child.exitCode!==null||child.signalCode!==null)throw Error('Original guest SSH transport unavailable');
        await openCustomerViewerAuthorization(activation,sshOptions,`${options.sshUser}@${guestIp}`,cancellation.signal);
        await assertOriginalTransport();
        if(this.tunnel!==child||child.exitCode!==null||child.signalCode!==null)throw Error('Original guest SSH transport changed');
        this.viewerAuthorized=true;
        assertCustomerViewerAuthorizationLive(activation);
        transportNeeded=false;transportFailures=0;nextTransportAt=0;
        // A renewed native authorization lease fences presentation receipts even
        // when the original VM remains ready and no status label changes.
        this.onStatus(this.getStatus());
        renewAt=Date.now()+10*60*1000;
        if(this.status.state==='recovering')this.setStatus({mode:'remote',state:'ready',vmId:options.vmId});
      })().catch(() => {
        if (generation !== this.generation)return;
        // Deny every proxy request and settle its owned streams immediately,
        // while the original native VM child/activation/SSH custody remains.
        // A credential refresh failure is never an instruction to stop a VM.
        denyViewerConnection();
        if(transportNeeded){transportFailures=Math.min(transportFailures+1,5);nextTransportAt=Date.now()+Math.min(30000,1000*2**transportFailures);}
      }).finally(() => { this.checkingAuthorization = false; });
    }, 1000);
    this.authorizationTimer.unref();
    if(!isNativeCustomerFactoryActivation(this.activation)||!this.activation.warmForHostUpdate)await this.activation!.completeHostUpdate?.();
    await this.assertActivation(generation);
    this.setStatus({ mode: 'remote', state: 'ready', vmId: options.vmId });
    return { status: this.getStatus(), url: `http://127.0.0.1:${port}/`, token };
  }

  /** Complete only an actually admitted native factory standby after old-owner commit. */
  async completeWarmHostUpdate():Promise<void>{
    const activation=this.activation;if(!isNativeCustomerFactoryActivation(activation)||!activation.warmForHostUpdate||!activation.completeHostUpdate||this.pending||this.stopping||this.status.state!=='ready')throw new Error('Actual warm factory activation required');
    await this.assertActivation(this.generation);await activation.completeHostUpdate();
  }
  async detachFactoryForUpdate():Promise<void>{
    const activation=this.activation;
    if(!isNativeCustomerFactoryActivation(activation)||!activation.detachForHostUpdate||this.status.state!=='ready'||this.pending||this.stopping)throw new Error('Original factory viewer remains busy');
    await activation.detachForHostUpdate();
    await this.stop();
    if(this.tunnelSettlement){let timer:ReturnType<typeof setTimeout>|undefined;
      try{await Promise.race([this.tunnelSettlement,new Promise<never>((_resolve,reject)=>{timer=setTimeout(()=>reject(new Error('Original factory connection remains unsettled')),8000);})]);}finally{clearTimeout(timer);}}
  }
  async detachManagedForUpdate(): Promise<void> {
    if (this.activation && !isManagedMacGuestActivation(this.activation))
      throw new Error('Fresh mini computer cannot detach for a host update');
    await this.stop();
    const settlement = this.tunnelSettlement;
    if (settlement) {
      let timer: NodeJS.Timeout | undefined;
      try { await Promise.race([settlement, new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('Original managed guest connection remains busy')), 8000);
      })]); } finally { if (timer) clearTimeout(timer); }
    }
  }

  async stop(vmId?: string,intent?:CustomerHostVmCloseIntent): Promise<LocalMacGuestStatus> {
    const activeVmId = this.status.vmId;
    if (vmId !== undefined && vmId !== activeVmId)
      throw new Error('VM does not match the active guest');
    if (this.stopping) return this.stopping;
    const stopping = this.stopActive(activeVmId,intent);
    this.stopping = stopping;
    try { return await stopping; }
    finally { if (this.stopping === stopping) this.stopping = null; }
  }

  private async stopActive(activeVmId?: string,intent?:CustomerHostVmCloseIntent): Promise<LocalMacGuestStatus> {
    if(intent==='host-close'){
      const owned=(this.cleanupActivation??this.activation)?.ownedVm;
      if(owned){if(!owned.suspendOriginal)throw new Error('Native mini computer suspension is unavailable; running work is preserved');await owned.suspendOriginal();}
      else if(this.guestProcess)throw new Error('Native owned mini computer suspension is required');
    }
    if(this.activation)closeManagedViewerAuthorization(this.activation);this.viewerAuthorized=false;
    this.generation += 1;
    this.cancellation?.abort();
    this.token?.fill(0); this.token = null;
    if (this.pending) await this.pending.catch(() => undefined);
    let cleanupError: unknown;
    try { await this.cleanup(intent); } catch (error) { cleanupError = error; }
    if (activeVmId && this.guestProcess && intent!=='host-close') {
      try {
        runTart(['stop', activeVmId], this.tartExecutable);
        this.guestProcess = null;
      } catch (error) { cleanupError ??= error; }
    }
    if (cleanupError) {
      this.setStatus({ mode: 'local', state: 'error', vmId: activeVmId, error: 'Guest service cleanup failed' });
      throw cleanupError;
    }
    this.setStatus({ mode: 'local', state: 'stopped' });
    return this.getStatus();
  }

  private async cleanup(intent?:CustomerHostVmCloseIntent): Promise<void> {
    this.token?.fill(0); this.token = null;
    if (this.authorizationTimer) clearInterval(this.authorizationTimer);
    this.authorizationTimer = null;
    this.unsubscribe?.();
    this.unsubscribe = null;
    const activation = this.cleanupActivation ?? this.activation;
    this.cleanupActivation = activation;
    if(activation)closeManagedViewerAuthorization(activation);this.viewerAuthorized=false;
    this.activation = null;
    this.cancellation?.abort();
    this.cancellation = null;
    for (const connection of this.connections) connection.destroy();
    this.connections.clear();
    await new Promise<void>(resolve => {
      if (this.proxy) this.proxy.close(() => resolve());
      else resolve();
    });
    this.proxy = null;
    this.tunnel?.kill();
    this.tunnel = null;
    if (this.socketDirectory) fs.rmSync(this.socketDirectory, { recursive: true, force: true });
    this.socketDirectory = null;
    this.token?.fill(0); this.token = null;
    await activation?.close(intent);
    if (this.cleanupActivation === activation) this.cleanupActivation = null;
  }
}
