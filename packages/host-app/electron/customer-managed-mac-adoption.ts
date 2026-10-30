import { spawn, spawnSync } from 'node:child_process';
import { createHash, createPublicKey, randomBytes, verify } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { openManagedViewerAuthorization, closeManagedViewerAuthorization, assertManagedViewerAuthorizationLive } from './customer-managed-viewer-authorization';
import type { CustomerGuestActivation, CustomerGuestAuthority } from './customer-mac-guest-provisioning';
import { customerGuestSshOptions, shellQuote } from './customer-mac-guest-provisioning';
import { validateLocalMacGuestOptions, type LocalMacGuestOptions } from './local-mac-guest';
import {managedMacPipelineCustodyReceiver, observeOriginalMacHostInventory, type ManagedMacPipelineCustodySource} from './customer-managed-mac-pipeline-custody';
const pipelineCustody = require('../../host-setup-shared/src/contracts/original-mac-host-custody.cjs');

// Administrative enrollment is deliberately outside the customer profile and
// renderer contract. A claimed managed ID or an ambient environment flag cannot
// authorize adoption. Missing enrollment follows fresh setup; invalid enrollment
// fails closed, without creating a replacement VM.
const enrollmentFile = '/Library/Application Support/Aglit AI/managed/host-vm-enrollment.json';
const adopted = new WeakSet<CustomerGuestActivation>();
export const isManagedMacGuestActivation = (activation: CustomerGuestActivation): boolean => adopted.has(activation);

interface Enrollment {
  kind: 'aglit-managed-mac-host-enrollment-v1';
  uid: number;
  physicalHostUuid: string;
  vmDirectory: string;
  vmConfigSha256: string;
  vmConfigCanonicalSha256?: string;
  deviceId: string;
  devicePublicKey: string;
  options: LocalMacGuestOptions;
}
const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const stamp = (stat: fs.Stats) => [stat.dev, stat.ino, stat.uid, stat.mode, stat.size, stat.mtimeMs, stat.ctimeMs].join(':');
function fileBytes(file: string, uid: number, limit: number, privateFile = false): Buffer {
  const before = fs.lstatSync(file);
  if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1 || before.uid !== uid ||
      before.size < 1 || before.size > limit || (before.mode & (privateFile ? 0o077 : 0o022)) !== 0 ||
      fs.realpathSync(file) !== file) throw new Error('Original managed enrollment custody required');
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    if (stamp(fs.fstatSync(fd)) !== stamp(before)) throw new Error('Managed enrollment changed');
    const bytes = fs.readFileSync(fd);
    if (stamp(fs.fstatSync(fd)) !== stamp(before) || stamp(fs.lstatSync(file)) !== stamp(before))
      throw new Error('Managed enrollment changed');
    return bytes;
  } finally { fs.closeSync(fd); }
}
function native(command: string, args: string[]): string {
  const result = spawnSync(command, args, { encoding: 'utf8', timeout: 12000, maxBuffer: 65536, env: { PATH: '/usr/bin:/bin:/usr/sbin:/sbin' } });
  if (result.error || result.status !== 0) throw new Error('Original managed host native verification failed');
  return result.stdout.trim();
}
function hardwareUuid(): string {
  const text = native('/usr/sbin/ioreg', ['-rd1', '-c', 'IOPlatformExpertDevice']);
  const matches = [...text.matchAll(/"IOPlatformUUID"\s*=\s*"([A-Fa-f0-9-]{36})"/g)];
  if (matches.length !== 1) throw new Error('Original physical host identity unavailable');
  return matches[0][1].toUpperCase();
}

/** Make the first local-network operation in the long-lived native app, rather
 * than the short-lived SSH challenge helper (macOS TN3179, FB16131937). This is
 * only connectivity to the already verified original VM, never authentication. */
