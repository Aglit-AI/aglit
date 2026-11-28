import { isSharedAdmin, customerMacGuestUser, assertCustomerMacCredential, type CustomerMacCredentialPolicy } from './customer-mac-credential-policy';
import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { inspect } from 'node:util';
import os from 'node:os';
import { parseFactoryJson, parseCustomerMacFactoryProof } from './customer-mac-factory-contract';
import { canonicalDesktopJson, checkCustomerMacDesktopContract, desktopPublicDigest,
  CustomerMacDesktopCredentialStore, type CustomerMacDesktopContext, type CustomerMacDesktopEnrollment } from './customer-mac-desktop-credential-store';

const unavailable = () => new Error('The mini computer’s native desktop has not been verified; its setup is preserved');
const nonce = () => randomBytes(32).toString('hex');
const emptyHash = '0'.repeat(64);
const exact = (a: unknown, b: unknown) => canonicalDesktopJson(a) === canonicalDesktopJson(b);
export interface CustomerMacDesktopQuery {
  credentialPolicy?: CustomerMacCredentialPolicy; workerSourceCommit?: string;
  kind: 'aglit-customer-mac-desktop-query-v1' | 'aglit-customer-mac-desktop-query-v3'; requestNonce: string; bindingSha256: string; vmId: string;
  enrollmentNonce: string; guestGeneratedUid: string; actualMac: string; actualSerial: string; sshHostFingerprint: string;
}
export interface CustomerMacDesktopObservation extends Omit<CustomerMacDesktopQuery, 'kind'> {
  kind: 'aglit-customer-mac-desktop-observation-v1' | 'aglit-customer-mac-desktop-observation-v3'; bootSessionUuid: string; guestUid: 501;
  consoleUser: 'aglit' | 'admin' | 'loginwindow' | 'none'; consoleUid: number; aquaSession: boolean; dockRunning: boolean; finderRunning: boolean;
  secureToken: 'enabled' | 'disabled' | 'unavailable'; volumeOwner: 'yes' | 'no' | 'unavailable';
  sipEnabled: boolean; authenticatedRootEnabled: boolean; gatekeeperEnabled: boolean; observedAtUTC: string;
}
export interface CustomerMacFirstDesktopCheckpoint {
  kind: 'aglit-customer-mac-first-desktop-checkpoint-v1'; binding: CustomerMacDesktopContext['binding']; enrolled: CustomerMacDesktopEnrollment;
  firstBoot: CustomerMacDesktopObservation; coldBoot: CustomerMacDesktopObservation;
  firstDesktopFrameSha256: string; coldDesktopFrameSha256: string; observedAtUTC: string;
  runtimeReady: false; modelAccountsCopied: false; distributionEligible: false;
}

