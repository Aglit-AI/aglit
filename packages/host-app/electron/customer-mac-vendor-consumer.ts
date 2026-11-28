import { admitComputerSetupResources } from '../../desktop-app/controller-support/customer-computer-resources';
import type { ComputerSetupResources } from '../../host-setup-shared/src/contracts/customer-computer-resources';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { isDeepStrictEqual } from 'node:util';
import { spawn, type ChildProcess } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { isIP } from 'node:net';
import type { CustomerHostVmLifecycleState } from '../../host-setup-shared/src/contracts/customer-host-vm-lifecycle';
import type { FileStorageManager } from '../../host-setup-shared/src/contracts/customer-host-record-storage';
import { customerVmResourceLimits, parseCustomerVmResources, type CustomerVmResourceState } from '../../host-setup-shared/src/contracts/customer-vm-resources';
import { parseCustomerLocalOsPrincipal, sameLocalOsIdentity, sameLocalOsSession, type CustomerLocalOsPrincipal } from '../../desktop-app/electron/customer-local-os-owner';
import { customerMacVendorImage, customerMacVendorImageForDigest, customerMacVendorReferenceForImage, customerVendorBootstrapGuestPath, customerVendorMarkerPath,
  customerVendorPublisher, vendorDigest, admitCustomerVendorManifest, parseCustomerVendorProvenance,
  type CustomerMacVendorProvenance } from '../../desktop-app/controller-support/customer-mac-vendor-contract';
import { parseFactoryJson, validateCustomerMacFactorySourceValue } from '../../desktop-app/controller-support/customer-mac-factory-contract';
import bootstrapSchema from '../../../scripts/vm/mac/customer-vendor-consumer.schema.json';
import { customerGuestSshOptions, shellQuote } from '../../desktop-app/controller-support/customer-mac-guest-provisioning';
import type { LocalMacGuestOptions } from '../../desktop-app/electron/local-mac-guest';
import { openCustomerVendorConsole } from '../../desktop-app/controller-support/customer-mac-vendor-console';

const namespace = 'customer-mac-vendor-guests-v1';
const uid = () => process.getuid!();
const stamp = (s: fs.Stats) => [s.dev,s.ino,s.uid,s.gid,s.mode,s.nlink,s.size,s.mtimeMs,s.ctimeMs].join(':');
export interface VendorRecord {
  kind: 'customer-mac-vendor-guest-v1'; owner: Readonly<CustomerLocalOsPrincipal>; restoreId: string; vmId: string;
  imageDigest: string; state: 'downloading' | 'bootstrapping' | 'enrolled' | 'interrupted';
  tart: string; tartSha256: string; configurationSha256?: string; bootstrapReceipt?: Record<string, unknown>;
  identitySha256?: string; knownHostsSha256?: string; plistSha256?: string; bootstrapStarted?: true;
}
export interface CustomerMacVendorDependencies {
  storage: Pick<FileStorageManager, 'get' | 'put'>; profile: string; resources: string; signal: AbortSignal;
  developmentCpuChanges?: boolean;
  owner(): Promise<Readonly<CustomerLocalOsPrincipal>>; assertPublisher(): Promise<void>;
  tart(vmId: string, live: () => Promise<void>, signal: AbortSignal, existing?: Pick<VendorRecord, 'tart' | 'tartSha256'>): Promise<string>;
  progress(value: {vmId: string; phase: string; downloadedBytes?: number}): void;
}

/** Owns a new official vendor download, its original private VM and its local
 * enrollment. Stored names are bindings; live launchd/Tart/SSH checks supply authority. */