async function connectOriginalGuestNetwork(address: string, signal: AbortSignal): Promise<void> {
  const failure = (code: string | undefined) => Object.assign(
    new Error('Original managed guest network connection unavailable'), code ? { code } : {});
  if (signal.aborted) throw failure('ABORT_ERR');
  await new Promise<void>((resolve, reject) => {
    const socket = new net.Socket();
    let settled = false;
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      socket.removeListener('connect', onConnect);
      // Keep the error listener until close to absorb any queued socket error.
      socket.destroy();
      if (error) reject(error); else resolve();
    };
    const onConnect = () => finish();
    const onError = (error: NodeJS.ErrnoException) => finish(failure(error.code));
    const onAbort = () => finish(failure('ABORT_ERR'));
    const timer = setTimeout(() => finish(failure('ETIMEDOUT')), 12000);
    socket.once('connect', onConnect);
    socket.on('error', onError);
    socket.once('close', () => socket.removeListener('error', onError));
    signal.addEventListener('abort', onAbort, { once: true });
    if (signal.aborted) { onAbort(); return; }
    try { socket.connect({ host: address, port: 22, family: 4 }); }
    catch (error) { onError(error as NodeJS.ErrnoException); }
  });
}

/** Native-only adapter for the original enrolled VM. Never installs, replaces,
 * starts, stops, clones or reassigns an employee VM or its desktop runtime. */
export class ManagedMacGuestAuthority implements CustomerGuestAuthority {
  private constructor(private readonly enrollment: Readonly<Enrollment>, private readonly enrollmentSha256: string,
    readonly tartExecutable: string, private readonly assertRuntime: () => void) {}

  static open(assertRuntime: () => void): ManagedMacGuestAuthority | undefined {
    assertRuntime();
    if (process.platform !== 'darwin') return undefined;
    // lstat differentiates an absent enrollment from a broken/symlinked one.
    try { fs.lstatSync(enrollmentFile); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined; throw error; }
    for (let directory = path.dirname(enrollmentFile); directory !== '/'; directory = path.dirname(directory)) {
      const stat = fs.lstatSync(directory);
      if (!stat.isDirectory() || stat.isSymbolicLink() || stat.uid !== 0 || (stat.mode & 0o022) !== 0)
        throw new Error('Administrative managed enrollment required');
    }
    const bytes = fileBytes(enrollmentFile, 0, 32768);
    const value = JSON.parse(bytes.toString('utf8')) as Enrollment;
    if (!value || typeof value !== 'object' || Array.isArray(value) ||
        Object.keys(value).filter(key => key !== 'vmConfigCanonicalSha256').sort().join(',') !== 'deviceId,devicePublicKey,kind,options,physicalHostUuid,uid,vmConfigSha256,vmDirectory' ||
        value.kind !== 'aglit-managed-mac-host-enrollment-v1' || value.uid !== process.getuid?.() ||
        typeof value.physicalHostUuid !== 'string' || !/^[A-Fa-f0-9-]{36}$/.test(value.physicalHostUuid) ||
        value.physicalHostUuid.toUpperCase() !== hardwareUuid() ||
        typeof value.deviceId !== 'string' || !/^[a-f0-9]{16}$/.test(value.deviceId) ||
        typeof value.vmDirectory !== 'string' || value.vmDirectory.length < 2 || value.vmDirectory.length > 4096 ||
        !path.isAbsolute(value.vmDirectory) || path.resolve(value.vmDirectory) !== value.vmDirectory || /[\x00-\x1f\x7f]/.test(value.vmDirectory) ||
        typeof value.vmConfigSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(value.vmConfigSha256) ||
        (Object.hasOwn(value, 'vmConfigCanonicalSha256') && (typeof value.vmConfigCanonicalSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(value.vmConfigCanonicalSha256))) ||
        typeof value.devicePublicKey !== 'string' || value.devicePublicKey.length > 8192)
      throw new Error('Original registered host and managed device binding required');
    const key = createPublicKey(value.devicePublicKey);
    if (key.asymmetricKeyType !== 'rsa' || (key.asymmetricKeyDetails?.modulusLength ?? 0) < 2048)
      throw new Error('Registered managed device RSA public key required');
    const options = Object.freeze(validateLocalMacGuestOptions(value.options));
    const candidates = [path.join(os.homedir(), 'Applications/tart.app'), '/Applications/tart.app',
      path.join(os.homedir(), '.local/opt/tart.app')];
    // Admit the existing Homebrew wrapper's exact installed app, not other versions.
    try {
      const executable = fs.realpathSync('/opt/homebrew/bin/tart');
      const version = path.dirname(path.dirname(executable));
      const app = path.join(version, 'libexec/tart.app');
      const wrapper = fs.lstatSync(executable);
      if (path.basename(executable) === 'tart' && path.basename(path.dirname(executable)) === 'bin' &&
          path.dirname(version) === '/opt/homebrew/Cellar/tart' &&
          /^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/.test(path.basename(version)) &&
          wrapper.isFile() && [0, process.getuid?.()].includes(wrapper.uid) &&
          (wrapper.mode & 0o022) === 0 && wrapper.size <= 512 &&
          fs.readFileSync(executable, 'utf8') === '#!/bin/bash\nexec "' + path.join(app, 'Contents/MacOS/tart') + '" "$@"\n')
        candidates.push(app);
    } catch { /* Absent or unrecognized wrappers grant no native authority. */ }
    const bundle = candidates.find(candidate => {
      try {
        if (fs.realpathSync(candidate) !== candidate) return false;
        native('/usr/bin/codesign', ['--verify', '--strict', '--deep', '-R',
          '=identifier "com.github.cirruslabs.tart" and anchor apple generic and certificate leaf[subject.OU] = "9M2P8L4D89"', candidate]);
        return true;
      } catch { return false; }
    });
    if (!bundle) throw new Error('Existing official Tart application required for managed adoption');
    return new ManagedMacGuestAuthority(Object.freeze({ ...value, options }), digest(bytes), path.join(bundle, 'Contents/MacOS/tart'), assertRuntime);
  }

