import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import http2, { type ClientHttp2Session, type ClientHttp2Stream } from 'node:http2';
import { Duplex, Writable, type Readable } from 'node:stream';
import {frame,closedResponse} from './customer-guest-agent-wire';
import vendorRequestSchema from '../../../scripts/vm/mac/customer-vendor-consumer.schema.json';
import guestArchive from '../../host-setup-shared/src/contracts/customer-mac-store-guest-archive.cjs';
import transport from '../electron/customer-tart-bootstrap-transport.schema.json';
import diagnosticSchema from './customer-tart-bootstrap-diagnostic.schema.json';
import { parseFactoryJson, validateCustomerMacFactoryRequest, validateCustomerMacFactorySourceValue } from './customer-mac-factory-contract';
import type { AdmittedMacStoreRuntime } from '../electron/customer-mac-store-runtime';

// Interoperability field facts from the pinned public protocol, not a general Exec adapter.
// Existing desktop dependency protobufjs7.5.6 is reused; no new runtime dependency.
const wire = transport.$defs.wire;
const failed = (diagnostic?: Readonly<CustomerTartBootstrapDiagnostic>) => {
  const error = new Error('Private native mini computer bootstrap did not complete');
  if (diagnostic) Object.defineProperty(error, 'nativeBootstrapDiagnostic', { value: diagnostic });
  return error;
};
export type CustomerTartBootstrapPhase = 'native-preflight' | 'helper-launch' | 'helper-error' | 'native-admission' | 'native-exit' | 'native-close' |
  'startup-reconnect' | 'http2-startup' | 'http2-ready' | 'http2-error' | 'http2-close' | 'http2-goaway' |
  'relay-error' | 'relay-eof' | 'relay-close' | 'request-error' | 'request-aborted' | 'request-close' |
  'grpc-request' | 'grpc-headers' | 'grpc-trailers' | 'worker-started' | 'worker-output' | 'worker-exit';
export interface CustomerTartBootstrapDiagnostic {
  kind: 'aglit-customer-tart-bootstrap-diagnostic-v1';
  /** Last progress observation, not an assertion that a payload was/was not sent. */
  phase: CustomerTartBootstrapPhase;
  terminal: CustomerTartBootstrapPhase | 'deadline' | 'closed-guard';
  nativeExitCode: number | null;
}
export interface CustomerTartBootstrapOptions {
  /** All paths/PIDs are derived by original native custody; never renderer fields. */
  helper: string; cloneDirectory: string; vmChild: ChildProcess; tartPid: number; input: Buffer;
  assertLive(): Promise<void>; signal: AbortSignal; deadline: number;
  /** Native consumer joins this exact child close during Stop; never IPC input. */
  onOwnedChild?(child: ChildProcess): void;
  /** Main-only validated stages; no raw transport data, command, nonce or reconnect capability. */
  onPhase?(phase: CustomerTartBootstrapPhase, code?: number): void;
  /** Private main-owned native connection, never renderer/request data. The
   * helper still checks its actual Apple publisher, parent and original peer. */
  macStoreRelay?:Readonly<{nonce:string;vmId:string;configurationSha256:string}>;
  macVmRuntime?:Readonly<AdmittedMacStoreRuntime>;
}
// Internal-only result: the admitted native relay closed before an RPC existed.
class StartupRelayClosed extends Error {}
/** One fixed bidi RPC. A closed pre-request relay may reconnect to the original
 * native peer after fully joining its helper, within the SAME total deadline.
 * No RPC/payload replay, arbitrary command/env, PTY or request file. */