/** Non-serializable, one-use native endpoint capability. The authenticated URL never leaves stdout custody. */
export class PrivateTartVncEndpoint {
  #password?: Buffer;
  private used = false;
  constructor(private readonly child: ChildProcess, private readonly port: number, password: Buffer,
    private readonly assertOwned: () => Promise<void>, private readonly nativeProcess: () => { tartPid: number; guardianPid: number; transportPid?:number; guardianEndpoint?:string }) { this.#password = password; }
  [inspect.custom]() { return '[Private Tart display endpoint]'; }
  toJSON(): never { throw unavailable(); }
  async consume<T>(operation: (pid: number, port: number, password: Readonly<Buffer>, guardianPid: number, guardianEndpoint?:string) => Promise<T>): Promise<T> {
    if (this.used || !this.#password) throw unavailable(); this.used = true;
    const password = this.#password; this.#password = undefined;
    try {
      await this.assertOwned();
      if (!this.child.pid || this.child.exitCode !== null || this.child.signalCode !== null) throw unavailable();
      const actual = this.nativeProcess();
      if ((actual.transportPid??actual.guardianPid) !== this.child.pid || !Number.isSafeInteger(actual.tartPid) || actual.tartPid < 1) throw unavailable();
      const result = await operation(actual.tartPid, this.port, password, actual.guardianPid,actual.guardianEndpoint); await this.assertOwned(); return result;
    } finally { password.fill(0); }
  }
  dispose() { this.#password?.fill(0); this.#password = undefined; this.used = true; }
}
export interface PrivateTartVncCapture {
  accept(chunk: Buffer): void; take(budgetMs?: number): Promise<PrivateTartVncEndpoint>; dispose(): void;
}
/** Parent exclusively owns Tart stdout. This receiver never returns a URL/string or logs raw bytes. */
export function createPrivateTartVncCapture(child: ChildProcess, assertOwned: () => Promise<void>, signal: AbortSignal,
  nativeProcess: () => { tartPid: number; guardianPid: number; transportPid?:number; guardianEndpoint?:string }): PrivateTartVncCapture {
  let pending = Buffer.alloc(0); let endpoint: PrivateTartVncEndpoint | undefined; let closed = false; let taken = false;
  let resolve!: (v: PrivateTartVncEndpoint) => void; let reject!: (e: Error) => void;
  const ready = new Promise<PrivateTartVncEndpoint>((yes, no) => { resolve = yes; reject = no; });
  // The receiver may fail before its owner waits; do not expose an unhandled private-stream rejection.
  void ready.catch(() => undefined);
  const abort = () => { closed = true; pending.fill(0); pending = Buffer.alloc(0); endpoint?.dispose(); reject(unavailable()); };
  signal.addEventListener('abort', abort, { once: true }); child.once('close', abort);
  if (signal.aborted) abort();
  return {
    accept(chunk) {
      try {
        if (!Buffer.isBuffer(chunk) || closed || endpoint || pending.length + chunk.length > 1024) { abort(); return; }
        const next = Buffer.concat([pending, chunk]); pending.fill(0); pending = next;
        const newline = pending.indexOf(10); if (newline < 0) return;
        if (newline !== pending.length - 1) { abort(); return; }
        // Exact Tart2.32.1 Run.swift CI output; its URL stays in native pipe custody.
        const line = pending.subarray(0, newline); const prefix = Buffer.from('VNC server is running at vnc://:'); const marker = Buffer.from('@127.0.0.1:');
        const split = line.indexOf(marker, prefix.length);
        if (!line.subarray(0, prefix.length).equals(prefix) || split < 0 || line.lastIndexOf(marker) !== split) { abort(); return; }
        const secret = line.subarray(prefix.length, split); const portBytes = line.subarray(split + marker.length);
        if (!secret.length || secret.length > 256 || !secret.every(c => (c >= 65 && c <= 90) || (c >= 97 && c <= 122) ||
            (c >= 48 && c <= 57) || c === 45) || portBytes.length < 4 || portBytes.length > 5 || !portBytes.every(c => c >= 48 && c <= 57)) { abort(); return; }
        const port = Number(portBytes.toString('ascii')); if (!Number.isInteger(port) || port < 1024 || port > 65535) { abort(); return; }
        endpoint = new PrivateTartVncEndpoint(child, port, Buffer.from(secret), assertOwned, nativeProcess);
        pending.fill(0); pending = Buffer.alloc(0); resolve(endpoint);
      } catch { abort(); }
      finally { chunk.fill(0); }
    },
    async take(budgetMs = 180000) {
      if (taken || closed || !Number.isInteger(budgetMs) || budgetMs < 1 || budgetMs > 360000) throw unavailable(); taken = true;
      const timer = setTimeout(abort, budgetMs);
      try { const result = await ready; await assertOwned(); if (closed) throw unavailable(); return result; }
      finally { clearTimeout(timer); }
    },
    dispose() { signal.removeEventListener('abort', abort); child.removeListener('close', abort); abort(); },
  };
}
interface VncResult {
  kind: 'aglit-customer-mac-private-vnc-result-v1' | 'aglit-customer-mac-private-vnc-result-v3'; requestNonce: string;
  state: 'connected' | 'login-layout-recognized' | 'desktop-layout-observed' | 'layout-unrecognized' | 'password-submitted' | 'closed'; frameSha256: string;
}
class PrivateVncSession {
  private child?: ChildProcess;
  private childClosed?: Promise<void>;
  private output = Buffer.alloc(0);
  private active?: { nonce: string; resolve(value: VncResult): void; reject(): void };
  private stopped = false;
  private checking = false;
  private monitor?: ReturnType<typeof setInterval>;
  private deadlineTimer?: ReturnType<typeof setTimeout>;
  private closing?: Promise<void>;
  private readonly abort = () => { void this.close().catch(() => undefined); };
  constructor(private readonly helper: string, private readonly signal: AbortSignal,
    private readonly assertOwned: () => Promise<void>, private readonly deadline: number,
    private readonly policy: { credentialPolicy?: CustomerMacCredentialPolicy }) {}
  private get kind() { return isSharedAdmin(this.policy) ? 'aglit-customer-mac-private-vnc-v3' : 'aglit-customer-mac-private-vnc-v1'; }
  private budget() { const remaining = Math.floor(this.deadline - performance.now()); if (remaining < 1 || this.stopped || this.signal.aborted) throw unavailable(); return remaining; }
  async connect(endpoint: PrivateTartVncEndpoint) {
    await this.assertOwned(); const remaining = this.budget();
    // The admitted signed resource is resolved by the native main-process owner. Never caller/IPC path input.
    this.child = spawn(this.helper, ['--private-vnc'], { cwd: '/', detached: true, stdio: ['pipe', 'pipe', 'ignore'],
      env: { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', LANG: 'en_US.UTF-8', LC_ALL: 'en_US.UTF-8',
        HOME: os.homedir(), USER: os.userInfo().username, LOGNAME: os.userInfo().username } });
    this.childClosed = new Promise<void>(resolve => this.child!.once('close', () => resolve()));
    this.signal.addEventListener('abort', this.abort, { once: true });
    this.child.stdin?.on('error', this.abort);
    this.child.once('error', this.abort); this.child.once('close', this.abort);
    this.child.stdout?.on('data', (chunk: Buffer) => {
      try {
        if (!this.active || this.output.length + chunk.length > 16384) { this.abort(); return; }
        const next = Buffer.concat([this.output, chunk]); this.output.fill(0); this.output = next;
        const end = this.output.indexOf(10); if (end < 0) return;
        if (end !== this.output.length - 1) { this.abort(); return; }
        const parsed = parseFactoryJson(this.output.subarray(0, end).toString('utf8'));
        checkCustomerMacDesktopContract(parsed, 'vncResult'); const value = parsed as VncResult;
        if (value.kind !== (isSharedAdmin(this.policy) ? 'aglit-customer-mac-private-vnc-result-v3' : 'aglit-customer-mac-private-vnc-result-v1') || value.requestNonce !== this.active.nonce) { this.abort(); return; }
        const receiver = this.active; this.active = undefined; this.output.fill(0); this.output = Buffer.alloc(0); receiver.resolve(value);
      } catch { this.abort(); } finally { chunk.fill(0); }
    });
    this.deadlineTimer = setTimeout(this.abort, remaining);
    this.monitor = setInterval(() => {
      if (this.checking || this.stopped) return; this.checking = true;
      void this.assertOwned().catch(this.abort).finally(() => { this.checking = false; });
    }, 500);
    await new Promise<void>((resolve, reject) => { this.child!.once('spawn', resolve); this.child!.once('error', () => reject(unavailable())); });
    const result = await endpoint.consume((pid, port, password, guardianPid,guardianEndpoint) => this.ask({ kind: this.kind, action: 'connect',
      requestNonce: nonce(), tartPid: pid, tartGuardianPid: guardianPid,...(guardianEndpoint?{guardianEndpoint}:{}), port, vncPasswordBytes: password.length, budgetMs: Math.min(180000, this.budget()) }, 'vncConnect', password));
    if (result.state !== 'connected' || result.frameSha256 !== emptyHash) throw unavailable();
  }
  private async ask(header: Record<string, unknown>, contract: 'vncConnect' | 'vncInput' | 'vncObserve', secret?: Readonly<Buffer>): Promise<VncResult> {
    await this.assertOwned(); this.budget(); checkCustomerMacDesktopContract(header, contract);
    if (this.active || !this.child?.stdin || this.child.exitCode !== null || this.child.signalCode !== null) throw unavailable();
    const publicHeader = Buffer.from(canonicalDesktopJson(header) + '\n'); const packet = secret ? Buffer.concat([publicHeader, secret]) : Buffer.from(publicHeader); publicHeader.fill(0);
    try {
      const result = await new Promise<VncResult>((resolve, reject) => {
        this.active = { nonce: header.requestNonce as string, resolve, reject: () => reject(unavailable()) };
        this.child!.stdin!.write(packet, error => { packet.fill(0); if (error) this.abort(); });
      });
      await this.assertOwned(); this.budget(); return result;
    } finally { packet.fill(0); }
  }
  async observe(action: 'observe-login' | 'observe-desktop') {
    return this.ask({ kind: this.kind, action, requestNonce: nonce() }, 'vncObserve');
  }
  async typePassword(frameSha256: string, credential: Readonly<Buffer>) {
    assertCustomerMacCredential(this.policy, credential);
    const result = await this.ask({ kind: this.kind, action: 'type-password', requestNonce: nonce(),
      expectedFrameSha256: frameSha256, guestPasswordBytes: credential.length }, 'vncInput', credential);
    if (result.state !== 'password-submitted' || result.frameSha256 !== emptyHash) throw unavailable();
  }
  close(): Promise<void> {
    if (this.closing) return this.closing; this.stopped = true;
    clearInterval(this.monitor); clearTimeout(this.deadlineTimer); this.signal.removeEventListener('abort', this.abort);
    this.output.fill(0); this.output = Buffer.alloc(0); this.active?.reject(); this.active = undefined;
    this.closing = (async () => {
      const child = this.child;
      if (!child) return;
      const closed = this.childClosed;
      if (!closed) throw unavailable();
      child.stdin?.destroy();
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
      const kill = setTimeout(() => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); }, 2000);
      let timer: ReturnType<typeof setTimeout> | undefined;
      try { await Promise.race([closed, new Promise<void>((_yes, no) => { timer = setTimeout(() => no(unavailable()), 5000); })]); }
      finally { clearTimeout(kill); clearTimeout(timer); }
    })();
    return this.closing;
  }
}

export interface CustomerMacFirstDesktopDependencies {
  credentialStore: CustomerMacDesktopCredentialStore; signal: AbortSignal;
  /** Native owner + actual original clone admission before the stored public enrollment is loaded. */
  assertContext(context: CustomerMacDesktopContext): Promise<void>;
  /** Revalidates original owner/session, clone configuration/VZ/MAC, catalog, client identity and process/channel custody. */
  assertOriginal(context: CustomerMacDesktopContext, enrolled: CustomerMacDesktopEnrollment): Promise<void>;
  /** Future signed payload required: fixed installed observer only; generated SSH key and exact pinned50d server key.
   * If sudo is needed, private stdin goes only to that fixed read-only command. No arbitrary argv/path input. */
  observeGuest(context: CustomerMacDesktopContext, enrolled: CustomerMacDesktopEnrollment, query: CustomerMacDesktopQuery,
    credential: Readonly<Buffer>, deadline: number): Promise<string>;
  status(context: CustomerMacDesktopContext, requestNonce: string, deadline: number): Promise<string>;
  /** Verifies signed resource/payload admission. Missing/new unsigned observer/helper must stop before private input. */
  verifyDesktopPayload(): Promise<void>;
  nativeVncHelper(): Promise<string>;
  takeDisplayEndpoint(deadline: number): Promise<PrivateTartVncEndpoint>;
  /** Graceful shutdown, reap exact owned Tart child, reject saved-state files, start same clone cold.
   * Parent returns a new privately captured endpoint; never concurrent or substituted Tart children. */
  coldRestartOriginal(context: CustomerMacDesktopContext, enrolled: CustomerMacDesktopEnrollment, deadline: number): Promise<PrivateTartVncEndpoint>;
  checkpoint(value: CustomerMacFirstDesktopCheckpoint): Promise<void>;
  progress(phase: 'Opening your mini computer' | 'Checking your mini computer' | 'Checking restart'): void;
}
export type CustomerMacDesktopRecoveryDependencies = Omit<CustomerMacFirstDesktopDependencies, 'coldRestartOriginal' | 'checkpoint'>;
/** One continuation per native owner. No renderer-supplied proof, native path, target or credential admission. */
export class CustomerMacFirstDesktop {
  private busy = false;
  private stopped = false;
  private readonly displays = new Set<PrivateVncSession>();
  private closing?: Promise<void>;
  constructor(private readonly deps: CustomerMacFirstDesktopDependencies | CustomerMacDesktopRecoveryDependencies) {}
  private deadlineCheck(deadline: number) { if (this.stopped || this.deps.signal.aborted || performance.now() >= deadline) throw unavailable(); }
  /** Only this coordinator's original native viewer children; no persisted target or adoption. */
  closeOwnedDisplays(): Promise<void> {
    if (this.closing) return this.closing;
    this.stopped = true;
    this.closing = Promise.allSettled([...this.displays].map(display => display.close())).then(results => {
      if (results.some(result => result.status === 'rejected')) throw unavailable();
    });
    return this.closing;
  }
  private async status(context: CustomerMacDesktopContext, enrolled: CustomerMacDesktopEnrollment, deadline: number) {
    this.deadlineCheck(deadline); await this.deps.assertOriginal(context, enrolled); const challenge = nonce();
    const b = context.binding; const request = { factoryId: b.factoryId, ownerVmId: b.vmId.slice(6), requestNonce: challenge,
      workerSourceCommit: b.workerSourceCommit, expectedMac: b.actualMac, expectedSerial: b.actualSerial,
      cloneVZIdentifierSha256: b.cloneVZIdentifierSha256, cloneConfigurationSha256: b.cloneConfigurationSha256 };
    const raw = await this.deps.status(context, challenge, deadline); this.deadlineCheck(deadline);
    const proof = parseCustomerMacFactoryProof(raw, 'status', context.catalog, request);
    if (proof.enrollmentNonce !== b.enrollmentNonce || proof.guestGeneratedUid !== enrolled.guestGeneratedUid ||
        proof.sshHostPublicKey !== enrolled.sshHostPublicKey || proof.sshHostFingerprint !== enrolled.sshHostFingerprint ||
        proof.sshClientPublicKey !== b.sshClientPublicKey) throw unavailable();
    await this.deps.assertOriginal(context, enrolled);
  }
  private async observe(context: CustomerMacDesktopContext, enrolled: CustomerMacDesktopEnrollment, deadline: number,continued=false) {
    if(continued)await this.deps.assertOriginal(context,enrolled);else await this.status(context, enrolled, deadline); await this.deps.verifyDesktopPayload();
    const b = context.binding;
    const shared = isSharedAdmin(b);
    const query: CustomerMacDesktopQuery = { kind: shared ? 'aglit-customer-mac-desktop-query-v3' : 'aglit-customer-mac-desktop-query-v1',
      ...(shared ? { credentialPolicy: b.credentialPolicy, workerSourceCommit: b.workerSourceCommit } : {}), requestNonce: nonce(), bindingSha256: desktopPublicDigest(b),
      vmId: b.vmId, enrollmentNonce: b.enrollmentNonce, guestGeneratedUid: enrolled.guestGeneratedUid, actualMac: b.actualMac,
      actualSerial: b.actualSerial, sshHostFingerprint: enrolled.sshHostFingerprint };
    checkCustomerMacDesktopContract(query, 'query');
    const raw = await this.deps.credentialStore.withCredential(context, enrolled, () => this.deps.assertOriginal(context, enrolled),
      password => this.deps.observeGuest(context, enrolled, query, password, deadline));
    this.deadlineCheck(deadline); const value = parseFactoryJson(raw); checkCustomerMacDesktopContract(value, 'observation');
    const result = value as CustomerMacDesktopObservation;
    for (const key of Object.keys(query).filter(k => k !== 'kind') as Array<keyof Omit<CustomerMacDesktopQuery, 'kind'>>) if (result[key] !== query[key]) throw unavailable();
    if (!result.sipEnabled || !result.authenticatedRootEnabled || !result.gatekeeperEnabled ||
        (result.consoleUser === customerMacGuestUser(context.binding) && result.consoleUid !== 501) ||
        (result.consoleUser === 'loginwindow' && result.consoleUid !== 0)) throw unavailable();
    await this.deps.assertOriginal(context, enrolled); return Object.freeze(result);
  }
  private desktop(observed: CustomerMacDesktopObservation, context: CustomerMacDesktopContext) {
    return observed.consoleUser === customerMacGuestUser(context.binding) && observed.consoleUid === 501 && observed.aquaSession && observed.dockRunning && observed.finderRunning;
  }
  private async reach(context: CustomerMacDesktopContext, enrolled: CustomerMacDesktopEnrollment,
    endpoint: PrivateTartVncEndpoint, deadline: number, previousBoot?: string,sameBoot?:string): Promise<{ observation: CustomerMacDesktopObservation; frame: string }> {
    await this.deps.verifyDesktopPayload(); const helper = await this.deps.nativeVncHelper();
    this.deadlineCheck(deadline);
    const vnc = new PrivateVncSession(helper, this.deps.signal, () => this.deps.assertOriginal(context, enrolled), deadline, context.binding);
    this.displays.add(vnc);
    let attemptedInput = false; let boot: string | undefined;
    try {
      await vnc.connect(endpoint);
      for (;;) {
        this.deadlineCheck(deadline); const observed = await this.observe(context, enrolled, deadline,Boolean(sameBoot));
        if(sameBoot&&observed.bootSessionUuid!==sameBoot)throw unavailable();
        if (previousBoot && observed.bootSessionUuid === previousBoot) throw unavailable();
        if (boot && observed.bootSessionUuid !== boot) throw unavailable(); boot = observed.bootSessionUuid;
        if (this.desktop(observed, context)) {
          const frame = await vnc.observe('observe-desktop');
          if (frame.state === 'desktop-layout-observed' && observed.secureToken === 'enabled' && observed.volumeOwner === 'yes')
            return { observation: observed, frame: frame.frameSha256 };
        } else if (sameBoot) {throw unavailable();} else if (!attemptedInput && observed.consoleUser === 'loginwindow' && observed.consoleUid === 0 && !observed.aquaSession && !observed.dockRunning && !observed.finderRunning) {
          const frame = await vnc.observe('observe-login');
          if (frame.state !== 'login-layout-recognized') throw unavailable();
          const fresh = await this.observe(context, enrolled, deadline);
          if (fresh.bootSessionUuid !== boot || fresh.consoleUser !== 'loginwindow' || fresh.consoleUid !== 0 || fresh.aquaSession || fresh.dockRunning || fresh.finderRunning) throw unavailable();
          attemptedInput = true; // Uncertain response never retypes/replays password.
          await this.deps.credentialStore.withCredential(context, enrolled, () => this.deps.assertOriginal(context, enrolled),
            password => vnc.typePassword(frame.frameSha256, password));
        }
        // Native first-user prompts remain visible; unsupported layouts receive no input or shortcut mutation.
        await new Promise(resolve => setTimeout(resolve, Math.min(1000, Math.max(1, deadline - performance.now()))));
      }
    } finally { endpoint.dispose(); await vnc.close(); this.displays.delete(vnc); }
  }
  async finish(context: CustomerMacDesktopContext): Promise<CustomerMacFirstDesktopCheckpoint> {
    const complete = this.deps;
    if (!('coldRestartOriginal' in complete) || !('checkpoint' in complete)) throw unavailable();
    if (this.busy || this.stopped || this.deps.signal.aborted) throw unavailable(); this.busy = true;
    // One process-local monotonic deadline spans first sign-in, observations and cold boot. Never IPC absolute clocks.
    const deadline = performance.now() + 360000;
    try {
      const enrolled = await this.deps.credentialStore.load(context, () => this.deps.assertContext(context));
      if (!exact(enrolled.binding, context.binding)) throw unavailable();
      await this.status(context, enrolled, deadline); await this.deps.verifyDesktopPayload();
      this.deps.progress('Opening your mini computer');
      const first = await this.reach(context, enrolled, await this.deps.takeDisplayEndpoint(deadline), deadline);
      this.deps.progress('Checking restart');
      const next = await complete.coldRestartOriginal(context, enrolled, deadline);
      const cold = await this.reach(context, enrolled, next, deadline, first.observation.bootSessionUuid);
      const checkpoint: CustomerMacFirstDesktopCheckpoint = { kind: 'aglit-customer-mac-first-desktop-checkpoint-v1', binding: context.binding,
        enrolled, firstBoot: first.observation, coldBoot: cold.observation, firstDesktopFrameSha256: first.frame,
        coldDesktopFrameSha256: cold.frame, observedAtUTC: new Date().toISOString(), runtimeReady: false, modelAccountsCopied: false, distributionEligible: false };
      checkCustomerMacDesktopContract(checkpoint, 'checkpoint'); this.deadlineCheck(deadline); await this.deps.assertOriginal(context, enrolled);
      await complete.checkpoint(checkpoint); this.deadlineCheck(deadline); this.deps.progress('Checking your mini computer'); return Object.freeze(checkpoint);
    } finally { this.busy = false; }
  }
  /** Reopen the same enrolled desktop; never enroll again or rewrite its first-desktop checkpoint. */
  async recover(context: CustomerMacDesktopContext, previousBoot: string, deadline: number) {
    if (this.busy || this.stopped || this.deps.signal.aborted || !Number.isFinite(deadline) || deadline > performance.now() + 360000) throw unavailable();
    this.busy = true;
    try {
      this.deadlineCheck(deadline);
      const enrolled = await this.deps.credentialStore.load(context, () => this.deps.assertContext(context));
      if (!exact(enrolled.binding, context.binding)) throw unavailable();
      this.deps.progress('Opening your mini computer');
      // Only the existing effect-free status challenge may repeat while boot finishes.
      for (;;) {
        try { await this.status(context, enrolled, deadline); break; }
        catch { this.deadlineCheck(deadline); await this.deps.assertOriginal(context, enrolled);
          await new Promise(resolve => setTimeout(resolve, Math.min(1000, Math.max(1, deadline - performance.now())))); }
      }
      const result = await this.reach(context, enrolled, await this.deps.takeDisplayEndpoint(deadline), deadline, previousBoot);
      this.deadlineCheck(deadline); await this.deps.assertOriginal(context, enrolled);
      return result;
    } finally { this.busy = false; }
  }
  /** Native continuation only: observe the unchanged boot and genuine VNC
   * connection without entering a password, rebooting or reenrolling. */
  async continueDesktop(context:CustomerMacDesktopContext,expectedBoot:string,deadline:number){
    if(this.busy||this.stopped||this.deps.signal.aborted)throw unavailable();this.busy=true;
    try{const enrolled=await this.deps.credentialStore.load(context,()=>this.deps.assertContext(context));
      if(!exact(enrolled.binding,context.binding))throw unavailable();
      return await this.reach(context,enrolled,await this.deps.takeDisplayEndpoint(deadline),deadline,undefined,expectedBoot);
    }finally{this.busy=false;}
  }
  async verifyContinuedDesktop(context:CustomerMacDesktopContext,expectedBoot:string){
    const deadline=performance.now()+30000;this.deadlineCheck(deadline);
    const enrolled=await this.deps.credentialStore.load(context,()=>this.deps.assertContext(context));
    const observed=await this.observe(context,enrolled,deadline,true);
    if(observed.bootSessionUuid!==expectedBoot||!this.desktop(observed,context)||observed.secureToken!=='enabled'||observed.volumeOwner!=='yes')throw unavailable();
    await this.deps.assertOriginal(context,enrolled);
  }
  async verifyCurrentDesktop(context: CustomerMacDesktopContext, expectedBoot: string): Promise<void> {
    const deadline = performance.now() + 30000; this.deadlineCheck(deadline);
    const enrolled = await this.deps.credentialStore.load(context, () => this.deps.assertContext(context));
    const observed = await this.observe(context, enrolled, deadline);
    if (observed.bootSessionUuid !== expectedBoot || !this.desktop(observed, context) || observed.secureToken !== 'enabled' || observed.volumeOwner !== 'yes') throw unavailable();
    await this.deps.assertOriginal(context, enrolled); this.deadlineCheck(deadline);
  }
}