  get options(): Readonly<LocalMacGuestOptions> { return this.enrollment.options; }

  /** Existing root-owned enrollment and SSH key authorize only an original
   * host census. Neither the guest nor the renderer can supply a command. */
  pipelineCustodySource(): ManagedMacPipelineCustodySource | undefined {
    this.assertBinding();
    const enrolledSigner=native('/usr/bin/ssh-keygen',['-y','-f',this.options.sshIdentityFile]).split(/\s+/).slice(0,2).join(' ');
    const original = () => {
      this.assertBinding();
      const publicKey = native('/usr/bin/ssh-keygen',['-y','-f',this.options.sshIdentityFile]).split(/\s+/).slice(0,2).join(' ');
      if (publicKey !== enrolledSigner) throw Error('Original host custody signer differs from enrollment');
    };
    original();
    return Object.freeze({
      assertOriginal: original,
      devicePublicKey: this.enrollment.devicePublicKey,
      exchange: async (input: unknown, signal: AbortSignal): Promise<unknown> => {
        original();
        if (!input || typeof input !== 'object' || Array.isArray(input)) throw Error('Closed host custody exchange required');
        const value=input as Record<string,unknown>;
        if (value.action === 'read') {
          if (Object.keys(value).join(',') !== 'action') throw Error('Closed host custody read required');
        } else if (value.action === 'deliver') {
          if (Object.keys(value).sort().join(',') !== 'action,envelope') throw Error('Closed host custody delivery required');
          pipelineCustody.parse('envelope',value.envelope);
        } else throw Error('Unknown host custody exchange');
        const bytes=Buffer.from(JSON.stringify(value));if(bytes.length>16384)throw Error('Bounded host custody exchange required');
        const address=native(this.tartExecutable,['ip',this.options.vmId]);
        if(net.isIP(address)!==4||!(address.startsWith('192.168.')||address.startsWith('10.')))throw Error('Original guest address unavailable');
        await connectOriginalGuestNetwork(address,signal);original();
        const output=await new Promise<Buffer>((resolve,reject)=>{
          const child=spawn('/usr/bin/ssh',[...customerGuestSshOptions(this.options,'bootstrap'),this.options.sshUser+'@'+address,
            '/usr/bin/python3 -I -B -c '+shellQuote(managedMacPipelineCustodyReceiver)+' '+shellQuote(JSON.stringify({deviceId:this.enrollment.deviceId,
              deviceFingerprint:digest(createPublicKey(this.enrollment.devicePublicKey).export({type:'spki',format:'der'}))}))],{stdio:['pipe','pipe','pipe'],signal});
          const chunks:Buffer[]=[];let size=0,failed=false;
          const timer=setTimeout(()=>child.kill(),15000);
          child.stdout.on('data',(chunk:Buffer)=>{size+=chunk.length;if(size>24576)child.kill();else chunks.push(Buffer.from(chunk));chunk.fill(0);});
          child.stderr.on('data',(chunk:Buffer)=>chunk.fill(0));child.stdin.on('error',()=>{});
          child.once('error',()=>{failed=true;});
          child.once('close',code=>{clearTimeout(timer);if(failed||code!==0||signal.aborted||size>24576){for(const chunk of chunks)chunk.fill(0);reject(Error('Original guest custody transport unavailable'));return;}resolve(Buffer.concat(chunks));});
          child.stdin.end(bytes);
        });
        try { original();return JSON.parse(output.toString('utf8')); } finally { output.fill(0); }
      },
      observe: (input: unknown): unknown => {
        original();const request=pipelineCustody.parse('request',input);
        if(request.expiresAt<Date.now()||request.createdAt-Date.now()>2000)throw Error('Fresh original guest challenge required');
        const inventory=observeOriginalMacHostInventory();original();
        const proof=pipelineCustody.parse('proof',{kind:'aglit-original-host-custody-proof-v1',deviceId:this.enrollment.deviceId,
          nonce:request.nonce,bootSession:request.bootSession,physicalHost:'original-enrolled-host',
          physicalHostUuid:this.enrollment.physicalHostUuid,enrollmentSha256:this.enrollmentSha256,
          observedAt:Date.now(),...inventory});
        const signed=spawnSync('/usr/bin/ssh-keygen',['-Y','sign','-f',this.options.sshIdentityFile,'-n',pipelineCustody.namespace],
          {input:pipelineCustody.canonical('proof',proof),timeout:5000,maxBuffer:16384,stdio:['pipe','pipe','pipe'],env:{PATH:'/usr/bin:/bin'}});
        if(signed.error||signed.status!==0)throw Error('Original native host custody signature unavailable');
        original();return pipelineCustody.parse('envelope',{proof,signature:signed.stdout.toString('utf8')});
      },
    });
  }