export async function runCustomerTartBootstrap(options: CustomerTartBootstrapOptions): Promise<string> {
  validateCustomerMacFactoryRequest(options.input.toString('utf8'));
  return runBootstrap(options,{name:wire.workerCommand,args:wire.workerArgs});
}
/** Separate closed vendor command. No caller-supplied command, argv or shell. */
export async function runCustomerMacStoreVendorBootstrap(options:CustomerTartBootstrapOptions,archive:Readonly<{archiveBytes:number;archiveSha256:string;bytes:number;sha256:string}>):Promise<string> {
  if(process.platform!=='darwin'||!options.macStoreRelay)throw failed();
  validateCustomerMacFactorySourceValue(parseFactoryJson(options.input.toString('utf8')),vendorRequestSchema);
  return runBootstrap(options,guestArchive.guestBootstrapCommand(archive));
}
/** Fixed read-only stock-guest observations; no caller-selected program/argv. */
export async function runCustomerMacStoreIdentity(options:CustomerTartBootstrapOptions):Promise<string> {
  if(process.platform!=='darwin'||!options.macStoreRelay||options.input.length!==0)throw failed();
  return runBootstrap(options,{name:'/usr/sbin/ioreg',args:['-rd1','-c','IOPlatformExpertDevice']});
}
export async function runCustomerMacStoreAddress(options:CustomerTartBootstrapOptions):Promise<string> {
  if(process.platform!=='darwin'||!options.macStoreRelay||options.input.length!==0)throw failed();
  return runBootstrap(options,{name:'/usr/sbin/ipconfig',args:['getifaddr','en0']});
}
/** Completed enrollment only: read the original guest's public receipt. This
 * never invokes the bootstrap worker or reads its pending credential state. */