export class CustomerMacVendorConsumer {
  private readonly root: string;
  private readonly children = new Set<ChildProcess>();
  private cancellation = new AbortController();
  private signal: AbortSignal;
  private active?: VendorRecord;
  private readonly digests = new Map<string, {stamp: string; digest: string}>();
  private readonly admittedEngines = new Set<string>();
  private readonly runtimeVersions = new Map<string,string>();
  private readonly launches = new Map<string,{pid:number;birth:string}>();
  private readonly pendingLaunches = new Set<string>();
  private readonly launchCommands = new Map<string,Promise<unknown>>();
  private readonly shutdowns = new Map<string,Promise<void>>();
  private busy = false;
  private cancelling = false;
  private cancelledRestoreId?: string;
  private closed = false;
  private consoleOpening = false;
  private cpuChange?: Promise<VendorRecord>;
  private suspendModeChange?: Promise<VendorRecord>;
  private schedulingChange?: Promise<VendorRecord>;
  private suspending = false;
  private console?: Awaited<ReturnType<typeof openCustomerVendorConsole>>;
  constructor(private readonly deps: CustomerMacVendorDependencies) {
    this.root = path.join(deps.profile, 'customer-mac-vendor-v1');
    this.signal = AbortSignal.any([deps.signal, this.cancellation.signal]);
  }
  private directory(record: VendorRecord) { return path.join(this.root, record.restoreId); }
  private home(record: VendorRecord) { return path.join(this.directory(record), 'tart'); }
  private vmDirectory(record: VendorRecord) { return path.join(this.home(record), 'vms', record.vmId); }
  private label(record: VendorRecord) { return 'ai.aglit.customer-vendor.' + record.restoreId; }
  private plist(record: VendorRecord) { return path.join(this.directory(record), 'vm.plist'); }
  private domain(record: VendorRecord) { return `gui/${record.owner.uid}/${this.label(record)}`; }
  private environment(record?: VendorRecord): NodeJS.ProcessEnv {
    return { HOME: record ? this.directory(record) : os.homedir(), PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
      LANG: 'en_US.UTF-8', LC_ALL: 'en_US.UTF-8', CI: '1',
      ...(record ? { TART_HOME: this.home(record), TART_NO_AUTO_PRUNE: '1' } : {}) };
  }
  private async privateDirectory(directory: string) {
    await fs.promises.mkdir(directory, {recursive: true, mode: 0o700});
    const s = await fs.promises.lstat(directory);
    if (!s.isDirectory() || s.isSymbolicLink() || s.uid !== uid() || (s.mode & 0o077) ||
        await fs.promises.realpath(directory) !== directory) throw Error('Private mini computer directory required');
  }
  private async bytes(file: string, maximum: number, privateFile = true) {
    const s = await fs.promises.lstat(file);
    if (!s.isFile() || s.isSymbolicLink() || s.nlink !== 1 || (s.uid !== uid() && (privateFile || s.uid !== 0)) ||
        (s.mode & (privateFile ? 0o077 : 0o022)) || s.size < 1 || s.size > maximum ||
        await fs.promises.realpath(file) !== file) throw Error('Original mini computer file required');
    const f = await fs.promises.open(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    let b:Buffer|undefined,returned=false;
    try {
      if (stamp(await f.stat()) !== stamp(s)) throw Error('Mini computer file changed');
      b = await f.readFile();
      if (b.length !== s.size || stamp(await f.stat()) !== stamp(s) || stamp(await fs.promises.lstat(file)) !== stamp(s))
        throw Error('Mini computer file changed');
      returned=true;return b;
    } finally { if(!returned)b?.fill(0);await f.close(); }
  }
  private async digest(file: string, maximum: number) {
    const s = await fs.promises.lstat(file);
    if (!s.isFile() || s.isSymbolicLink() || s.nlink !== 1 || ![0,uid()].includes(s.uid) ||
        (s.mode & 0o022) || s.size < 1 || s.size > maximum || await fs.promises.realpath(file) !== file)
      throw Error('Original signed VM engine required');
    const cached = this.digests.get(file);
    if (cached?.stamp === stamp(s)) return cached.digest;
    const digest = vendorDigest(await this.bytes(file, maximum, false));
    if (stamp(await fs.promises.lstat(file)) !== stamp(s)) throw Error('VM engine changed');
    this.digests.set(file, {stamp: stamp(s), digest}); return digest;
  }
  private async scope(record: VendorRecord, session?: CustomerLocalOsPrincipal) {
    const current = parseCustomerLocalOsPrincipal(await this.deps.owner());
    if (this.closed || this.signal.aborted || !sameLocalOsIdentity(record.owner, current) ||
        (session && !sameLocalOsSession(session, current))) throw Error('Original local Mac owner required');
    await this.deps.assertPublisher();
    const engine=record.tart+':'+record.tartSha256;
    if(!this.admittedEngines.has(engine)){
      const live=async()=>{const owner=await this.deps.owner();if(this.closed||this.signal.aborted||!sameLocalOsIdentity(record.owner,owner))throw Error('Original Mac owner required');await this.deps.assertPublisher();};
      const admitted=await this.deps.tart(record.vmId,live,this.signal,{tart:record.tart,tartSha256:record.tartSha256});
      if(admitted!==record.tart||await this.digest(admitted,128*1024**2)!==record.tartSha256)throw Error('Original official VM engine required');
      this.admittedEngines.add(engine);
    }
    if (await this.digest(record.tart, 128 * 1024 ** 2) !== record.tartSha256)
      throw Error('Original signed VM engine changed');
  }
  private async command(executable: string, args: readonly string[], record?: VendorRecord,
    options: {input?: Buffer; timeout?: number | null; maximum?: number; allowFailure?: boolean; cleanup?: boolean; socketRecovery?: true; downloadProgress?: true} = {}): Promise<{status: number; stdout: Buffer}> {
    if (this.signal.aborted && !options.cleanup) throw Error('Mini computer setup cancelled');
    if(options.downloadProgress&&(!record||executable!==record.tart||!isDeepStrictEqual(args,['pull',customerMacVendorReferenceForImage(customerMacVendorImageForDigest(record.imageDigest))])))
      throw Error('Original vendor download required for progress');
    return new Promise((resolve, reject) => {
      // Tart 2.32.1 percent-encodes spaces in its chdir attempt. Start exec in
      // the real VM directory so its relative control socket remains correct.
      const cwd=record&&(options.socketRecovery||executable===record.tart&&args[0]==='exec')?this.vmDirectory(record):undefined;
      if(options.socketRecovery&&executable!==process.execPath)throw Error('Owned socket recovery executable required');
      const env={...this.environment(record),...(options.socketRecovery?{ELECTRON_RUN_AS_NODE:'1'}:{})};
      const child = spawn(executable, [...args], {cwd,env, stdio: ['pipe','pipe','pipe']});
      this.children.add(child); let output = Buffer.alloc(0); let diagnostics = Buffer.alloc(0); let failed = false; let kill: ReturnType<typeof setTimeout> | undefined;
      let progressOffset=0,lastDownloadPercent=-1;
      const stop = () => { failed = true; if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
        kill ??= setTimeout(() => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); }, 1500); };
      const timer = options.timeout === null ? undefined : setTimeout(stop, options.timeout ?? 30000);
      if(!options.cleanup)this.signal.addEventListener('abort', stop, {once: true});
      child.on('error', () => { failed = true; }); child.stdin.on('error', () => { failed = true; });
      child.stderr.on('data', (chunk: Buffer) => {if(diagnostics.length+chunk.length<=16384)diagnostics=Buffer.concat([diagnostics,chunk]);chunk.fill(0);});
      child.stdout.on('data', (chunk: Buffer) => {
        if (output.length + chunk.length > (options.maximum ?? 65536)) stop();
        else {
          output = Buffer.concat([output, chunk]);
          // The pinned engine's CI logger emits complete integer percentage
          // lines. Forward only those measurements, never arbitrary output.
          if(options.downloadProgress&&record){
            for(let end;(end=output.indexOf(10,progressOffset))!==-1;){
              const line=output.toString('utf8',progressOffset,end);progressOffset=end+1;
              if(!/^(100|[1-9]?[0-9])%\r?$/.test(line))continue;
              const percent=parseInt(line,10);
              if(percent<=lastDownloadPercent)continue;lastDownloadPercent=percent;
              this.deps.progress({vmId:record.vmId,phase:`Downloading macOS disk image… (${percent}%)`});
            }
          }
        }
      });
      child.once('close', status => {
        clearTimeout(timer); if (kill) clearTimeout(kill); this.signal.removeEventListener('abort', stop); this.children.delete(child);
        if(status!==0){
          const phases=['admission','native-admission','machine-identity','private-input','input','input-identity','existing-admin','keychain-preflight','autologin-preflight','pending','resume-preflight','guest-security','credential-rotation','ssh-trust','receipt'];
          for(const line of diagnostics.toString('utf8').split('\n'))try{
            const value=JSON.parse(line);
            if(value?.kind==='aglit-customer-vendor-bootstrap-failed-v1'&&Object.keys(value).sort().join(',')==='kind,nativeStatus,phase,runtimeReady'&&
                phases.includes(value.phase)&&value.runtimeReady===false&&(value.nativeStatus===null||Number.isSafeInteger(value.nativeStatus)))
              console.warn(JSON.stringify(value));
          }catch{/* Only the closed public native failure record may reach logs. */}
        }
        diagnostics.fill(0);
        if (failed || status === null || (!options.allowFailure && status !== 0)) { output.fill(0); reject(Error('Mini computer setup command could not finish', {cause: {command: executable===record?.tart?'tart':executable==='/usr/bin/ssh'?'ssh':'native', status, transportFailed:failed}})); }
        else resolve({status, stdout: output});
      });
      child.stdin.end(options.input);
    });
  }
  private async save(record: VendorRecord) {
    await this.scope(record);
    await this.deps.storage.put(namespace, 'current', record);
    this.active = record;
  }
  async current(): Promise<VendorRecord | undefined> {
    const v = await this.deps.storage.get<VendorRecord>(namespace, 'current');
    if (!v) return undefined;
    const keys = ['kind','owner','restoreId','vmId','imageDigest','state','tart','tartSha256','configurationSha256','bootstrapReceipt','identitySha256','knownHostsSha256','plistSha256','bootstrapStarted'];
    if (Object.keys(v).some(k => !keys.includes(k)) || v.kind !== 'customer-mac-vendor-guest-v1' ||
        !['downloading','bootstrapping','enrolled','interrupted'].includes(v.state) ||
        (v.bootstrapStarted!==undefined&&v.bootstrapStarted!==true) ||
        typeof v.tart !== 'string' || !path.isAbsolute(v.tart) || !/^[a-f0-9]{64}$/.test(v.tartSha256) ||
        ['configurationSha256','identitySha256','knownHostsSha256','plistSha256'].some(k => v[k as keyof VendorRecord] !== undefined && !/^[a-f0-9]{64}$/.test(String(v[k as keyof VendorRecord]))) ||
        !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(v.restoreId) ||
        v.vmId !== 'aglit-' + v.restoreId || !sameLocalOsIdentity(parseCustomerLocalOsPrincipal(v.owner), await this.deps.owner()))
      throw Error('The original mini computer is preserved for its Mac owner');
    customerMacVendorImageForDigest(v.imageDigest);
    if(v.state==='enrolled'){
      validateCustomerMacFactorySourceValue(v.bootstrapReceipt,bootstrapSchema.$defs.receipt); this.provenance(v);
      if(!v.identitySha256||!v.knownHostsSha256||!v.plistSha256)throw Error('Original mini computer enrollment incomplete');
    }
    return await this.recoverLauncherScheduling(await this.recoverSuspendMode(await this.recoverCpuChange(v)));
  }
  async runtimeVersion(record:VendorRecord):Promise<string>{
    const key=record.tart+':'+record.tartSha256,cached=this.runtimeVersions.get(key);if(cached)return cached;await this.scope(record);
    const text=(await this.command(record.tart,['--version'],record)).stdout.toString('utf8');
    const version=/(?:^|\s)(2\.32\.1|2\.41\.1)(?:\s|$)/.exec(text)?.[1];if(!version)throw Error('Reviewed original VM runtime version required');
    this.runtimeVersions.set(key,version);return version;
  }
  /** Resume only an original, stopped VM's native CPU edit. The intent bridges
   * config and controller-record writes without replacing enrollment proofs. */
  private async recoverCpuChange(record: VendorRecord): Promise<VendorRecord> {
    if (this.cpuChange) return this.cpuChange;
    const operation = async () => {
      const intent = await this.deps.storage.get<{ kind: string; vmId: string; recordSha256: string; before: string; cpuCount: number }>(namespace, 'cpu-change');
      if (!intent) return record;
      if (!this.deps.developmentCpuChanges || process.env.NODE_ENV !== 'development') throw Error('Isolated source development required');
      if (Object.keys(intent).sort().join(',') !== 'before,cpuCount,kind,recordSha256,vmId' ||
          intent.kind !== 'customer-vendor-cpu-change-v1' || intent.vmId !== record.vmId || record.state !== 'enrolled' ||
          typeof intent.before !== 'string' || intent.before.length > 90000 || !Number.isSafeInteger(intent.cpuCount))
        throw Error('Original mini computer CPU change required');
      const before = Buffer.from(intent.before, 'base64'), originalHash = vendorDigest(before);
      const original = JSON.parse(before.toString('utf8'));
      const expected = { ...original, cpuCount: intent.cpuCount };
      if (vendorDigest(JSON.stringify({ ...record, configurationSha256: originalHash })) !== intent.recordSha256)
        throw Error('Original mini computer CPU binding changed');
      parseCustomerVmResources({ cpuCount: intent.cpuCount, memoryMiB: original.memorySize / 1048576,
        display: original.display ?? null }, { ...customerVmResourceLimits(os.cpus().length, os.totalmem()),
        cpuMin: original.cpuCountMin, memoryMinMiB: original.memorySizeMin / 1048576 });
      await this.scope(record);
      if (await this.runningPid(record)) throw Error('Shut down this mini computer before changing its CPU');
      if (await this.savedState(record)) throw Error('Resume the saved mini computer before changing its CPU');
      const rows = JSON.parse((await this.command(record.tart, ['list', '--source', 'local', '--format', 'json'], record)).stdout.toString('utf8'));
      if (rows.filter((v: { Name?: string; Running?: boolean }) => v.Name === record.vmId && v.Running === false).length !== 1)
        throw Error('Original stopped mini computer required');
      const file = path.join(this.vmDirectory(record), 'config.json');
      let actual = await this.bytes(file, 65536);
      if (vendorDigest(actual) === originalHash) {
        await this.command(record.tart, ['set', record.vmId, '--cpu', String(intent.cpuCount)], record);
        actual = await this.bytes(file, 65536);
      }
      const configured = JSON.parse(actual.toString('utf8'));
      // Older Tart omits its false displayRefit field during serialization.
      if (original.displayRefit === false && configured.displayRefit === undefined) configured.displayRefit = false;
      if (!isDeepStrictEqual(configured, expected)) throw Error('Mini computer configuration changed during CPU edit');
      await this.scope(record);
      if (await this.runningPid(record)) throw Error('Mini computer started during CPU edit');
      const nextHash = vendorDigest(actual);
      if (![originalHash, nextHash].includes(record.configurationSha256 ?? '') || !actual.equals(await this.bytes(file, 65536)))
        throw Error('Concurrent mini computer edit preserved');
      record.configurationSha256 = nextHash;
      await this.save(record);
      await this.deps.storage.put(namespace, 'cpu-change', null);
      return record;
    };
    const pending = operation(); this.cpuChange = pending;
    try { return await pending; } finally { if (this.cpuChange === pending) this.cpuChange = undefined; }
  }
  /** Native-only stopped-VM operation; never accepts an identity, path or hash. */
  async setCpuCount(cpuCount: number): Promise<void> {
    if (!this.deps.developmentCpuChanges || process.env.NODE_ENV !== 'development') throw Error('Isolated source development required');
    if (this.busy) throw Error('Mini computer setup is busy');
    this.busy = true;
    try {
      const record = await this.current();
      if (!record || record.state !== 'enrolled') throw Error('Original enrolled mini computer required');
      const state = await this.readResources();
      parseCustomerVmResources({ ...state.values, cpuCount }, state.limits);
      if (!state.stopped) throw Error('Shut down this mini computer before changing its CPU');
      if(await this.savedState(record))throw Error('Resume the saved mini computer before changing its CPU');
      if (state.values.cpuCount === cpuCount) return;
      const before = await this.configuration(record);
      await this.deps.storage.put(namespace, 'cpu-change', { kind: 'customer-vendor-cpu-change-v1', vmId: record.vmId,
        recordSha256: vendorDigest(JSON.stringify(record)), before: before.bytes.toString('base64'), cpuCount });
      await this.recoverCpuChange(record);
    } finally { this.busy = false; }
  }
  private async resources() {
    await this.deps.assertPublisher();
    const helper = path.join(this.deps.resources, 'customer-vendor-bootstrap');
    const manifest = parseFactoryJson((await this.bytes(path.join(this.deps.resources, 'customer-vendor-bootstrap.json'), 16384, false)).toString('utf8')) as Record<string, unknown>;
    validateCustomerMacFactorySourceValue(manifest, bootstrapSchema.$defs.nativeManifest);
    const bytes = await this.bytes(helper, 1048576, false);
    if (bytes.length !== manifest.bytes || vendorDigest(bytes) !== manifest.sha256) throw Error('Signed mini computer bootstrap differs');
    await this.command('/usr/bin/codesign', ['--verify','--strict','-R',customerVendorPublisher,helper]);
    return {helper, bytes};
  }
  private async capacity(directory: string, imageDigest:string, preparedBytes = 0) {
    const image=customerMacVendorImageForDigest(imageDigest),helper = path.join(this.deps.resources, 'customer-restore-image');
    await this.command('/usr/bin/codesign', ['--verify','--strict','-R',customerVendorPublisher,helper]);
    const {stdout} = await this.command(helper, ['--important-capacity',directory]);
    if (!/^(?:0|[1-9][0-9]{0,15})\n$/.test(stdout.toString('ascii'))) throw Error('Mac storage capacity unavailable');
    const raw = await fs.promises.statfs(directory, {bigint: true});
    if (raw.bavail * raw.bsize < 10000000000n || Number(stdout.toString('ascii')) <
        Math.max(0, image.compressedBytes - preparedBytes) + image.diskBytes + 10000000000)
      throw Error('More Mac storage is needed to download and prepare this mini computer');
  }
  private async imageHost(imageDigest:string){
    const image=customerMacVendorImageForDigest(imageDigest);if(image.minHostMajor<26)return;
    const text=(await this.command('/usr/bin/sw_vers',['-productVersion'])).stdout.toString('ascii');
    const version=/^([0-9]{1,3})(?:\.[0-9]{1,3}){1,2}\n$/.exec(text);
    if(!version)throw Error('Mini computer macOS compatibility check failed');
    if(Number(version[1])<image.minHostMajor)throw Error('This macOS image requires macOS 26 or later on your Mac');
  }
  private async allocatedDisk(record:VendorRecord,expectedBytes:number){
    const file=path.join(this.vmDirectory(record),'disk.img'),before=await fs.promises.lstat(file),image=customerMacVendorImageForDigest(record.imageDigest);
    if(!before.isFile()||before.isSymbolicLink()||before.nlink!==1||before.uid!==uid()||(before.mode&0o077)||await fs.promises.realpath(file)!==file)throw Error('Original allocated Mac disk required');
    let size=before.size;
    if(image.diskFormat==='asif'){
      // Match the pinned Tart 2.41.1 public logical-capacity query. ASIF's
      // backing file size changes with stored data and is not virtual capacity.
      const plist=(await this.command('/usr/sbin/diskutil',['image','info','--plist',file],record)).stdout;
      const value=JSON.parse((await this.command('/usr/bin/plutil',['-convert','json','-o','-','-'],undefined,{input:plist})).stdout.toString('utf8'));
      const total=value?.['Size Info']?.['Total Bytes'],plain=value?.Size;
      size=total??plain;
      if(total!==undefined&&plain!==undefined&&total!==plain)throw Error('Native Mac disk capacity did not match');
    }
    if(!Number.isSafeInteger(size)||size!==expectedBytes||stamp(before)!==stamp(await fs.promises.lstat(file)))throw Error('Native Mac disk capacity did not match');
  }
  private async launcher(record:VendorRecord) {
    const bytes=await this.bytes(this.plist(record),16384);
    if(vendorDigest(bytes)!==record.plistSha256)throw Error('Original mini computer launcher changed');
    const job=JSON.parse((await this.command('/usr/bin/plutil',['-convert','json','-o','-','-'],undefined,{input:bytes})).stdout.toString('utf8'));
    return{bytes,job};
  }
  private async savedState(record:VendorRecord):Promise<fs.Stats|undefined> {
    const file=path.join(this.vmDirectory(record),'state.vzvmsave');
    try{
      const s=await fs.promises.lstat(file);
      if(!s.isFile()||s.isSymbolicLink()||s.uid!==uid()||s.nlink!==1||s.size<1||
          await fs.promises.realpath(file)!==file)throw Error('Original saved mini computer required');
      return s;
    }catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return;throw error;}
  }
  private async verifySavedState(record:VendorRecord) {
    await this.scope(record);await this.configuration(record);
    const saved=await this.savedState(record),receipt=await this.deps.storage.get<{
      kind:string;vmId:string;configurationSha256:string;stateStamp:string;diskStamp:string;nvramStamp:string;
    }>(namespace,'saved-state');
    const pending=await this.deps.storage.get<{kind:string;recordSha256:string;pid:number;birth:string}>(namespace,'pending-suspension');
    if(pending&&(Object.keys(pending).sort().join(',')!=='birth,kind,pid,recordSha256'||pending.kind!=='customer-vendor-pending-suspension-v1'||pending.recordSha256!==vendorDigest(JSON.stringify(record))||!Number.isSafeInteger(pending.pid)||pending.pid<1||!pending.birth))throw Error('Original pending suspension required');
    const matches=saved&&receipt&&Object.keys(receipt).sort().join(',')==='configurationSha256,diskStamp,kind,nvramStamp,stateStamp,vmId'&&
      receipt.kind==='customer-vendor-saved-state-v1'&&receipt.vmId===record.vmId&&
      receipt.configurationSha256===record.configurationSha256&&stamp(saved)===receipt.stateStamp&&
      stamp(await fs.promises.lstat(path.join(this.vmDirectory(record),'disk.img')))===receipt.diskStamp&&
      stamp(await fs.promises.lstat(path.join(this.vmDirectory(record),'nvram.bin')))===receipt.nvramStamp;
    if(matches){
      // Completion may have committed the receipt and unloaded launchd before
      // clearing its journal. The valid native receipt is already authoritative.
      if(pending)await this.deps.storage.put(namespace,'pending-suspension',null);
      return;
    }
    if(!saved||!pending||record.state!=='enrolled')throw Error('The saved mini computer needs original native verification');
    // A consumed earlier save can leave a stale receipt. Only the exact durable
    // pre-signal intent may replace it after its original native exit settles.
    await this.finishSuspension(record,pending.pid,pending.birth);
    await this.verifySavedState(record);
  }
  async readLifecycle(record?:VendorRecord):Promise<CustomerHostVmLifecycleState> {
    record??=await this.current();if(!record)throw Error('Create your mini computer first');
    await this.scope(record);const {job}=await this.launcher(record);
    const suspendable=Array.isArray(job.ProgramArguments)&&job.ProgramArguments.includes('--suspendable');
    const capability={suspend:suspendable?'supported' as const:'requires-stopped-configuration' as const,
      limitation:suspendable?'virtual-audio-disabled' as const:'suspendable-mode-required' as const};
    if(await this.runningPid(record))return{state:'running',...capability};
    if(await this.savedState(record)){
      try{await this.verifySavedState(record);return{state:'suspended',...capability};}
      catch{return{state:'unavailable',suspend:'unsupported',limitation:'unverified-saved-state'};}
    }
    return{state:'stopped',...capability};
  }
  private manualStopBinding(record:VendorRecord) {
    return {kind:'customer-vendor-manual-stop-v1',uid:record.owner.uid,installationId:record.owner.installationId,
      hostBinding:record.owner.hostBinding,restoreId:record.restoreId,vmId:record.vmId};
  }
  async manuallyStopped(record:VendorRecord):Promise<boolean> {
    await this.scope(record);
    const saved=await this.deps.storage.get<unknown>(namespace,'manual-stop');
    if(saved==null)return false;
    if(!isDeepStrictEqual(saved,this.manualStopBinding(record)))throw Error('Original manual shutdown owner changed');
    const lifecycle=await this.readLifecycle(record);await this.scope(record);
    if(lifecycle.state!=='stopped'&&lifecycle.state!=='running')throw Error('Original manual shutdown state unavailable');
    if(lifecycle.state==='running')return false;
    await this.configuration(record);
    const handles=await this.command('/usr/sbin/lsof',['-t','--',path.join(this.vmDirectory(record),'config.json'),path.join(this.vmDirectory(record),'disk.img')],undefined,{allowFailure:true});
    if(handles.status!==1||handles.stdout.length)throw Error('Original manual shutdown disk custody unavailable');
    await this.scope(record);return true;
  }
  /** A successful full controller start, never a viewer or incidental Tart launch. */
  async completeExplicitStart(record:VendorRecord):Promise<void> {
    await this.scope(record);
    const saved=await this.deps.storage.get<unknown>(namespace,'manual-stop');
    if(saved==null)return;
    if(!isDeepStrictEqual(saved,this.manualStopBinding(record)))throw Error('Original manual shutdown owner changed');
    await this.assertLive(record,await this.deps.owner());
    if(!await this.runningPid(record))throw Error('Original mini computer start unavailable');
    await this.deps.storage.put(namespace,'manual-stop',null);await this.scope(record);
  }
  private async recoverSuspendMode(record:VendorRecord):Promise<VendorRecord> {
    if(this.suspendModeChange)return this.suspendModeChange;
    const operation=async()=>{
      const intent=await this.deps.storage.get<{kind:string;vmId:string;recordSha256:string;before:string}>(namespace,'suspend-mode-change');
      if(!intent)return record;
      if(Object.keys(intent).sort().join(',')!=='before,kind,recordSha256,vmId'||intent.kind!=='customer-vendor-suspend-mode-change-v1'||
          intent.vmId!==record.vmId||record.state!=='enrolled'||typeof intent.before!=='string'||intent.before.length>24000)
        throw Error('Original suspend-mode change required');
      const before=Buffer.from(intent.before,'base64'),originalHash=vendorDigest(before);
      if(vendorDigest(JSON.stringify({...record,plistSha256:originalHash}))!==intent.recordSha256)throw Error('Original suspend-mode binding changed');
      const job=JSON.parse((await this.command('/usr/bin/plutil',['-convert','json','-o','-','-'],undefined,{input:before})).stdout.toString('utf8'));
      const expected={Label:this.label(record),ProgramArguments:[record.tart,'run',record.vmId,'--no-graphics','--no-clipboard','--vnc-experimental',
        `--dir=aglit-bootstrap:${path.join(this.directory(record),'bootstrap')}:ro`],WorkingDirectory:this.vmDirectory(record),EnvironmentVariables:this.environment(record),
        RunAtLoad:true,KeepAlive:false,ProcessType:'Background',Nice:19,StandardOutPath:path.join(this.directory(record),'vm.stdout'),StandardErrorPath:path.join(this.directory(record),'vm.stderr')};
      if(!isDeepStrictEqual(job,expected))throw Error('Original stopped launcher required');
      const changed=(await this.command('/usr/bin/plutil',['-convert','xml1','-o','-','-'],undefined,
        {input:Buffer.from(JSON.stringify({...job,ProgramArguments:[...job.ProgramArguments,'--suspendable']}))})).stdout;
      const actual=await this.bytes(this.plist(record),16384),actualHash=vendorDigest(actual),nextHash=vendorDigest(changed);
      if(![originalHash,nextHash].includes(actualHash))throw Error('Concurrent launcher edit preserved');
      const actualRecord={...record,plistSha256:actualHash};await this.scope(actualRecord);await this.configuration(actualRecord);
      if(await this.runningPid(actualRecord)||await this.savedState(actualRecord))throw Error('Shut down this mini computer before enabling suspension');
      const diskOwner=await this.command('/usr/sbin/lsof',['-t','--',path.join(this.vmDirectory(record),'disk.img'),path.join(this.vmDirectory(record),'config.json'),path.join(this.vmDirectory(record),'nvram.bin')],undefined,{allowFailure:true});
      if(diskOwner.status!==1||diskOwner.stdout.length)throw Error('Wait for the original mini computer disk owner to close');
      const loaded=await this.command('/bin/launchctl',['print',this.domain(record)],undefined,{allowFailure:true});
      if(loaded.status===0){
        if(!loaded.stdout.toString('utf8').includes('path = '+this.plist(record)))throw Error('Original stopped launcher required');
        await this.command('/bin/launchctl',['bootout',this.domain(record)]);
      }
      if(actualHash!==nextHash){
        const temporary=this.plist(record)+'.'+randomUUID();
        await fs.promises.writeFile(temporary,changed,{flag:'wx',mode:0o600});
        if(!actual.equals(await this.bytes(this.plist(record),16384)))throw Error('Concurrent launcher edit preserved');
        await fs.promises.rename(temporary,this.plist(record));
      }
      record.plistSha256=nextHash;await this.save(record);await this.deps.storage.put(namespace,'suspend-mode-change',null);return record;
    };
    const pending=operation();this.suspendModeChange=pending;
    try{return await pending;}finally{if(this.suspendModeChange===pending)this.suspendModeChange=undefined;}
  }
  /** Change scheduling only after the original worker and all VM handles close.
   * The durable before-image recovers a crash between plist and record writes. */
  private async recoverLauncherScheduling(record:VendorRecord,begin=false):Promise<VendorRecord> {
    if(this.schedulingChange)return this.schedulingChange;
    const operation=async()=>{
      let intent=await this.deps.storage.get<{kind:string;vmId:string;recordSha256:string;before:string}>(namespace,'launcher-scheduling-change');
      if(!intent&&!begin)return record;
      for(const key of ['cpu-change','suspend-mode-change','pending-suspension','cancelled-setup'])
        if(await this.deps.storage.get(namespace,key)!=null)throw Error('Finish the original mini computer operation before changing scheduling');
      await this.scope(record);await this.configuration(record);
      if(intent&&(Object.keys(intent).sort().join(',')!=='before,kind,recordSha256,vmId'||intent.kind!=='customer-vendor-launcher-scheduling-change-v1'||
        intent.vmId!==record.vmId||typeof intent.before!=='string'||intent.before.length>24000))throw Error('Original launcher scheduling change required');
      const original=intent?Buffer.from(intent.before,'base64'):(await this.launcher(record)).bytes;
      if(intent&&vendorDigest(JSON.stringify({...record,plistSha256:vendorDigest(original)}))!==intent.recordSha256)throw Error('Original launcher scheduling binding changed');
      const job=JSON.parse((await this.command('/usr/bin/plutil',['-convert','json','-o','-','-'],undefined,{input:original})).stdout.toString('utf8'));
      if(!intent&&job.ProcessType==='Interactive'&&!Object.hasOwn(job,'Nice'))return record;
      const args=[record.tart,'run',record.vmId,...(job.ProgramArguments?.includes('--suspendable')?['--suspendable']:[]),
        '--no-graphics','--no-clipboard','--vnc-experimental',`--dir=aglit-bootstrap:${path.join(this.directory(record),'bootstrap')}:ro`];
      const expected={Label:this.label(record),ProgramArguments:args,WorkingDirectory:this.vmDirectory(record),EnvironmentVariables:this.environment(record),
        RunAtLoad:true,KeepAlive:false,ProcessType:'Background',Nice:19,StandardOutPath:path.join(this.directory(record),'vm.stdout'),StandardErrorPath:path.join(this.directory(record),'vm.stderr')};
      if(!isDeepStrictEqual(job,expected))throw Error('Original customer launcher scheduling required');
      const {Nice:_nice,...retained}=job;
      const changed=(await this.command('/usr/bin/plutil',['-convert','xml1','-o','-','-'],undefined,{input:Buffer.from(JSON.stringify({...retained,ProcessType:'Interactive'}))})).stdout;
      const actual=await this.bytes(this.plist(record),16384),actualHash=vendorDigest(actual),nextHash=vendorDigest(changed);
      if(![vendorDigest(original),nextHash].includes(actualHash))throw Error('Concurrent launcher edit preserved');
      const actualRecord={...record,plistSha256:actualHash};
      const closed=async()=>{
        for(const key of ['cpu-change','suspend-mode-change','pending-suspension','cancelled-setup'])
          if(await this.deps.storage.get(namespace,key)!=null)throw Error('Original mini computer operation changed during scheduling');
        await this.scope(actualRecord);await this.configuration(actualRecord);await this.launcher(actualRecord);
        if(await this.runningPid(actualRecord))throw Error('Wait for the original mini computer to close before changing scheduling');
        if(await this.savedState(actualRecord))await this.verifySavedState(actualRecord);
        const held=await this.command('/usr/sbin/lsof',['-t','--',...['disk.img','config.json','nvram.bin','state.vzvmsave'].map(file=>path.join(this.vmDirectory(record),file))],undefined,{allowFailure:true});
        if(held.status!==1||held.stdout.length)throw Error('Original mini computer files must close before changing scheduling');
      };
      await closed();
      if(!intent){
        intent={kind:'customer-vendor-launcher-scheduling-change-v1',vmId:record.vmId,recordSha256:vendorDigest(JSON.stringify(record)),before:original.toString('base64')};
        await this.deps.storage.put(namespace,'launcher-scheduling-change',intent);
      }
      await closed();
      const loaded=await this.command('/bin/launchctl',['print',this.domain(record)],undefined,{allowFailure:true});
      if(loaded.status===0){
        const text=loaded.stdout.toString('utf8');
        if(!text.includes('path = '+this.plist(record))||/^\s*pid = /m.test(text))throw Error('Original closed launcher required');
        await this.command('/bin/launchctl',['bootout',this.domain(record)]);
      }else if(loaded.status!==113)throw Error('Original launcher closure unavailable');
      await closed();
      if(actualHash!==nextHash){
        const temporary=this.plist(record)+'.'+randomUUID();
        await fs.promises.writeFile(temporary,changed,{flag:'wx',mode:0o600});
        if(!actual.equals(await this.bytes(this.plist(record),16384)))throw Error('Concurrent launcher edit preserved');
        await fs.promises.rename(temporary,this.plist(record));
      }
      record.plistSha256=nextHash;await this.save(record);
      await this.deps.storage.put(namespace,'launcher-scheduling-change',null);return record;
    };
    const pending=operation();this.schedulingChange=pending;
    try{return await pending;}finally{if(this.schedulingChange===pending)this.schedulingChange=undefined;}
  }
  /** Explicit opt-in only. Tart's saveable mode disables virtual audio. This
   * never stops an existing VM or rewrites its disk/configuration/credentials. */
  async prepareSuspendMode():Promise<CustomerHostVmLifecycleState> {
    if(this.busy||this.suspending)throw Error('Mini computer lifecycle operation is in progress');
    this.busy=true;
    try{
      const record=await this.current();if(!record||record.state!=='enrolled')throw Error('Finish original setup first');
      const state=await this.readLifecycle(record);if(state.suspend==='supported')return state;
      if(state.state!=='stopped')throw Error('Shut down this mini computer before enabling suspension');
      const {bytes}=await this.launcher(record);
      await this.deps.storage.put(namespace,'suspend-mode-change',{kind:'customer-vendor-suspend-mode-change-v1',vmId:record.vmId,
        recordSha256:vendorDigest(JSON.stringify(record)),before:bytes.toString('base64')});
      return await this.readLifecycle(await this.recoverSuspendMode(record));
    }finally{this.busy=false;}
  }
  /** Resolves only this owner's admitted Tart occurrence. A successful signal
   * is not success: require exit zero, saved-state custody and closed disk owner. */
  async suspendOriginal(record:VendorRecord):Promise<CustomerHostVmLifecycleState> {
    if(this.busy||this.suspending||this.shutdowns.has(record.restoreId))throw Error('Mini computer lifecycle operation is in progress');
    if(await this.savedState(record)){await this.verifySavedState(record);return await this.readLifecycle(record);}
    this.suspending=true;
    try{
      await this.assertLive(record,await this.deps.owner());
      if((await this.readLifecycle(record)).suspend!=='supported')throw Error('Restart in suspendable mode first; virtual audio will be unavailable');
      if(await this.savedState(record))throw Error('Earlier saved mini computer state is preserved');
      const pid=await this.runningPid(record),occurrence=this.launches.get(record.restoreId);
      if(!pid||!occurrence||occurrence.pid!==pid)throw Error('Original running mini computer occurrence required');
      await this.console?.close();this.console=undefined;
      const capacity=await fs.promises.statfs(this.vmDirectory(record)),configuration=await this.configuration(record);
      if(capacity.bavail*capacity.bsize<configuration.value.memorySize+2*1024**3)throw Error('More storage is needed to save the mini computer');
      this.deps.progress({vmId:record.vmId,phase:'Saving your mini computer…'});
      // Tart consumes the prior snapshot on resume. Retire its receipt only
      // after proving this original running occurrence has no saved state, so
      // an interrupted new save recovers from its own durable intent.
      if(await this.savedState(record)||await this.runningPid(record)!==pid)throw Error('Original running mini computer changed before suspension');
      await this.deps.storage.put(namespace,'saved-state',null);
      await this.deps.storage.put(namespace,'pending-suspension',{kind:'customer-vendor-pending-suspension-v1',recordSha256:vendorDigest(JSON.stringify(record)),pid,birth:occurrence.birth});
      await this.command(record.tart,['suspend',record.vmId],record);
      await this.finishSuspension(record,pid,occurrence.birth);
      return await this.readLifecycle(record);
    }finally{this.suspending=false;}
  }
  private async finishSuspension(record:VendorRecord,pid:number,birth:string) {
      for(;;){
        this.signal.throwIfAborted();await this.scope(record);await this.configuration(record);await this.launcher(record);
        const job=await this.command('/bin/launchctl',['print',this.domain(record)],undefined,{allowFailure:true});
        const text=job.stdout.toString('utf8');
        if(job.status!==0||!text.includes('path = '+this.plist(record)))throw Error('Original suspension launcher changed');
        const pids=[...text.matchAll(/^\s*pid = ([1-9][0-9]*)\s*$/gm)];
        if(pids.length>1||pids.length===1&&Number(pids[0][1])!==pid)throw Error('Original suspension process changed');
        const process=await this.command('/bin/ps',['-p',String(pid),'-o','lstart=','-o','stat='],undefined,{allowFailure:true});
        if(process.status===0){
          const row=process.stdout.toString('ascii').trim();
          if(!row.startsWith(birth+' ')&&!row.startsWith(birth+'\t'))throw Error('Original suspension process occurrence changed');
          await new Promise(resolve=>setTimeout(resolve,250));continue;
        }
        if(process.status!==1||process.stdout.length)throw Error('Original suspension process status unavailable');
        if(pids.length){await new Promise(resolve=>setTimeout(resolve,250));continue;}
        if(!/^\s*last exit code = 0\s*$/m.test(text))throw Error('Native mini computer suspension did not complete');
        const held=await this.command('/usr/sbin/lsof',['-t','--',path.join(this.vmDirectory(record),'disk.img'),path.join(this.vmDirectory(record),'config.json'),path.join(this.vmDirectory(record),'nvram.bin'),path.join(this.vmDirectory(record),'state.vzvmsave')],undefined,{allowFailure:true});
        if(held.status===1&&!held.stdout.length)break;
        // With multiple paths lsof can report one unmatched path (status 1)
        // while another still has holders. Both statuses mean wait for closure.
        if(![0,1].includes(held.status)||!/^([1-9][0-9]*\n)+$/.test(held.stdout.toString('ascii')))throw Error('Mini computer disk ownership is unavailable');
        await new Promise(resolve=>setTimeout(resolve,250));
      }
      if(!await this.savedState(record))throw Error('Native mini computer saved state is unavailable');
      const savedFile=path.join(this.vmDirectory(record),'state.vzvmsave'),savedHandle=await fs.promises.open(savedFile,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
      try{
        const before=await this.savedState(record);
        if(!before||stamp(before)!==stamp(await savedHandle.stat()))throw Error('Original saved mini computer changed');
        await savedHandle.chmod(0o600);
        if(stamp(await savedHandle.stat())!==stamp((await this.savedState(record))!))throw Error('Original saved mini computer changed');
      }finally{await savedHandle.close();}
      const saved=await this.savedState(record);if(!saved)throw Error('Original saved mini computer required');
      await this.deps.storage.put(namespace,'saved-state',{kind:'customer-vendor-saved-state-v1',vmId:record.vmId,
        configurationSha256:record.configurationSha256,stateStamp:stamp(saved),
        diskStamp:stamp(await fs.promises.lstat(path.join(this.vmDirectory(record),'disk.img'))),
        nvramStamp:stamp(await fs.promises.lstat(path.join(this.vmDirectory(record),'nvram.bin')))});
      this.launches.delete(record.restoreId);this.pendingLaunches.delete(record.restoreId);
      const unloaded=await this.command('/bin/launchctl',['bootout',this.domain(record)],undefined,{allowFailure:true});
      if(unloaded.status!==0)throw Error('Saved mini computer launcher could not unload');
      await this.deps.storage.put(namespace,'pending-suspension',null);
  }
  async resumeOriginal(record:VendorRecord):Promise<CustomerHostVmLifecycleState> {
    if(this.busy||this.suspending)throw Error('Mini computer lifecycle operation is in progress');
    this.busy=true;
    try{
      await this.scope(record);
      if(await this.savedState(record))await this.verifySavedState(record);
      await this.launch(record);await this.assertLive(record,await this.deps.owner());return await this.readLifecycle(record);
    }finally{this.busy=false;}
  }
  private async rawCapacity(directory: string) {
    const v = await fs.promises.statfs(directory,{bigint:true});
    if(v.bavail*v.bsize<10000000000n)throw Error('More Mac storage is needed to continue setup');
  }
  private async preparedDownloadBytes(record: VendorRecord): Promise<number> {
    // Tart 2.32.1 resumes this exact reference in its deterministic private temp directory.
    // Allocated bytes reduce only the download allowance; the VM and reserve budgets stay intact.
    const image=customerMacVendorImageForDigest(record.imageDigest),reference=customerMacVendorReferenceForImage(image);
    const key=createHash('md5').update(reference).digest('hex');
    for(const directory of [path.join(this.home(record),'cache','OCIs',...image.repository.split('/'),'sha256:'+image.digest),path.join(this.home(record),'tmp',key)]){
      const file=path.join(directory,'disk.img');let stat:fs.Stats;
      try{stat=await fs.promises.lstat(file);}catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')continue;throw error;}
      if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1||stat.uid!==uid()||(stat.mode&0o022)||stat.size!==image.diskFileBytes||await fs.promises.realpath(file)!==file)
        throw Error('Original partial vendor download required');
      return Math.min(image.compressedBytes,stat.blocks*512);
    }
    return 0;
  }
  private async download(record: VendorRecord) {
    let capacityFailure: unknown; let checking=false;
    const watch=setInterval(()=>{
      if(checking)return;checking=true;
      void this.rawCapacity(this.directory(record)).catch(error=>{capacityFailure=error;for(const child of this.children)if(child.spawnfile===record.tart&&child.spawnargs[1]==='pull')child.kill('SIGTERM');}).finally(()=>{checking=false;});
    },2000);
    try{await this.command(record.tart,['pull',customerMacVendorReferenceForImage(customerMacVendorImageForDigest(record.imageDigest))],record,{timeout:null,maximum:4*1024**2,downloadProgress:true});if(capacityFailure)throw capacityFailure;}
    catch(error){if(capacityFailure)throw capacityFailure;if(this.signal.aborted)throw error;throw Error('The macOS download was interrupted. Retry setup to resume.');}
    finally{clearInterval(watch);}
  }
  private async configuration(record: VendorRecord) {
    const b = await this.bytes(path.join(this.vmDirectory(record), 'config.json'), 65536);
    if (record.configurationSha256 && vendorDigest(b) !== record.configurationSha256) throw Error('Original mini computer configuration changed');
    const v = JSON.parse(b.toString('utf8')),image=customerMacVendorImageForDigest(record.imageDigest);
    if (v.os !== 'darwin' || v.arch !== 'arm64' || (v.diskFormat ?? 'raw') !== image.diskFormat ||
        !/^[0-9a-f]{2}(:[0-9a-f]{2}){5}$/.test(v.macAddress) || (parseInt(v.macAddress.slice(0,2),16) & 3) !== 2 ||
        typeof v.ecid !== 'string' || !Number.isSafeInteger(v.cpuCountMin) || v.cpuCountMin<1 ||
        !Number.isSafeInteger(v.memorySizeMin) || v.memorySizeMin<1048576 ||
        !Number.isSafeInteger(v.cpuCount) || !Number.isSafeInteger(v.memorySize)) throw Error('Fresh vendor Mac configuration required');
    return {bytes: b, value: v};
  }
  private async runningPid(record: VendorRecord, starting = false): Promise<number | undefined> {
    await this.scope(record);
    if (!record.plistSha256 || vendorDigest(await this.bytes(this.plist(record), 16384)) !== record.plistSha256)
      throw Error('Original mini computer launcher changed');
    const result = await this.command('/bin/launchctl', ['print',this.domain(record)], undefined, {allowFailure: true});
    if (result.status !== 0) return undefined;
    const text = result.stdout.toString('utf8');
    if (!text.includes('path = ' + this.plist(record))) throw Error('Original mini computer launcher differs');
    const pids = [...text.matchAll(/^\s*pid = ([1-9][0-9]*)\s*$/gm)];
    if (pids.length === 0) return undefined;
    if (pids.length !== 1) throw Error('Original mini computer process unavailable');
    const pid = Number(pids[0][1]);
    const process = await this.command('/bin/ps', ['-p',String(pid),'-o','comm=']);
    if (process.stdout.toString('utf8').trim() !== record.tart) {
      // A newly bootstrapped launch job can still be in xpcproxy. Waiting never
      // admits that process: only the exact signed Tart executable may proceed.
      if(starting)return undefined;throw Error('Original signed mini computer process differs');
    }
    const held = await this.command('/usr/sbin/lsof', ['-t','-a','-p',String(pid),'--',path.join(this.vmDirectory(record),'config.json')],undefined,{allowFailure:true});
    if (held.stdout.toString('utf8').trim() !== String(pid)) {if(starting)return undefined;throw Error('Original mini computer config owner differs');}
    await this.configuration(record);
    const birth=(await this.command('/bin/ps',['-p',String(pid),'-o','lstart='])).stdout.toString('ascii').trim();
    if(!birth)throw Error('Original VM process occurrence unavailable');
    const previous=this.launches.get(record.restoreId);
    if(previous&&(previous.pid!==pid||previous.birth!==birth))throw Error('Original VM process occurrence changed');
    this.launches.set(record.restoreId,{pid,birth});return pid;
  }
  private async removeStaleControlSocket(record:VendorRecord){
    await this.scope(record);await this.configuration(record);
    // The signed Tart version percent-encodes its unlink path too. A short
    // relative probe avoids both that bug and the Unix socket path-length limit.
    // Never unlink a live listener or an uncertain/unowned filesystem object.
    const source=String.raw`
const fs=require('node:fs'),net=require('node:net'),name='control.sock';
let before;try{before=fs.lstatSync(name)}catch(error){if(error.code==='ENOENT')process.exit(0);throw error}
const same=s=>s.isSocket()&&s.uid===process.getuid()&&s.nlink===1&&(s.mode&0o022)===0&&s.dev===before.dev&&s.ino===before.ino&&s.ctimeMs===before.ctimeMs;
if(!same(before))process.exit(1);
const socket=net.createConnection({path:name});let closed=false;
const done=code=>{if(closed)return;closed=true;clearTimeout(timer);socket.destroy();process.exitCode=code};
const timer=setTimeout(()=>done(2),1500);
socket.once('connect',()=>done(3));
socket.once('error',error=>{if(error.code!=='ECONNREFUSED'){done(2);return}try{if(!same(fs.lstatSync(name))){done(1);return}fs.unlinkSync(name);done(0)}catch{done(1)}});
`;
    await this.command(process.execPath,['-e',source],record,{timeout:5000,maximum:4096,socketRecovery:true});
    await this.scope(record);await this.configuration(record);
  }
  private async startupStopped(record: VendorRecord): Promise<never> {
    await this.scope(record);
    let diagnostics: Buffer | undefined;
    try {
      diagnostics = await this.bytes(path.join(this.directory(record), 'vm.stderr'), 1048576, false);
      if (diagnostics.includes('The number of VMs exceeds the system limit'))
        throw Error('macOS cannot start another mini computer while its virtual machine limit is reached. Shut down another mini computer, then retry.');
    } finally { diagnostics?.fill(0); }
    throw Error('The mini computer stopped during startup; retry its preserved setup');
  }
  private async launch(record: VendorRecord) {
    if(this.shutdowns.has(record.restoreId))throw Error('Wait for the original mini computer shutdown');
    if(this.suspending)throw Error('Mini computer suspension is still settling');
    if (await this.runningPid(record)) return;
    if(await this.savedState(record))await this.verifySavedState(record);
    else if(record.state==='enrolled'&&!(await this.launcher(record)).job.ProgramArguments.includes('--suspendable')){
      const {bytes}=await this.launcher(record);
      await this.deps.storage.put(namespace,'suspend-mode-change',{kind:'customer-vendor-suspend-mode-change-v1',vmId:record.vmId,recordSha256:vendorDigest(JSON.stringify(record)),before:bytes.toString('base64')});
      await this.recoverSuspendMode(record);
    }
    await this.recoverLauncherScheduling(record,true);
    await this.scope(record);
    this.launches.delete(record.restoreId);
    const metadata = JSON.parse((await this.command(record.tart,['list','--source','local','--format','json'],record)).stdout.toString('utf8'));
    const rows = metadata.filter((x: {Name?: unknown}) => x.Name === record.vmId);
    if (rows.length !== 1 || rows[0].Running !== false) throw Error('Original mini computer has another owner');
    await this.removeStaleControlSocket(record);
    const loaded = await this.command('/bin/launchctl', ['print',this.domain(record)], undefined, {allowFailure:true});
    if(this.shutdowns.has(record.restoreId))throw Error('Wait for the original mini computer shutdown');
    this.pendingLaunches.add(record.restoreId);
    const start=loaded.status===0?this.command('/bin/launchctl',['kickstart',this.domain(record)]):
      this.command('/bin/launchctl',['bootstrap',`gui/${record.owner.uid}`,this.plist(record)]);
    this.launchCommands.set(record.restoreId,start);
    try{await start;}finally{this.launchCommands.delete(record.restoreId);}
    for (let attempt=0;attempt<60;attempt++) {
      await this.scope(record); if (await this.runningPid(record,true)) return;
      await new Promise(resolve=>setTimeout(resolve,500));
    }
    await this.startupStopped(record);
  }
  private async exec(record: VendorRecord, args: string[], input?: Buffer, timeout: number | null = null) {
    await this.scope(record);
    if (!await this.runningPid(record)) throw Error('The original mini computer is stopped');
    const result = await this.command(record.tart,['exec',...(input?['-i']:[]),record.vmId,...args],record,{input,timeout});
    await this.scope(record); return result.stdout;
  }
  async create(resources?: ComputerSetupResources): Promise<{vmId:string;restoreId:string}> {
    if (this.busy||this.cancelling) throw Error('Continue your existing mini computer setup');
    if(this.closed||this.deps.signal.aborted)throw Error('Mini computer setup is closed');
    if(this.cancellation.signal.aborted){
      if(this.children.size)throw Error('Previous mini computer setup is still stopping');
      this.cancellation=new AbortController();this.signal=AbortSignal.any([this.deps.signal,this.cancellation.signal]);
    }
    let record=await this.current();
    const resume=Boolean(record&&['interrupted','bootstrapping'].includes(record.state)&&record.configurationSha256&&record.plistSha256&&!record.bootstrapReceipt&&!record.identitySha256&&!record.knownHostsSha256);
    if(record&&!resume){
      // Cancellation revokes scope before the failure handler can persist
      // "interrupted". Resume that original download only while no VM exists.
      if(!['interrupted','downloading'].includes(record.state)||record.configurationSha256||record.bootstrapReceipt||record.identitySha256||record.knownHostsSha256||record.plistSha256||record.bootstrapStarted)
        throw Error('Your existing mini computer is preserved; continue its original setup');
      try{await fs.promises.lstat(this.vmDirectory(record));throw Error('Your existing mini computer is preserved; continue its original setup');}
      catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
      await this.scope(record);
    }
    this.busy=true;this.cancelledRestoreId=undefined;
    try {
      // Invalidate completed cancellation before any retry can start native work.
      await this.deps.storage.put(namespace,'cancelled-setup',null);
      const owner = parseCustomerLocalOsPrincipal(await this.deps.owner()); const material = await this.resources();
      if(resume&&record){
        await this.scope(record);await this.configuration(record);await this.rawCapacity(this.root);
        const staged=path.join(this.directory(record),'bootstrap/customer-vendor-bootstrap');
        const previous=await this.bytes(staged,1048576,false);
        await this.command('/usr/bin/codesign',['--verify','--strict','-R',customerVendorPublisher+' and identifier "ai.aglit.customer.vendor-bootstrap-v1"',staged]);
        await this.bytes(path.join(this.directory(record),'identity'),16384);
        record.owner=owner;record.state='bootstrapping';await this.save(record);
        await this.repairControlDirectory(record);await this.repairPreBootstrapCpu(record);
        if(record.bootstrapStarted||vendorDigest(previous)!==vendorDigest(material.bytes)){
          this.deps.progress({vmId:record.vmId,phase:'Starting your mini computer…'});
          await this.launch(record);await this.waitForVendorSession(record);await this.prepareBootstrapRetry(record,previous,material.bytes);
        }
        return await this.bootstrap(record,owner);
      }
      await this.imageHost(record?.imageDigest??customerMacVendorImage.digest);
      await this.privateDirectory(this.root); await this.capacity(this.root,record?.imageDigest??customerMacVendorImage.digest,record?await this.preparedDownloadBytes(record):0);
      const restoreId=record?.restoreId??randomUUID(), vmId='aglit-'+restoreId;
      const live=async()=>{const now=await this.deps.owner();if(!sameLocalOsSession(now,owner)||this.signal.aborted)throw Error('Original setup owner required');await this.deps.assertPublisher();};
      const tart=record?.tart??await this.deps.tart(vmId,live,this.signal);
      record=record??{kind:'customer-mac-vendor-guest-v1',owner,restoreId,vmId,imageDigest:customerMacVendorImage.digest,state:'downloading',tart,
        tartSha256:await this.digest(tart,128*1024**2)};
      record.owner=owner;record.state='downloading';
      await this.privateDirectory(this.directory(record)); await this.privateDirectory(this.home(record));
      await this.save(record); this.deps.progress({vmId,phase:'Downloading macOS disk image…'});
      await this.download(record);
      const image=customerMacVendorImageForDigest(record.imageDigest),reference=customerMacVendorReferenceForImage(image);
      const cache=path.join(this.home(record),'cache','OCIs',...image.repository.split('/'),'sha256:'+image.digest);
      admitCustomerVendorManifest(await this.bytes(path.join(cache,'manifest.json'),65536,false),image.digest);
      await this.scope(record); await this.capacity(this.root,image.digest,image.compressedBytes);
      await this.command(tart,['clone',reference,vmId],record,{timeout:null,maximum:1048576});
      for(const leaf of ['config.json','disk.img','nvram.bin'])await fs.promises.chmod(path.join(this.vmDirectory(record),leaf),0o600);
      const initial=await this.configuration(record), minimumCpu=Number(initial.value.cpuCountMin), minimumMemory=Number(initial.value.memorySizeMin);
      const allocation=resources===undefined?undefined:await admitComputerSetupResources(this.deps.profile,resources);
      if(allocation&&(allocation.cpuCount<minimumCpu||allocation.memoryMiB*1048576<minimumMemory||allocation.diskGB*1000000000<image.diskBytes))throw Error('The macOS image needs more resources');
      await this.command(tart,['set',vmId,'--random-mac','--random-serial','--cpu',String(allocation?.cpuCount??Math.max(4,minimumCpu)),
        '--memory',String(allocation?.memoryMiB??Math.max(4096,Math.ceil(minimumMemory/1048576))),...(allocation?['--disk-size',String(allocation.diskGB)]:[])],record);
      await fs.promises.chmod(path.join(this.vmDirectory(record),'config.json'),0o600);
      const configured=await this.configuration(record);
      if(allocation){
       if(configured.value.cpuCount!==allocation.cpuCount||configured.value.memorySize!==allocation.memoryMiB*1048576)throw Error('Native Mac resource allocation did not match');
       await this.allocatedDisk(record,allocation.diskGB*1000000000);}
      if(initial.value.ecid===configured.value.ecid||initial.value.macAddress===configured.value.macAddress)throw Error('Fresh mini computer identity required');
      record.configurationSha256=vendorDigest(configured.bytes); record.state='bootstrapping';
      const publicDirectory=path.join(this.directory(record),'bootstrap');await this.privateDirectory(publicDirectory);
      await fs.promises.writeFile(path.join(publicDirectory,'customer-vendor-bootstrap'),material.bytes,{flag:'wx',mode:0o755});
      await this.command('/usr/bin/ssh-keygen',['-q','-t','ed25519','-N','','-C','', '-f',path.join(this.directory(record),'identity')]);
      const job={Label:this.label(record),ProgramArguments:[tart,'run',vmId,'--suspendable','--no-graphics','--no-clipboard','--vnc-experimental',`--dir=aglit-bootstrap:${publicDirectory}:ro`],
        WorkingDirectory:this.vmDirectory(record),EnvironmentVariables:this.environment(record),RunAtLoad:true,KeepAlive:false,ProcessType:'Interactive',
        StandardOutPath:path.join(this.directory(record),'vm.stdout'),StandardErrorPath:path.join(this.directory(record),'vm.stderr')};
      for(const leaf of ['vm.stdout','vm.stderr'])await fs.promises.writeFile(path.join(this.directory(record),leaf),'',{flag:'wx',mode:0o600});
      const plist=(await this.command('/usr/bin/plutil',['-convert','xml1','-o','-','-'],undefined,{input:Buffer.from(JSON.stringify(job))})).stdout;
      await fs.promises.writeFile(this.plist(record),plist,{flag:'wx',mode:0o600});record.plistSha256=vendorDigest(plist);await this.save(record);
      return await this.bootstrap(record,owner);
    }catch(error){if(record){record.state='interrupted';await this.save(record).catch(()=>undefined);}throw error;}
    finally{this.busy=false;}
  }
  private async repairControlDirectory(record:VendorRecord){
    const original=await this.bytes(this.plist(record),16384);
    if(vendorDigest(original)!==record.plistSha256)throw Error('Original pre-bootstrap launcher required');
    const job=JSON.parse((await this.command('/usr/bin/plutil',['-convert','json','-o','-','-'],undefined,{input:original})).stdout.toString('utf8'));
    const legacyArguments=[record.tart,'run',record.vmId,'--no-graphics','--no-clipboard','--vnc-experimental',`--dir=aglit-bootstrap:${path.join(this.directory(record),'bootstrap')}:ro`];
    const saveArguments=[...legacyArguments.slice(0,3),'--suspendable',...legacyArguments.slice(3)];
    const expected={Label:this.label(record),ProgramArguments:isDeepStrictEqual(job.ProgramArguments,saveArguments)?saveArguments:legacyArguments,EnvironmentVariables:this.environment(record),RunAtLoad:true,KeepAlive:false,...(job.ProcessType==='Interactive'?{ProcessType:'Interactive'}:{ProcessType:'Background',Nice:19}),StandardOutPath:path.join(this.directory(record),'vm.stdout'),StandardErrorPath:path.join(this.directory(record),'vm.stderr')};
    if(job.WorkingDirectory===this.vmDirectory(record)){
      if(!isDeepStrictEqual(job,{...expected,WorkingDirectory:this.vmDirectory(record)}))throw Error('Original pre-bootstrap launcher differs');
      return;
    }
    if(!isDeepStrictEqual(job,expected))throw Error('Original pre-bootstrap launcher differs');
    await this.runningPid(record);await this.stopOriginal(record);
    const changed=(await this.command('/usr/bin/plutil',['-convert','xml1','-o','-','-'],undefined,{input:Buffer.from(JSON.stringify({...job,WorkingDirectory:this.vmDirectory(record)}))})).stdout;
    const temporary=this.plist(record)+'.'+randomUUID();
    await fs.promises.writeFile(temporary,changed,{flag:'wx',mode:0o600});
    if(vendorDigest(await this.bytes(this.plist(record),16384))!==record.plistSha256)throw Error('Original launcher changed during repair');
    await fs.promises.rename(temporary,this.plist(record));record.plistSha256=vendorDigest(changed);await this.save(record);
  }
  private async repairPreBootstrapCpu(record:VendorRecord){
    const before=await this.configuration(record);
    // Tart itself uses at least four CPUs to avoid macOS guest freezes. Older
    // development setups used two; retain their disk and identity on retry.
    if(before.value.cpuCount>=4)return;
    if(record.bootstrapReceipt||record.identitySha256||record.knownHostsSha256)throw Error('Existing enrolled mini computer is preserved');
    await this.stopOriginal(record);await this.scope(record);await this.configuration(record);
    await this.command(record.tart,['set',record.vmId,'--cpu','4'],record);
    const file=path.join(this.vmDirectory(record),'config.json'),bytes=await this.bytes(file,65536);
    const after=JSON.parse(bytes.toString('utf8'));
    if(!isDeepStrictEqual(after,{...before.value,cpuCount:4}))throw Error('Original mini computer configuration changed during CPU repair');
    record.configurationSha256=vendorDigest(bytes);await this.save(record);
  }
  private async prepareBootstrapRetry(record:VendorRecord,previous:Buffer,replacement:Buffer){
    await this.scope(record);await this.configuration(record);
    // A native pending marker precedes every credential/security mutation in
    // this signed protocol. Never remove one or infer safety from a failed UI.
    // A signed replacement alone may resume a matching pending request, after
    // its native lock and matching credential checks; it cannot replay a receipt.
    const target=customerVendorBootstrapGuestPath,backup=target+'.pre-bootstrap-'+randomUUID();
    // Resolve the official vendor account through native directory services; never
    // bind a public bootstrap program to a developer's full profile path.
    const program=`set -eu; guest_home_record="$(/usr/bin/dscl . -read /Users/admin NFSHomeDirectory)"; test "$guest_home_record" = 'NFSHomeDirectory: /Users/admin'; guest_home="\${guest_home_record#NFSHomeDirectory: }"; test ! -e /private/var/db/aglit-customer-vendor/receipt.json; test ! -L /private/var/db/aglit-customer-vendor/receipt.json; test ! -e "$guest_home/Library/Application Support/Aglit Customer Guest"; if /usr/bin/pgrep -f '^/usr/local/libexec/aglit-customer/customer-vendor-bootstrap --bootstrap$' >/dev/null; then exit 1; fi; if test -e ${shellQuote(target)}; then test -f ${shellQuote(target)}; test ! -L ${shellQuote(target)}; test "$(/usr/bin/shasum -a 256 ${shellQuote(target)} | /usr/bin/cut -d ' ' -f 1)" = ${shellQuote(vendorDigest(previous))}; /usr/bin/codesign --verify --strict -R ${shellQuote(customerVendorPublisher+' and identifier "ai.aglit.customer.vendor-bootstrap-v1"')} ${shellQuote(target)}; test ! -e ${shellQuote(backup)}; /bin/mv ${shellQuote(target)} ${shellQuote(backup)}; fi; /bin/sync; printf 'pre-bootstrap-only'`;
    const result=await this.exec(record,['/usr/bin/sudo','-n','/bin/sh','-c',program]);
    if(result.toString('ascii')!=='pre-bootstrap-only')throw Error('Your existing mini computer is preserved; continue its original setup');
    const staged=path.join(this.directory(record),'bootstrap/customer-vendor-bootstrap');
    if(vendorDigest(await this.bytes(staged,1048576,false))!==vendorDigest(previous))throw Error('Original staged bootstrap changed');
    if(vendorDigest(previous)!==vendorDigest(replacement)){
      const temporary=staged+'.'+randomUUID();await fs.promises.writeFile(temporary,replacement,{flag:'wx',mode:0o755});
      await fs.promises.rename(staged,staged+'.pre-bootstrap-'+randomUUID());await fs.promises.rename(temporary,staged);
    }
    // Flush the retired guest copy and reopen the read-only share after host
    // replacement. Retry must execute the admitted bytes, including after a
    // previous abrupt shutdown or a cached shared-file entry.
    await this.stopOriginal(record);
    delete record.bootstrapStarted;await this.save(record);
  }
  private async waitForVendorSession(record:VendorRecord):Promise<string>{
      let identity='';
      // Tart may close an early RPC without output while the guest starts.
      // Admit the actual serial, not merely a zero client exit. Reuse its
      // connection retry budget rather than repeatedly killing short probes.
      while(!this.signal.aborted){
        try{
          identity=(await this.exec(record,['/usr/sbin/ioreg','-rd1','-c','IOPlatformExpertDevice'],undefined,15000)).toString('utf8');
          if(/"IOPlatformSerialNumber"\s*=\s*"([A-Za-z0-9]{8,32})"/.test(identity))break;
        }catch{if(this.signal.aborted)throw Error('Setup cancelled');}
        if(!await this.runningPid(record))await this.startupStopped(record);
        await new Promise(resolve=>setTimeout(resolve,1000));
      }
      const serial=/"IOPlatformSerialNumber"\s*=\s*"([A-Za-z0-9]{8,32})"/.exec(identity)?.[1];
      if(!serial)throw Error('The vendor guest agent did not start');
      if((await this.exec(record,['/usr/bin/id','-u'])).toString('ascii').trim()!=='501')throw Error('Official vendor admin session required');
      await this.exec(record,['/usr/bin/sudo','-n','/usr/bin/true']);
      return serial;
  }
  private async bootstrap(record:VendorRecord,owner:Readonly<CustomerLocalOsPrincipal>){
      const {vmId,restoreId}=record;const configured=await this.configuration(record);
      const hostPublicKey=(await this.command('/usr/bin/ssh-keygen',['-y','-f',path.join(this.directory(record),'identity')])).stdout.toString('utf8').trim();
      this.deps.progress({vmId,phase:'Starting your mini computer…'});await this.launch(record);
      const serial=await this.waitForVendorSession(record);
      this.deps.progress({vmId,phase:'Securing your mini computer…'});
      const request={kind:'aglit-customer-vendor-bootstrap-input-v1',installationId:owner.installationId,hostBinding:owner.hostBinding,
        vmId,imageDigest:record.imageDigest,expectedMac:configured.value.macAddress,expectedSerial:serial,hostPublicKey,
        password:randomBytes(32).toString('base64url')};
      validateCustomerMacFactorySourceValue(request,bootstrapSchema);
      const stagedSha256=vendorDigest(await this.bytes(path.join(this.directory(record),'bootstrap/customer-vendor-bootstrap'),1048576,false));
      const payload=Buffer.from(JSON.stringify(request));let receiptBytes:Buffer;
      try{
        record.bootstrapStarted=true;await this.save(record);
        const install=`set -eu; umask 077; /usr/bin/install -d -m 755 /usr/local/libexec/aglit-customer; test ! -e ${shellQuote(customerVendorBootstrapGuestPath)}; /usr/bin/install -m 755 '/Volumes/My Shared Files/aglit-bootstrap/customer-vendor-bootstrap' ${shellQuote(customerVendorBootstrapGuestPath)}; /usr/bin/codesign --verify --strict -R ${shellQuote(customerVendorPublisher)} ${shellQuote(customerVendorBootstrapGuestPath)}; test "$(/usr/bin/shasum -a 256 ${shellQuote(customerVendorBootstrapGuestPath)} | /usr/bin/cut -d ' ' -f 1)" = ${shellQuote(stagedSha256)}; /bin/sync; exec ${shellQuote(customerVendorBootstrapGuestPath)} --bootstrap`;
        receiptBytes=await this.exec(record,['/usr/bin/sudo','-n','/bin/sh','-c',install],payload);
      }finally{payload.fill(0);request.password='';}
      const receipt=parseFactoryJson(receiptBytes.toString('utf8')) as Record<string,unknown>;
      validateCustomerMacFactorySourceValue(receipt,bootstrapSchema.$defs.receipt);
      for(const key of ['installationId','hostBinding','vmId','imageDigest','expectedMac','expectedSerial','hostPublicKey'] as const)
        if(receipt[key]!==request[key])throw Error('Original local bootstrap response required');
      if(receipt.actualMac!==request.expectedMac||receipt.actualSerial!==serial)throw Error('Original vendor Mac identity differs');
      const hostKey=String(receipt.sshHostPublicKey);
      await fs.promises.writeFile(path.join(this.directory(record),'known_hosts'),`aglit-guest-${vmId} ${hostKey}\n`,{flag:'wx',mode:0o600});
      record.bootstrapReceipt=receipt;record.identitySha256=vendorDigest(await this.bytes(path.join(this.directory(record),'identity'),16384));
      record.knownHostsSha256=vendorDigest(await this.bytes(path.join(this.directory(record),'known_hosts'),16384));
      record.state='enrolled';await this.save(record);await this.assertLive(record,owner);
      this.deps.progress({vmId,phase:'Your mini computer is ready for AI setup'});return{vmId,restoreId};
  }
  options(record: VendorRecord): LocalMacGuestOptions {
    return{vmId:record.vmId,sshUser:'admin',sshIdentityFile:path.join(this.directory(record),'identity'),sshKnownHostsFile:path.join(this.directory(record),'known_hosts'),guestApiPort:49117};
  }
  provenance(record: VendorRecord): Readonly<CustomerMacVendorProvenance> {
    return parseCustomerVendorProvenance({kind:'customer-mac-vendor-provenance-v1',imageDigest:record.imageDigest,vmId:record.vmId,
      restoreId:record.restoreId,configurationSha256:record.configurationSha256,bootstrapReceiptSha256:vendorDigest(JSON.stringify(record.bootstrapReceipt)),guestUuid:record.bootstrapReceipt?.actualGuestUuid});
  }
  async privateAddress(record: VendorRecord, signal: AbortSignal): Promise<string> {
    if(signal.aborted)throw Error('Mini computer connection cancelled');await this.scope(record);
    if(!await this.runningPid(record))throw Error('The original mini computer is stopped');
    const result=await this.command(record.tart,['ip',record.vmId],record,{allowFailure:true});
    const address=result.stdout.toString('ascii').trim();result.stdout.fill(0);
    if(result.status!==0)throw Error('Private mini computer address unavailable');
    if(isIP(address)!==4||(!address.startsWith('192.168.')&&!address.startsWith('10.')))throw Error('Private mini computer address unavailable');
    return address;
  }
  async assertLive(record: VendorRecord, session: CustomerLocalOsPrincipal) {
    await this.scope(record,session);if(record.state!=='enrolled'||!record.bootstrapReceipt)throw Error('Finish the original local bootstrap');
    this.provenance(record);
    if(vendorDigest(await this.bytes(this.options(record).sshIdentityFile,16384))!==record.identitySha256||
        vendorDigest(await this.bytes(this.options(record).sshKnownHostsFile,16384))!==record.knownHostsSha256)throw Error('Original mini computer keys changed');
    if(!await this.runningPid(record))throw Error('Original mini computer is stopped');
  }
  async warmIdentity(record:VendorRecord, session:CustomerLocalOsPrincipal) {
    await this.assertLive(record,session);const pid=await this.runningPid(record),occurrence=this.launches.get(record.restoreId);
    if(!pid||!occurrence||occurrence.pid!==pid||!record.configurationSha256||!record.plistSha256)
      throw Error('Original mini computer process occurrence required');
    const identity={pid,birth:occurrence.birth,configurationSha256:record.configurationSha256,plistSha256:record.plistSha256,tartSha256:record.tartSha256};
    await this.assertLive(record,session);return Object.freeze(identity);
  }
  async activate(session: CustomerLocalOsPrincipal):Promise<VendorRecord> {
    const record=await this.current();if(!record||record.state!=='enrolled')throw Error('Finish local mini computer setup');
    await this.scope(record,session);await this.launch(record);await this.assertLive(record,session);
    const options=this.options(record);let b:Buffer|undefined;
    // A live Tart process precedes the guest's network and SSH service. Wait on
    // the real pinned peer and native receipt, rather than failing a cold start.
    while(!this.signal.aborted){
      let ip:string;
      try{ip=await this.privateAddress(record,this.signal);}
      catch(error){
        if(!(error instanceof Error)||error.message!=='Private mini computer address unavailable')throw error;
        await new Promise(resolve=>setTimeout(resolve,1000));continue;
      }
      let result: {status:number;stdout:Buffer};
      try{result=await this.command('/usr/bin/ssh',[...customerGuestSshOptions(options),`admin@${ip}`,
        `/usr/bin/sudo -n /bin/cat ${shellQuote(customerVendorMarkerPath)}`],undefined,
        {allowFailure:true,timeout:null});}
      catch(error){
        const cause=error instanceof Error?error.cause as {command?:string;transportFailed?:boolean}:undefined;
        if(this.signal.aborted||cause?.command!=='ssh'||cause.transportFailed!==true)throw error;
        await new Promise(resolve=>setTimeout(resolve,1000));continue;
      }
      if(result.status===0){b=result.stdout;break;}
      result.stdout.fill(0);
      if(result.status!==255)throw Error('Original mini computer receipt unavailable');
      await new Promise(resolve=>setTimeout(resolve,1000));
    }
    if(!b)throw Error('The mini computer did not finish starting. Try again.');
    const receipt=parseFactoryJson(b.toString('utf8'));validateCustomerMacFactorySourceValue(receipt,bootstrapSchema.$defs.receipt);
    if(JSON.stringify(receipt)!==JSON.stringify(record.bootstrapReceipt)){
      const canonical=(v:unknown)=>JSON.stringify(Object.fromEntries(Object.entries(v as Record<string,unknown>).sort(([a],[b])=>a.localeCompare(b))));
      if(canonical(receipt)!==canonical(record.bootstrapReceipt))throw Error('Original local bootstrap receipt changed');
    }
    await this.assertLive(record,session);return record;
  }
  private async socketNames(pid:number, port:number, state:'LISTEN'|'ESTABLISHED'):Promise<string[]> {
    const result=await this.command('/usr/sbin/lsof',['-n','-P','-a','-p',String(pid),'-iTCP:'+port,'-sTCP:'+state,'-Fpn']);
    const lines=result.stdout.toString('ascii').split('\n').filter(Boolean), owners=lines.filter(line=>line.startsWith('p'));
    if(!owners.length||owners.some(line=>line!=='p'+pid))throw Error('Original mini computer display socket required');
    return lines.filter(line=>line.startsWith('n')).map(line=>line.slice(1));
  }
  private async consoleEndpoint(record:VendorRecord, session:CustomerLocalOsPrincipal) {
    await this.assertLive(record,session);
    const output=await this.bytes(path.join(this.directory(record),'vm.stdout'),65536);
    let password:Buffer|undefined;
    try {
      // Tart's authenticated URL stays in native private-file custody. A cold
      // launch appends a new line; only its final complete line may be used.
      if(output[output.length-1]!==10)throw Error('Mini computer display is starting');
      const previous=output.lastIndexOf(10,output.length-2), line=output.subarray(previous+1,output.length-1);
      const prefix=Buffer.from('VNC server is running at vnc://:'), marker=Buffer.from('@127.0.0.1:');
      const split=line.indexOf(marker,prefix.length);
      if(!line.subarray(0,prefix.length).equals(prefix)||split<0||line.lastIndexOf(marker)!==split)
        throw Error('Original mini computer display endpoint required');
      const secret=line.subarray(prefix.length,split), digits=line.subarray(split+marker.length);
      if(!secret.length||secret.length>256||!secret.every(c=>c>=65&&c<=90||c>=97&&c<=122||c>=48&&c<=57||c===45)||
          digits.length<4||digits.length>5||!digits.every(c=>c>=48&&c<=57))throw Error('Original mini computer display endpoint required');
      const port=Number(digits.toString('ascii'));
      if(!Number.isInteger(port)||port<1024||port>65535)throw Error('Original mini computer display endpoint required');
      const pid=await this.runningPid(record);
      const listeners=pid?await this.socketNames(pid,port,'LISTEN'):[];
      // Tart's native VNC listener reports a wildcard bind. The client still
      // connects only to 127.0.0.1; assertConnected proves both socket endpoints
      // belong to this exact admitted Tart process and the native Host process.
      if(!pid||listeners.length!==1||!['127.0.0.1:'+port,'*:'+port].includes(listeners[0]))
        throw Error('Original loopback mini computer display required');
      password=Buffer.from(secret);await this.assertLive(record,session);
      const endpoint={host:'127.0.0.1' as const,port,password};password=undefined;return endpoint;
    } finally { password?.fill(0);output.fill(0); }
  }
  async openSetup(signal?:AbortSignal):Promise<{vmId:string}> {
    if(signal?.aborted)throw Error('Mini computer display cancelled');
    if(this.consoleOpening)throw Error('Mini computer display is already opening');
    this.consoleOpening=true;
    try {
      const owner=await this.deps.owner();if(signal?.aborted)throw Error('Mini computer display cancelled');
      // The native console is also needed while the guest's SSH service starts.
      // Keep the same original enrollment, keys, configuration and live Tart
      // custody checks; runtime activation still verifies its guest receipt.
      const record=await this.current();
      if(!record||record.state!=='enrolled')throw Error('Finish local mini computer setup');
      await this.scope(record,owner);await this.launch(record);
      await this.assertLive(record,owner);
      if(this.console){this.console.focus();return{vmId:record.vmId};}
      const live=async()=>{if(signal?.aborted)throw Error('Mini computer display cancelled');await this.assertLive(record,owner);};
      let endpointPort:number|undefined;
      const handle=await openCustomerVendorConsole({signal:signal?AbortSignal.any([this.signal,signal]):this.signal,assertLive:live,
        endpoint:async()=>{await live();const endpoint=await this.consoleEndpoint(record,owner);endpointPort=endpoint.port;return endpoint;},
        assertConnected:async(localPort,remotePort)=>{
          await live();
          if(remotePort!==endpointPort||!Number.isInteger(localPort)||localPort<1||localPort>65535)
            throw Error('Original mini computer display connection required');
          const pid=await this.runningPid(record);
          if(!pid||!(await this.socketNames(pid,remotePort,'ESTABLISHED')).includes(`127.0.0.1:${remotePort}->127.0.0.1:${localPort}`)||
              !(await this.socketNames(process.pid,localPort,'ESTABLISHED')).includes(`127.0.0.1:${localPort}->127.0.0.1:${remotePort}`))
            throw Error('Original mini computer display connection required');
          await live();
        }});
      this.console=handle;
      void handle.closed.then(()=>{if(this.console===handle)this.console=undefined;});
      return{vmId:record.vmId};
    } finally { this.consoleOpening=false; }
  }
  /** Normal shutdown uses only the enrolled pinned guest. Forced pre-bootstrap
   * cleanup remains separate; an unavailable guest is never powered off here. */
  async shutdownOriginal(record: VendorRecord): Promise<void> {
    const existing=this.shutdowns.get(record.restoreId);if(existing)return existing;
    const operation=this.shutdownEnrolledOriginal(record);this.shutdowns.set(record.restoreId,operation);
    try{await operation;}finally{if(this.shutdowns.get(record.restoreId)===operation)this.shutdowns.delete(record.restoreId);}
  }
  private async shutdownEnrolledOriginal(record: VendorRecord): Promise<void> {
    await this.launchCommands.get(record.restoreId);
    const original=this.launches.get(record.restoreId);
    if(!original){if(this.pendingLaunches.has(record.restoreId))throw Error('Original enrolled VM shutdown occurrence unavailable');return;}
    if(record.state!=='enrolled'||!record.bootstrapReceipt)throw Error('Finish original enrollment before normal shutdown');
    const owner=await this.deps.owner();await this.scope(record,owner);
    if(!isDeepStrictEqual(await this.current(),record))throw Error('Original mini computer enrollment changed');
    const pid=await this.runningPid(record);
    if(pid){
      await this.assertLive(record,owner);
      const address=await this.privateAddress(record,this.signal),options=this.options(record);
      const ssh=[...customerGuestSshOptions(options),'admin@'+address];
      const receipt=await this.command('/usr/bin/ssh',[...ssh,'/usr/bin/sudo -n /bin/cat '+shellQuote(customerVendorMarkerPath)],undefined,{timeout:null});
      try{const value=parseFactoryJson(receipt.stdout.toString('utf8'));validateCustomerMacFactorySourceValue(value,bootstrapSchema.$defs.receipt);
        if(!isDeepStrictEqual(value,parseFactoryJson(JSON.stringify(record.bootstrapReceipt))))throw Error('Original shutdown peer receipt changed');
      }finally{receipt.stdout.fill(0);}
      await this.assertLive(record,owner);
      if(await this.runningPid(record)!==original.pid)throw Error('Original shutdown process changed');
      this.deps.progress({vmId:record.vmId,phase:'Shutting down your mini computer…'});
      const requested=await this.command('/usr/bin/ssh',[...ssh,
        "printf 'aglit-original-guest-shutdown-request-v1\\n'; exec /usr/bin/sudo -n /sbin/shutdown -h now"],undefined,{timeout:null,allowFailure:true});
      try{if(![0,255].includes(requested.status)||!requested.stdout.toString('ascii').startsWith('aglit-original-guest-shutdown-request-v1\n'))
        throw Error('Original guest shutdown was not accepted; mini computer preserved');
      }finally{requested.stdout.fill(0);}
    }
    // Wait for the actual OS shutdown and original Tart worker to close. Never
    // turn a slow guest/app termination into launchd bootout or a forced kill.
    for(;;){
      await this.scope(record,owner);await this.configuration(record);
      if(vendorDigest(await this.bytes(this.plist(record),16384))!==record.plistSha256)throw Error('Original shutdown launcher changed');
      const job=await this.command('/bin/launchctl',['print',this.domain(record)],undefined,{allowFailure:true});
      let running=false,reportedPid=false;
      if(job.status===0){
        const text=job.stdout.toString('utf8');if(!text.includes('path = '+this.plist(record)))throw Error('Original shutdown job changed');
        const pids=[...text.matchAll(/^\s*pid = ([1-9][0-9]*)\s*$/gm)];
        if(pids.length>1||pids.length===1&&Number(pids[0][1])!==original.pid)throw Error('Original shutdown occurrence changed');
        reportedPid=pids.length===1;
      }
      const image=await this.command('/bin/ps',['-p',String(original.pid),'-o','comm='],undefined,{allowFailure:true});
      const birth=await this.command('/bin/ps',['-p',String(original.pid),'-o','lstart='],undefined,{allowFailure:true});
      if(image.status===0||birth.status===0){if(image.status!==0||birth.status!==0||image.stdout.toString('utf8').trim()!==record.tart||birth.stdout.toString('ascii').trim()!==original.birth)throw Error('Original shutdown process occurrence changed');running=true;}
      const handles=await this.command('/usr/sbin/lsof',['-t','--',path.join(this.vmDirectory(record),'config.json'),path.join(this.vmDirectory(record),'disk.img')],undefined,{allowFailure:true});
      if(![0,1].includes(handles.status))throw Error('Original shutdown disk custody unavailable');
      if(!running&&!reportedPid&&handles.status===1&&!handles.stdout.length){
        if(job.status===0){const unloaded=await this.command('/bin/launchctl',['bootout',this.domain(record)],undefined,{allowFailure:true});
          if(unloaded.status!==0)throw Error('Stopped original VM job could not unload');}
        await this.deps.storage.put(namespace,'manual-stop',this.manualStopBinding(record));await this.scope(record,owner);
        this.launches.delete(record.restoreId);this.pendingLaunches.delete(record.restoreId);return;
      }
      await new Promise(resolve=>setTimeout(resolve,250));
    }
  }
  async stopOriginal(record: VendorRecord) {
    await this.launchCommands.get(record.restoreId)?.catch(()=>undefined);
    const original=this.launches.get(record.restoreId);
    if(!original&&!this.pendingLaunches.has(record.restoreId))return;
    // Cleanup retains only the exact occurrence observed while admitted. Revoked
    // capabilities may stop that occurrence but cannot launch or adopt another.
    if(record.owner.uid!==uid()||!record.plistSha256||vendorDigest(await this.bytes(this.plist(record),16384))!==record.plistSha256||
        await this.digest(record.tart,128*1024**2)!==record.tartSha256)throw Error('Original VM cleanup binding changed');
    const run=(p:string,args:string[])=>this.command(p,args,undefined,{cleanup:true,allowFailure:true,timeout:10000});
    const job=await run('/bin/launchctl',['print',this.domain(record)]);
    if(job.status!==0){this.launches.delete(record.restoreId);this.pendingLaunches.delete(record.restoreId);return;}
    const text=job.stdout.toString('utf8');
    if(!text.includes('path = '+this.plist(record)))throw Error('Original VM launcher occurrence changed');
    const matches=[...text.matchAll(/^\s*pid = ([1-9][0-9]*)\s*$/gm)];
    if(matches.length>1||original&&(matches.length!==1||Number(matches[0][1])!==original.pid))throw Error('Original VM launcher occurrence changed');
    const pid=matches.length?Number(matches[0][1]):undefined;
    if(pid){
      // macOS truncates comm to 15 characters when lstart shares its output row.
      // Separate queries retain the full executable and the exact admitted birth.
      const executable=await run('/bin/ps',['-p',String(pid),'-o','comm=']);
      const birth=await run('/bin/ps',['-p',String(pid),'-o','lstart=']);
      if(executable.status!==0||birth.status!==0||executable.stdout.toString('utf8').trim()!==record.tart||
          original&&birth.stdout.toString('ascii').trim()!==original.birth)throw Error('Original VM process occurrence changed');
    }
    await this.configuration(record);
    const result=await run('/bin/launchctl',['bootout',this.domain(record)]);if(result.status!==0)throw Error('Original VM cleanup could not finish');
    for(let attempt=0;attempt<30;attempt++){
      const after=await run('/bin/launchctl',['print',this.domain(record)]);
      if(after.status!==0){const held=pid?await run('/usr/sbin/lsof',['-t','-a','-p',String(pid),'--',path.join(this.vmDirectory(record),'config.json')]):undefined;
        if(!held?.stdout.length){this.launches.delete(record.restoreId);this.pendingLaunches.delete(record.restoreId);return;}}
      await new Promise(resolve=>setTimeout(resolve,250));
    }
    throw Error('Original VM cleanup is still settling');
  }
  async readResources():Promise<CustomerVmResourceState>{
    const record=await this.current();if(!record)throw Error('Create your mini computer first');
    const c=(await this.configuration(record)).value;const limits={...customerVmResourceLimits(os.cpus().length,os.totalmem()),cpuMin:c.cpuCountMin,memoryMinMiB:c.memorySizeMin/1048576};
    const values=parseCustomerVmResources({cpuCount:c.cpuCount,memoryMiB:c.memorySize/1048576,display:c.display?{width:c.display.width,height:c.display.height}:null},limits);
    return{values,limits,stopped:!await this.runningPid(record),editable:false,revision:1,changeUnavailableReason:'native-restart-recovery-unavailable'};
  }
  async cancelOwnedSetup():Promise<boolean>{
    const record=this.active;
    if(!this.busy||record?.state==='enrolled')return false;
    this.cancelling=true;
    try{this.cancellation.abort();await this.console?.close();this.console=undefined;if(record?.plistSha256)await this.stopOriginal(record);this.cancelledRestoreId=record?.restoreId;return true;}
    finally{this.cancelling=false;}
  }
  /** Only an observed cancellation can qualify an interrupted disk for closure.
   * A durable journal retains that observation; every use still checks native closure. */
  async assertCancelledSetupQuiescent():Promise<void>{
    const record=await this.current();
    if(!record||record.state!=='interrupted')throw Error('Finish cancelling the original mini computer setup first');
    const expected={kind:'customer-vendor-cancelled-setup-v1',vmId:record.vmId,restoreId:record.restoreId,recordSha256:vendorDigest(JSON.stringify(record))};
    const saved=await this.deps.storage.get<unknown>(namespace,'cancelled-setup');
    const journal=saved as typeof expected|undefined;
    if(saved!==undefined&&saved!==null&&(!journal||typeof journal!=='object'||Array.isArray(journal)||
      Object.keys(journal).sort().join(',')!=='kind,recordSha256,restoreId,vmId'||Object.entries(expected).some(([key,value])=>journal[key as keyof typeof expected]!==value)))
      throw Error('Original cancelled setup receipt changed');
    const sameSession=record.restoreId===this.cancelledRestoreId&&this.cancellation.signal.aborted;
    const idle=()=>!this.closed&&!this.busy&&!this.cancelling&&!this.consoleOpening&&!this.console&&
      !this.children.size&&!this.launchCommands.size&&!this.launches.size&&!this.pendingLaunches.size&&!this.shutdowns.size&&!this.suspending;
    if((!sameSession&&!journal)||!idle())
      throw Error('Finish cancelling the original mini computer setup first');
    await this.deps.assertPublisher();
    const run=(exe:string,args:string[])=>this.command(exe,args,undefined,{cleanup:true,allowFailure:true,timeout:10000});
    const job=await run('/bin/launchctl',['print',this.domain(record)]);
    if(job.status!==113)throw Error('Original mini computer launcher closure is unavailable');
    const handles=await run('/usr/sbin/lsof',['-t','--',...['config.json','disk.img','nvram.bin','state.vzvmsave'].map(name=>path.join(this.vmDirectory(record),name))]);
    if(handles.status!==1||handles.stdout.length||!idle()||
      !sameLocalOsIdentity(record.owner,await this.deps.owner())||vendorDigest(JSON.stringify(await this.current()))!==expected.recordSha256)
      throw Error('Original mini computer setup is still stopping');
    if(!journal)await this.deps.storage.put(namespace,'cancelled-setup',expected);
  }
  async dispose(){
    if(this.closed)return;const record=this.active;
    try{await this.console?.close();if(record&&record.state!=='enrolled')await this.stopOriginal(record);}
    finally{this.closed=true;this.cancellation.abort();for(const child of this.children)if(child.exitCode===null&&child.signalCode===null)child.kill('SIGTERM');}
  }
}