  /** Main-only observation after the signed device challenge; never renderer authority. */
  auditBinding() {
    this.assertBinding();
    return {deviceId:this.enrollment.deviceId,
      deviceFingerprint:digest(createPublicKey(this.enrollment.devicePublicKey).export({type:'spki',format:'der'})),
      vmId:this.enrollment.options.vmId,hostBinding:this.enrollment.physicalHostUuid,
      enrollmentSha256:this.enrollmentSha256};
  }

  private acceptedConfigSha256?: string;

  private matchesConfig(bytes: Buffer): boolean {
    const raw = digest(bytes);
    if (raw === this.acceptedConfigSha256) return true;
    const expected = this.enrollment.vmConfigCanonicalSha256;
    if (!expected) return raw === this.enrollment.vmConfigSha256;
    // Native plist serialization sorts dictionary keys and retains every value.
    // The root-owned enrollment, never a guest/renderer claim, supplies the pin.
    const result = spawnSync('/usr/bin/plutil', ['-convert', 'xml1', '-o', '-', '-'],
      { input: bytes, timeout: 12000, maxBuffer: 262144, env: { PATH: '/usr/bin:/bin:/usr/sbin:/sbin' } });
    if (result.error || result.status !== 0 || !result.stdout.length || digest(result.stdout) !== expected) return false;
    this.acceptedConfigSha256 = raw;
    return true;
  }