export async function runCustomerMacStoreBootstrapReceipt(options:CustomerTartBootstrapOptions):Promise<string> {
  if(process.platform!=='darwin'||!options.macStoreRelay||options.input.length!==0)throw failed();
  const receipt=await runBootstrap(options,{name:'/usr/bin/sudo',args:['-n','/bin/cat','/private/var/db/aglit-customer-vendor/receipt.json']});
  if(Buffer.byteLength(receipt)>8192)throw failed();
  return receipt;
}
export async function runCustomerMacStoreAdminProbe(options:CustomerTartBootstrapOptions):Promise<void> {
  if(process.platform!=='darwin'||!options.macStoreRelay||options.input.length!==0)throw failed();
  const uid=await runBootstrap(options,{name:'/usr/bin/id',args:['-u']});
  if(uid!=='501')throw failed();
  const elevated=await runBootstrap(options,{name:'/usr/bin/sudo',args:['-n','/usr/bin/true']});
  if(elevated!=='')throw failed();
}
async function runBootstrap(options:CustomerTartBootstrapOptions,command:Readonly<{name:string;args:readonly string[]}>):Promise<string> {
  // Capture the existing fixed observations even when an ordinary caller has
  // no logger. Preserve its callback, deadline, native admission and replay
  // boundary exactly; this failure metadata never selects an operation.
  const notify = options.onPhase;
  let progress: CustomerTartBootstrapPhase = 'native-preflight';
  let terminal: CustomerTartBootstrapPhase | undefined; let nativeExitCode: number | null = null;
  const terminalPhases = new Set<string>(diagnosticSchema.properties.terminal.enum);
  const original = { ...options, onPhase(phase: CustomerTartBootstrapPhase, code?: number) {
    if (phase === 'helper-launch') { progress = phase; terminal = undefined; nativeExitCode = null; }
    if (phase === 'native-exit' || phase === 'native-close') {
      nativeExitCode = typeof code === 'number' && Number.isInteger(code) && code >= 0 && code <= 255 ? code : null;
      if (code !== 0) terminal ??= phase;
    } else if (terminalPhases.has(phase)) terminal ??= phase;
    else progress = phase;
    notify?.call(original, phase, code);
  } };
  const failure = () => {
    const diagnostic: CustomerTartBootstrapDiagnostic = { kind: 'aglit-customer-tart-bootstrap-diagnostic-v1',
      phase: progress, terminal: performance.now() >= original.deadline ? 'deadline' : terminal ?? 'closed-guard', nativeExitCode };
    // An effect-free identify call may retry after this bootstrap call fails. Preserve each
    // existing closed observation before a later preflight/deadline can replace
    // it. Never log native traffic, the request, errors or arbitrary values.
    try {
      validateCustomerMacFactorySourceValue(diagnostic, diagnosticSchema);
      process.stderr.write(JSON.stringify(diagnostic) + '\n');
    } catch { /* Diagnostics never replace the original closed failure. */ }
    return failed(Object.freeze(diagnostic));
  };
  for (;;) {
    try { return await runConnection(original,command); }
    catch (error) {
      if (!(error instanceof StartupRelayClosed) || original.signal.aborted || performance.now() >= original.deadline) throw failure();
      // runConnection's finally has destroyed the old relay and joined its real
      // child close. Re-admit native ownership before waiting and before spawn.
      // The previous helper is already joined, but this native re-admission
      // can itself fail or expire. Retain the observed transport boundary in
      // the same closed diagnostic instead of leaking an unannotated error.
      try { await original.assertLive(); } catch { throw failure(); }
      if (original.signal.aborted || original.vmChild.exitCode !== null || original.vmChild.signalCode !== null ||
          original.deadline - performance.now() <= 1000) throw failure();
      original.onPhase?.('startup-reconnect');
      await new Promise<void>((resolve, reject) => {
        const cancelled = () => { clearTimeout(timer); reject(failure()); };
        const timer = setTimeout(() => { original.signal.removeEventListener('abort', cancelled); resolve(); }, 1000);
        original.signal.addEventListener('abort', cancelled, { once: true });
        if (original.signal.aborted) cancelled();
      });
    }
  }
}
async function runConnection(options: CustomerTartBootstrapOptions,command:Readonly<{name:string;args:readonly string[]}>): Promise<string> {
  options.onPhase?.('native-preflight');
  await options.assertLive();
  const peerPid = options.tartPid; const guardianPid = options.vmChild.pid; const uid = process.getuid?.();
  let budget = Math.floor(Math.min(180000, options.deadline - performance.now()));
  if (!Number.isSafeInteger(peerPid) || peerPid < 1 || !guardianPid || !uid || budget < 1 || options.signal.aborted ||
      options.vmChild.exitCode !== null || options.vmChild.signalCode !== null) throw failed();
  const store=options.macStoreRelay;
  let nativeEnvironment: NodeJS.ProcessEnv = {};
  if (store) {
    const { isAdmittedMacVmRuntime, nativeMacVmRelayEnvironment } = await import('../electron/customer-mac-store-runtime');
    const runtime = options.macVmRuntime;
    if (!isAdmittedMacVmRuntime(runtime)||
        Object.keys(store).sort().join(',')!=='configurationSha256,nonce,vmId'||
        !/^[a-f0-9]{64}$/.test(store.nonce)||!/^[a-f0-9]{64}$/.test(store.configurationSha256)||
        !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(store.vmId)||
        options.cloneDirectory!==path.join(runtime.vmRoot,store.vmId)||options.helper!==runtime.helper||
        path.basename(options.helper)!=='store-vm-engine'||peerPid!==guardianPid)throw failed();
    nativeEnvironment = nativeMacVmRelayEnvironment(runtime);
  }
  const socket = await fs.promises.lstat(options.cloneDirectory + (store?'/agent.sock':'/control.sock'), { bigint: true });
  if (!socket.isSocket() || socket.uid !== BigInt(uid)) throw failed();
  await options.assertLive();
  budget = Math.floor(Math.min(180000, options.deadline - performance.now()));
  if (budget < 1 || options.signal.aborted || options.vmChild.pid !== guardianPid ||
      options.vmChild.exitCode !== null || options.vmChild.signalCode !== null) throw failed();
  options.onPhase?.('helper-launch');
  const child = spawn(options.helper, store?['--connect']:['--stdio', String(peerPid), String(process.pid), String(budget), String(guardianPid)], {
    cwd: options.cloneDirectory, env: { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', LANG: 'en_US.UTF-8', LC_ALL: 'en_US.UTF-8', ...nativeEnvironment },
    stdio: ['pipe', 'pipe', 'ignore', 'pipe'],
  });
  let session: ClientHttp2Session | undefined; let request: ClientHttp2Stream | undefined; let relay: Duplex | undefined;
  let stopped = false; let completed = false; let successful = false;
  let admitted = false; let requestCreated = false; let startupClosure = false; let revoked = false;
  let pendingLive: Promise<void> | undefined; let killTimer: ReturnType<typeof setTimeout> | undefined;
  let drainCheck: ReturnType<typeof setImmediate> | undefined; let transportClose = Promise.resolve();
  const close = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(resolve => child.once('close', (code, signal) => resolve({ code, signal })));
  let interrupt!: (reason: Error) => void;
  const interrupted = new Promise<never>((_resolve, reject) => { interrupt = reject; });
  void interrupted.catch(() => {});
  const bounded = <T>(promise: Promise<T>): Promise<T> => Promise.race([promise, interrupted]);
  const releasePipes = () => {
    child.stdin?.destroy(); child.stdout?.destroy(); (child.stdio[3] as Readable | null)?.destroy();
  };
  const terminate = () => {
    if (stopped) return; stopped = true;
    // Deadline/cancellation must wake pending pipe/stream/close waits even when
    // an unresponsive native child never emits another event after a signal.
    interrupt(failed());
    const closeSession = () => {
      try { request?.close(http2.constants.NGHTTP2_CANCEL); } catch { /* continue exact child cleanup */ }
      try { session?.destroy(); } catch { /* continue exact child cleanup */ }
    };
    // HTTP/2 wraps this Duplex in a socket. Let relay close reach that wrapper
    // before teardown can write GOAWAY into an already-shutting-down write half.
    if (relay && !relay.closed) { relay.once('close', closeSession); relay.destroy(); }
    else closeSession();
    releasePipes();
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGTERM');
      killTimer = setTimeout(() => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); }, 2000);
    }
  };
  // Fixed phases only: never expose native errors, traffic or peer data. A
  // diagnostic callback must not throw out of a native stream event handler.
  const observe = (phase: CustomerTartBootstrapPhase, code?: number) => {
    try { options.onPhase?.(phase, code); } catch { revoked = true; terminate(); }
  };
  const unfinished = (phase: CustomerTartBootstrapPhase) => {
    if (completed || stopped) return;
    startupClosure = admitted && !requestCreated; observe(phase); terminate();
  };
  const drainedClosure = (phase: CustomerTartBootstrapPhase) => {
    if (completed || stopped) return;
    startupClosure = admitted && !requestCreated; observe(phase);
    // EOF/session closure can precede HTTP/2 delivering its already-buffered
    // terminal events. Drain the current I/O turn, not a fresh startup budget.
    drainCheck ??= setImmediate(() => { drainCheck = undefined; if (!completed) terminate(); });
  };
  child.once('exit', (code, signal) => {
    observe('native-exit', code ?? undefined);
    if (code !== 0 || signal !== null) { startupClosure = admitted && !requestCreated; terminate(); }
    // A clean exit is not stdout EOF: keep normal draining until request/end
    // validation or actual transport closure, under the unchanged deadline.
    else if (completed) releasePipes();
  });
  child.once('close', (code, signal) => {
    observe('native-close', code ?? undefined);
    if (code !== 0 || signal !== null) { startupClosure = admitted && !requestCreated; terminate(); }
  });
  options.signal.addEventListener('abort', terminate, { once: true });
  if (options.signal.aborted) terminate();
  const timeout = setTimeout(terminate, Math.max(1, options.deadline - performance.now()));
  const frames: Buffer[] = []; const output: Buffer[] = []; let buffered = Buffer.alloc(0);
  child.on('error', () => { revoked = true; unfinished('helper-error'); });
  child.stdin?.on('error', () => unfinished('relay-error'));
  const assertLive = async () => {
    const check = options.assertLive(); pendingLive = check;
    try { await check; } catch { revoked = true; throw failed(); }
    finally { if (pendingLive === check) pendingLive = undefined; }
  };
  try {
    options.onOwnedChild?.(child);
    if(store)child.stdin!.write(JSON.stringify({kind:'aglit-mac-store-engine-connect-v1',nonce:store.nonce,vmId:store.vmId,
      vmDirectory:options.cloneDirectory,configurationSha256:store.configurationSha256,enginePid:String(peerPid)})+'\n',error=>{if(error)terminate()});
    const admission = await bounded(new Promise<Record<string, unknown>>((resolve, reject) => {
      const stream = child.stdio[3] as Readable; const parts: Buffer[] = []; let size = 0;
      stream.on('data', (chunk: Buffer) => { size += chunk.length; if (size > 512) { terminate(); reject(failed()); } else parts.push(chunk); });
      stream.once('error', () => reject(failed())); child.once('close', () => reject(failed()));
      stream.once('end', () => {
        try { const value = parseFactoryJson(Buffer.concat(parts).toString('utf8')) as Record<string, unknown>;
          if (!value || Object.keys(value).sort().join(',') !== [...transport.required].sort().join(',') ||
              value.kind !== (store?'aglit-mac-store-peer-connected-v1':transport.properties.kind.const) || value.helperPid !== child.pid || value.parentPid !== process.pid ||
              value.peerPid !== peerPid || value.guardianPid !== guardianPid || value.uid !== uid || value.socketDev !== String(socket.dev) || value.socketIno !== String(socket.ino)) throw failed();
          resolve(value);
        } catch { reject(failed()); }
        finally { for (const part of parts) part.fill(0); }
      });
    }));
    void admission; admitted = true; options.onPhase?.('native-admission'); await bounded(assertLive());
    if (stopped || options.signal.aborted || performance.now() >= options.deadline) throw failed();
    // The child can close stdin on a clean exit while final stdout is buffered.
    // Keep that write-half closure from Duplex.from's premature-close handling;
    // explicit write errors still fail closed, and stdout retains normal drain.
    const writable = new Writable({
      write: (bytes, encoding, callback) => { child.stdin!.write(bytes, encoding, callback); },
      final: callback => { if (child.stdin!.destroyed) callback(); else child.stdin!.end(callback); },
    });
    relay = Duplex.from({ readable: child.stdout!, writable });
    relay.on('error', () => unfinished('relay-error'));
    relay.once('end', () => drainedClosure('relay-eof'));
    relay.once('close', () => drainedClosure('relay-close'));
    options.onPhase?.('http2-startup');
    // createConnection is mandatory and returns this relay once; authority never opens DNS/TCP.
    session = http2.connect('http://aglit-bootstrap.invalid', { createConnection: () => relay!,
      settings: { enablePush: false, maxHeaderListSize: 4096 }, maxSessionMemory: 4 });
    transportClose = new Promise<void>(resolve => session!.once('close', resolve));
    session.on('error', () => unfinished('http2-error'));
    session.once('close', () => drainedClosure('http2-close'));
    session.on('goaway', () => drainedClosure('http2-goaway')); session.on('stream', terminate);
    // Native Unix peer admission attests Tart, not its guest RPC listener.
    // Wait for the server's HTTP/2 SETTINGS on this SAME retained connection,
    // within the original startup deadline, before sending any RPC request or
    // command/stdin bytes. Only a fully closed pre-request connection may retry.
    await bounded(new Promise<void>(resolve => session!.once('remoteSettings', () => resolve())));
    await bounded(assertLive());
    if (stopped || options.signal.aborted || session.closed || session.destroyed ||
        child.exitCode !== null || child.signalCode !== null || performance.now() >= options.deadline) throw failed();
    options.onPhase?.('http2-ready');
    // Irreversible boundary: even a synchronous request error may have emitted
    // headers. Never reconnect/replay after entering this call.
    requestCreated = true;
    request = session.request({ ':method': 'POST', ':path': wire.servicePath, 'content-type': 'application/grpc',
      te: 'trailers', 'grpc-encoding': 'identity', 'grpc-timeout': `${Math.max(1, Math.floor(options.deadline - performance.now()))}m` });
    const result = new Promise<void>((resolve, reject) => {
      let headers = false; let status: string | undefined; let exit: number | undefined; let total = 0;
      request!.once('response', h => { headers = h[':status'] === 200 && /^application\/grpc(?:\+proto)?$/.test(String(h['content-type'])); if (h['grpc-status'] !== undefined) status = String(h['grpc-status']); if (!headers) { terminate(); reject(failed()); } else { try { options.onPhase?.('grpc-headers'); } catch { terminate(); reject(failed()); } } });
      request!.once('trailers', h => { status = String(h['grpc-status']); try { options.onPhase?.('grpc-trailers'); } catch { terminate(); reject(failed()); } });
      request!.on('data', (chunk: Buffer) => {
        try {
          total += chunk.length; if (total > wire.maximumResponseBytes) throw failed();
          const previous = buffered; buffered = Buffer.concat([previous, chunk]); previous.fill(0);
          while (buffered.length >= 5) {
            const bytes = buffered.readUInt32BE(1); if (buffered[0] !== 0 || bytes > wire.maximumFrameBytes) throw failed();
            if (buffered.length < 5 + bytes) break;
            const payload = Buffer.from(buffered.subarray(5, 5 + bytes)); const remainder = Buffer.from(buffered.subarray(5 + bytes)); buffered.fill(0); buffered = remainder;
            // protobufjs byte fields borrow the input view: copy the public proof
            // before wiping the containing frame, otherwise it becomes zero bytes.
            try {
              const response = closedResponse(payload);
              if (exit !== undefined) throw failed();
              if (response.type === 'exit') { exit = response.exit?.code ?? 0; options.onPhase?.('worker-exit', exit); if (exit !== 0) throw failed(); }
              else if (response.type === 'standardOutput') { options.onPhase?.('worker-output'); const data = Buffer.from(response.standardOutput?.data ?? []); if (data.length) output.push(data); }
              else if (response.type === 'started') options.onPhase?.('worker-started');
              else if (response.type !== 'standardError') throw failed();
            } finally { payload.fill(0); }
          }
        } catch { terminate(); reject(failed()); }
      });
      request!.once('error', () => { unfinished('request-error'); reject(failed()); });
      request!.once('aborted', () => { unfinished('request-aborted'); reject(failed()); });
      request!.once('close', () => drainedClosure('request-close'));
      request!.once('end', () => {
        completed = headers && status === '0' && exit === 0 && buffered.length === 0 && !stopped;
        completed ? resolve() : reject(failed());
      });
    });
    void result.catch(() => {}); // Preserve controlled rejection while request writes are pending.
    options.onPhase?.('grpc-request');
    frames.push(frame({ command: { name: command.name, args: command.args, interactive: true, tty: false } }));
    frames.push(frame({ standardInput: { data: options.input } })); frames.push(frame({ standardInput: {} }));
    for (const body of frames) {
      await bounded(assertLive()); if (stopped || options.signal.aborted || performance.now() >= options.deadline) throw failed();
      await bounded(new Promise<void>((resolve, reject) => request!.write(body, error => { body.fill(0); error ? reject(failed()) : resolve(); })));
    }
    request.end(); await bounded(result); await bounded(assertLive());
    if (stopped || options.signal.aborted || performance.now() >= options.deadline) throw failed();
    session.close(); relay.end();
    // A clean helper may have exited while its final response was draining.
    // Once validated, release paused stdio and join the real close event.
    if (child.exitCode === 0 && child.signalCode === null) releasePipes();
    const native = await bounded(close);
    if (native.code !== 0 || native.signal !== null || stopped || options.signal.aborted || performance.now() >= options.deadline) throw failed();
    await bounded(assertLive());
    const bytes = Buffer.concat(output); if (bytes.length > 65536) { bytes.fill(0); throw failed(); }
    try { successful = true; return bytes.toString('utf8').trim(); } finally { bytes.fill(0); }
  } catch {
    if (admitted && startupClosure && !requestCreated && !revoked && !options.signal.aborted && performance.now() < options.deadline) throw new StartupRelayClosed();
    throw failed();
  }
  finally {
    clearTimeout(timeout); clearImmediate(drainCheck); options.signal.removeEventListener('abort', terminate);
    for (const bytes of frames) bytes.fill(0); for (const bytes of output) bytes.fill(0); buffered.fill(0);
    if (!successful) terminate(); else { session?.destroy(); relay?.destroy(); }
    let bound: ReturnType<typeof setTimeout> | undefined;
    try { await Promise.race([Promise.all([close, pendingLive, transportClose]), new Promise<never>((_resolve, reject) => { bound = setTimeout(() => reject(failed()), 5000); })]); }
    finally { clearTimeout(killTimer); clearTimeout(bound); }
  }
}