  private assertBinding(): void {
    this.assertRuntime();
    const enrollment = this.enrollment;
    if (digest(fileBytes(enrollmentFile, 0, 32768)) !== this.enrollmentSha256 ||
        enrollment.uid !== process.getuid?.())
      throw new Error('Managed host enrollment revoked');
    // Tart may retain its registered VM name as a user-owned directory alias.
    // Admit only that exact native alias resolving to the administratively pinned
    // original directory; never relax canonical/no-symlink checks on config files.
    const alias = path.join(os.homedir(), '.tart/vms', enrollment.options.vmId);
    const before = fs.lstatSync(alias);
    if (before.uid !== enrollment.uid || !(before.isDirectory() || before.isSymbolicLink()) ||
        (before.isDirectory() && (before.mode & 0o022) !== 0) ||
        fs.realpathSync(alias) !== enrollment.vmDirectory)
      throw new Error('Original managed VM directory alias changed');
    const directory = fs.lstatSync(enrollment.vmDirectory);
    if (!directory.isDirectory() || directory.isSymbolicLink() || directory.uid !== enrollment.uid ||
        (directory.mode & 0o022) !== 0 || fs.realpathSync(enrollment.vmDirectory) !== enrollment.vmDirectory)
      throw new Error('Original canonical managed VM directory required');
    const config = path.join(enrollment.vmDirectory, 'config.json');
    if (!this.matchesConfig(fileBytes(config, enrollment.uid, 65536)))
      throw new Error('Original managed VM configuration changed');
    const after = fs.lstatSync(alias), afterDirectory = fs.lstatSync(enrollment.vmDirectory);
    if (before.dev !== after.dev || before.ino !== after.ino || before.uid !== after.uid || before.mode !== after.mode ||
        before.isSymbolicLink() !== after.isSymbolicLink() || before.isDirectory() !== after.isDirectory() ||
        fs.realpathSync(alias) !== enrollment.vmDirectory || fs.realpathSync(enrollment.vmDirectory) !== enrollment.vmDirectory ||
        afterDirectory.dev !== directory.dev || afterDirectory.ino !== directory.ino ||
        afterDirectory.uid !== directory.uid || afterDirectory.mode !== directory.mode || !afterDirectory.isDirectory())
      throw new Error('Original managed VM directory custody changed');
    for (const file of [enrollment.options.sshIdentityFile, enrollment.options.sshKnownHostsFile])
      fileBytes(file, enrollment.uid, 65536, true);
  }

  async resolve(options: Readonly<LocalMacGuestOptions>): Promise<CustomerGuestActivation> {
    this.assertBinding();
    if (JSON.stringify(validateLocalMacGuestOptions(options)) !== JSON.stringify(this.options))
      throw new Error('Original enrolled managed VM required');
    let closed = false;
    const assertLive = async () => { if (closed) throw new Error('Managed view detached'); this.assertBinding(); assertManagedViewerAuthorizationLive(activation); };
    const activation: CustomerGuestActivation = {
      options: this.options, assertLive, close: async () => { closed = true; closeManagedViewerAuthorization(activation); }, onRevoked: () => () => {},
      ownedVm: {
        privateAddress: async signal => {
          await assertLive(); if (signal.aborted) throw new Error('Managed view cancelled');
          native('/usr/bin/codesign', ['--verify', '--strict', '--deep', '-R',
            '=identifier "com.github.cirruslabs.tart" and anchor apple generic and certificate leaf[subject.OU] = "9M2P8L4D89"', path.resolve(this.tartExecutable, '../../..')]);
          const metadata = JSON.parse(native(this.tartExecutable, ['get', options.vmId, '--format', 'json']));
          if (metadata?.Running !== true) throw new Error('Start the original managed VM before opening its desktop');
          const address = native(this.tartExecutable, ['ip', options.vmId]);
          if (net.isIP(address) !== 4 || !(address.startsWith('192.168.') || address.startsWith('10.')))
            throw new Error('Original managed VM private address unavailable');
          return address;
        },
        stopOriginal: async () => {}, // Adoption owns the viewer, never the employee's lifetime.
      },
      install: async (sshArgs, destination, signal) => {
        await assertLive();
        if (JSON.stringify(sshArgs) !== JSON.stringify(customerGuestSshOptions(options, 'bootstrap')))
          throw new Error('Original managed SSH custody required');
        const address = await activation.ownedVm!.privateAddress(signal);
        if (destination !== `${options.sshUser}@${address}`) throw new Error('Original managed guest destination required');
        await connectOriginalGuestNetwork(address, signal);
        await assertLive();
        const challenge = Buffer.from('aglit-managed-host-adoption-v1\n' + this.enrollment.deviceId + '\n' + randomBytes(32).toString('hex'));
        const signature = await new Promise<Buffer>((resolve, reject) => {
          const child = spawn('/usr/bin/ssh', [...sshArgs, destination,
            '/usr/bin/openssl dgst -sha256 -sign "$HOME/Library/Application Support/Aglit AI/app-rsa-key.pem"'],
          { stdio: ['pipe', 'pipe', 'pipe'], signal });
          const chunks: Buffer[] = []; let size = 0, stderrSize = 0, timedOut = false;
          const stderr = Buffer.alloc(8192);
          const failure = (details: object) => Object.assign(new Error('Managed device identity verification failed'), details);
          const timer = setTimeout(() => { timedOut = true; child.kill(); }, 12000);
          child.stdout.on('data', (chunk: Buffer) => { size += chunk.length; if (size > 8192) child.kill(); else chunks.push(chunk); });
          child.stderr.on('data', (chunk: Buffer) => {
            const available = Math.max(0, stderr.length - stderrSize);
            chunk.copy(stderr, Math.min(stderrSize, stderr.length), 0, Math.min(chunk.length, available));
            stderrSize += Math.min(chunk.length, available);
          });
          child.once('error', error => {
            clearTimeout(timer); stderr.fill(0);
            reject(failure({code: (error as NodeJS.ErrnoException).code, sshTermination: 'spawn-error'}));
          });
          child.once('close', (code, signal) => {
            clearTimeout(timer);
            try {
              if (code === 0 && size <= 8192) { resolve(Buffer.concat(chunks)); return; }
              const text = stderr.subarray(0, Math.min(stderrSize, stderr.length)).toString('utf8').toLowerCase();
              const categories = [
                ['host-key', /host key verification failed|remote host identification has changed/],
                ['key-load', /load key|bad permissions|unprotected private key|identity file.*not accessible/],
                ['permission', /permission denied|operation not permitted/],
                ['network', /no route to host|network is unreachable|connection refused|connection timed out/],
                ['connection-closed', /connection closed|connection reset|broken pipe/],
              ] as const;
              const networkFailures = [
                ['no-route', /connect to host [^\r\n]+ port [0-9]+: no route to host/],
                ['unreachable', /connect to host [^\r\n]+ port [0-9]+: network is unreachable/],
                ['refused', /connect to host [^\r\n]+ port [0-9]+: connection refused/],
                ['connect-timeout', /connect to host [^\r\n]+ port [0-9]+: connection timed out/],
              ] as const;
              reject(failure({sshExitCode: code, sshSignal: signal,
                sshTermination: timedOut ? 'timeout' : size > 8192 ? 'output-limit' : signal ? 'signal' : 'exit',
                sshNetworkFailure: networkFailures.find(([, pattern]) => pattern.test(text))?.[0] ?? null,
                sshStderrCategory: categories.find(([, pattern]) => pattern.test(text))?.[0] ?? 'unclassified'}));
            } finally { stderr.fill(0); }
          });
          child.stdin.on('error', () => {}); child.stdin.end(challenge);
        });
        if (!verify('RSA-SHA256', challenge, this.enrollment.devicePublicKey, signature))
          throw new Error('Guest does not possess the registered managed device identity');
        await assertLive();
        await openManagedViewerAuthorization(activation, sshArgs, destination, signal);
      },
    };
    adopted.add(activation);
    return Object.freeze(activation);
  }
}
