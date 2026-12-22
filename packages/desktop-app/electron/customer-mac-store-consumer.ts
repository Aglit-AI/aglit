import {readOriginalGuestDisk,assertOriginalGuestDiskAdmin,resizeOriginalGuestFilesystem,shutdownOriginalGuestForResize,type OriginalGuestDiskTransport} from '../controller-support/customer-mac-guest-disk-growth';
import {readCustomerMacStoreEnrollment} from './customer-mac-store-enrollment';
import {readMacDiskGrowthState,queueOriginalMacDiskGrowth,applyPendingMacDiskGrowth,assertMacDiskGrowthSettled,completeMacDiskFilesystem,finalizeOriginalMacDiskGrowth,pendingMacDiskFilesystem,settledMacDiskBackups,retireMacDiskGrowthBackups} from '../controller-support/customer-mac-disk-growth';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {randomUUID,createHash} from 'node:crypto';
import {execFile,type ChildProcess} from 'node:child_process';
import {promisify} from 'node:util';
import type {FileStorageManager} from '../../host-setup-shared/src/contracts/customer-host-record-storage';
import {computerSetupDefaultDiskGB,parseComputerSetupResources,type ComputerSetupResources} from '../../host-setup-shared/src/contracts/customer-computer-resources';
import {customerVmResourceLimits,parseCustomerVmResources} from '../../host-setup-shared/src/contracts/customer-vm-resources';
import recordSchema from '../../host-setup-shared/src/contracts/customer-mac-store-guest.schema.json';
import bootstrapSchema from '../../../scripts/vm/mac/customer-vendor-consumer.schema.json';
import {parseFactoryJson,validateCustomerMacFactorySourceValue} from '../controller-support/customer-mac-factory-contract';
import {parseCustomerLocalOsPrincipal,sameLocalOsIdentity,sameLocalOsSession,type CustomerLocalOsPrincipal} from './customer-local-os-owner';
import {isAdmittedMacVmRuntime,assertCustomerMacStoreImageCapacity,CustomerMacStoreVm,completedCustomerMacStoreImage,importCustomerMacStoreImage,recoverCustomerMacStoreImage,inspectStoppedDesktopMacVm,type AdmittedMacStoreRuntime} from './customer-mac-store-runtime';
import {acquireCustomerMacStoreImage,verifyCustomerMacStoreImageCache,releaseCustomerMacStoreImageVerification,retireCustomerMacStoreImageSource} from './customer-mac-store-image';
import {customerMacVendorImage,customerMacVendorLegacyImage,customerMacVendorImageForDigest,parseCustomerVendorProvenance,type CustomerMacVendorProvenance} from '../controller-support/customer-mac-vendor-contract';
import type {LocalMacGuestOptions} from './local-mac-guest';
import {VmUserFacingError} from './vm-error-chain';
const execute=promisify(execFile),namespace='customer-mac-store-guest-v1';
const digest=(bytes:Buffer|string)=>createHash('sha256').update(bytes).digest('hex');
const denied=()=>Error('Original sandboxed mini computer required');
export interface MacStoreGuestRecord {
  kind:'customer-mac-store-guest-v2';owner:Readonly<CustomerLocalOsPrincipal>;nativeVmId:string;vmId:string;imageDigest:string;
  state:'downloading'|'importing'|'bootstrapping'|'enrolled'|'interrupted';configurationSha256:string|null;
  bootstrapStarted:boolean;bootstrapReceipt:Record<string,unknown>|null;identitySha256:string|null;knownHostsSha256:string|null;manuallyStopped:boolean;
}
// The only external schema reference is resolved to its actual imported source
// contract, never a permissive object rule or a caller-provided schema.
const receiptRule=recordSchema.properties.bootstrapReceipt.anyOf[0];
if(receiptRule.$ref!=='../../../../scripts/vm/mac/customer-vendor-consumer.schema.json#/$defs/receipt')throw denied();
const closedRecord={...recordSchema,properties:{...recordSchema.properties,bootstrapReceipt:{anyOf:[bootstrapSchema.$defs.receipt,{const:null}]}}};
const legacyRule=recordSchema.$defs.legacyRecord;
if(legacyRule.properties.bootstrapReceipt.anyOf[0].$ref!==receiptRule.$ref)throw denied();
const closedLegacyRecord={...legacyRule,properties:{...legacyRule.properties,bootstrapReceipt:{anyOf:[bootstrapSchema.$defs.receipt,{const:null}]}}};
export function parseMacStoreGuestRecord(value:unknown):Readonly<MacStoreGuestRecord> {
  const legacy=!!value&&typeof value==='object'&&!Array.isArray(value)&&(value as {kind?:unknown}).kind==='customer-mac-store-guest-v1';
  validateCustomerMacFactorySourceValue(value,legacy?closedLegacyRecord:closedRecord);
  // v1 could only create Tahoe. Adapt progress in memory; reads do not rewrite
  // its configuration, receipt or storage CAS cursor when the default changes.
  const v=(legacy?{...value as object,kind:'customer-mac-store-guest-v2',imageDigest:customerMacVendorLegacyImage.digest}:value) as MacStoreGuestRecord;
  customerMacVendorImageForDigest(v.imageDigest);
  parseCustomerLocalOsPrincipal(v.owner);
  if(v.vmId!=='aglit-'+v.nativeVmId||v.state==='enrolled'&&(!v.configurationSha256||!v.bootstrapStarted||!v.bootstrapReceipt||!v.identitySha256||!v.knownHostsSha256)||
    v.bootstrapReceipt&&(v.bootstrapReceipt.vmId!==v.vmId||v.bootstrapReceipt.installationId!==v.owner.installationId||v.bootstrapReceipt.hostBinding!==v.owner.hostBinding||v.bootstrapReceipt.imageDigest!==v.imageDigest))throw denied();
  return Object.freeze({...v,owner:Object.freeze({...v.owner}),...(v.bootstrapReceipt?{bootstrapReceipt:Object.freeze({...v.bootstrapReceipt})}:{})});
}
export interface MacStoreConsumerDependencies {
  storage:Pick<FileStorageManager,'get'|'put'>;admission:Readonly<AdmittedMacStoreRuntime>;signal:AbortSignal;
  catalogId?:string;
  owner():Promise<Readonly<CustomerLocalOsPrincipal>>;assertRuntime():void;
  progress(value:{vmId:string;phase:string;downloadedBytes?:number}):void;
}
/** Owns only a new public image in its native sandbox container. Guest account
 * enrollment is a separate one-shot step; it never stands in for app/native QA. */
export class CustomerMacStoreConsumer {
  private readonly root:string;
  private diskOperation=false;
  private retiringDiskBackups=false;
  get diskOperationPending(){return this.diskOperation}
  private readonly children=new Set<ChildProcess>();
  private cancellation=new AbortController();private closed=false;private busy=false;
  private vm?:CustomerMacStoreVm;private vmRecord?:Readonly<MacStoreGuestRecord>;
  private addressStartup?:{vm:CustomerMacStoreVm;deadline:number;ready:boolean};
  private originalJson:string|null=null;private pending?:Promise<unknown>;
  constructor(private readonly deps:MacStoreConsumerDependencies){
    if(!isAdmittedMacVmRuntime(deps.admission)||(deps.admission.mode==='desktop')!==Boolean(deps.catalogId)||
      deps.catalogId&&!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(deps.catalogId))throw denied();
    this.root=deps.admission.vmRoot;
  }
  private signal(){return AbortSignal.any([this.deps.signal,this.cancellation.signal])}
  private directory(record:Readonly<MacStoreGuestRecord>){return path.join(this.root,record.nativeVmId)}
  private async scope(record?:Readonly<MacStoreGuestRecord>,session?:Readonly<CustomerLocalOsPrincipal>,readOnly=false){
    this.deps.assertRuntime();const current=parseCustomerLocalOsPrincipal(await this.deps.owner());
    if(this.closed||this.deps.signal.aborted||!readOnly&&this.cancellation.signal.aborted||record&&!sameLocalOsIdentity(current,record.owner)||session&&!sameLocalOsSession(current,session))throw denied();return current;
  }
  private async privateDirectory(file:string,create=false){
    if(create)await fs.promises.mkdir(file,{recursive:true,mode:0o700});const v=await fs.promises.lstat(file);
    if(!v.isDirectory()||v.isSymbolicLink()||v.uid!==process.getuid?.()||(v.mode&0o077)||await fs.promises.realpath(file)!==file)throw denied();
  }
  private held(file:string,maximum:number):Buffer {
    const before=fs.lstatSync(file),stamp=(v:fs.Stats)=>[v.dev,v.ino,v.size,v.uid,v.mode,v.nlink,v.mtimeMs,v.ctimeMs].join(':');
    if(!before.isFile()||before.isSymbolicLink()||before.nlink!==1||before.uid!==process.getuid?.()||(before.mode&0o077)||before.size>maximum||fs.realpathSync(file)!==file)throw denied();
    const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
    try{if(stamp(fs.fstatSync(fd))!==stamp(before))throw denied();const b=fs.readFileSync(fd);if(b.length!==before.size||stamp(fs.fstatSync(fd))!==stamp(before)||stamp(fs.lstatSync(file))!==stamp(before))throw denied();return b}finally{fs.closeSync(fd)}
  }
  private owned=(child:ChildProcess)=>{this.children.add(child);child.once('close',()=>this.children.delete(child))};
  private async readCurrent(bind=false,cleanup=false):Promise<Readonly<MacStoreGuestRecord>|undefined>{
    const owner=await this.scope(undefined,undefined,!bind||cleanup),value=await this.deps.storage.get<unknown>(namespace,'current');if(bind)this.originalJson=value==null?null:JSON.stringify(value);
    if(value==null)return;const record=parseMacStoreGuestRecord(value);if(!sameLocalOsIdentity(record.owner,owner)||this.deps.catalogId&&record.nativeVmId!==this.deps.catalogId)throw denied();return record;
  }
  async current():Promise<Readonly<MacStoreGuestRecord>|undefined>{return this.readCurrent()}
  /** True when this enrolled VM is stopped with the RAM image its engine saved as Desktop quit (for example for an update). */
  async hasSavedRunningState():Promise<boolean>{
    const record=await this.current();
    if(!record||record.state!=='enrolled'||record.manuallyStopped||this.vm||this.busy||this.pending)return false;
    try{const st=await fs.promises.lstat(path.join(this.directory(record),'state.vzvmsave'));return st.isFile()&&!st.isSymbolicLink()}
    catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return false;throw error}
  }
  async inspectDesktop() {
    const id=this.deps.catalogId;
    if(!id)throw denied();
    const record=await this.current();
    if(!record){
      try{await fs.promises.lstat(path.join(this.root,id));return 'unresolved' as const;}
      catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return 'unallocated' as const;throw error;}
    }
    if(this.busy||this.pending||this.diskOperation)return 'unresolved' as const;
    if(!record.configurationSha256){
      // No operation is live in this process, so a pre-import record left in
      // downloading or importing was interrupted by an app exit. create()
      // re-verifies the cached image and refuses an uncertain import itself.
      if(!['interrupted','downloading','importing'].includes(record.state)||record.bootstrapStarted||record.bootstrapReceipt||
        record.identitySha256||record.knownHostsSha256||this.vm||this.children.size){
        console.warn(`[Desktop macOS VM] Setup state unresolved: state=${record.state} bootstrapStarted=${record.bootstrapStarted} vm=${!!this.vm} children=${this.children.size}`);
        return 'unresolved' as const;
      }
      const directory=this.directory(record);
      await this.privateDirectory(this.root);
      try{await this.privateDirectory(directory)}
      catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return 'unallocated' as const;throw error;}
      const entries=await fs.promises.readdir(directory);
      if(entries.includes('image-import-attempt.json')&&!entries.includes('image-import-closed.json')){
        console.warn('[Desktop macOS VM] Setup state unresolved: an image import attempt was not closed');
        return 'unresolved' as const;
      }
      return 'setup-stopped' as const;
    }
    const canResumeSetup=record.state==='interrupted'||
      record.state==='bootstrapping'&&!record.bootstrapStarted&&!record.bootstrapReceipt;
    if(record.state!=='enrolled'&&!canResumeSetup)return 'unresolved' as const;
    if(this.vm){
      if(record.state!=='enrolled')return 'unresolved' as const;
      await this.assertLive(record);return 'running' as const;
    }
    this.configuration(record);
    if(record.state==='enrolled'&&(digest(this.held(path.join(this.directory(record),'identity'),16384))!==record.identitySha256||
      digest(this.held(path.join(this.directory(record),'known_hosts'),16384))!==record.knownHostsSha256))throw denied();
    await inspectStoppedDesktopMacVm(this.deps.admission,{vmId:id,configurationSha256:record.configurationSha256});
    return canResumeSetup?'setup-stopped' as const:'stopped' as const;
  }
  private async save(record:MacStoreGuestRecord,cleanup=false){
    const validated=parseMacStoreGuestRecord(record);await this.scope(validated,undefined,cleanup);
    const previous=await this.deps.storage.get<unknown>(namespace,'current');if((previous==null?null:JSON.stringify(previous))!==this.originalJson)throw denied();
    await this.deps.storage.put(namespace,'current',validated);this.originalJson=JSON.stringify(validated);
  }
  private configuration(record:Readonly<MacStoreGuestRecord>):Record<string,unknown>{
    const bytes=this.held(path.join(this.directory(record),'configuration.json'),16384),value=parseFactoryJson(bytes.toString('utf8')) as Record<string,unknown>;
    if(!record.configurationSha256||digest(bytes)!==record.configurationSha256||value.vmId!==record.nativeVmId||typeof value.bootstrapArchiveSha256!=='string'||!/^[a-f0-9]{64}$/.test(value.bootstrapArchiveSha256)||typeof value.macAddress!=='string'||!/^02(:[a-f0-9]{2}){5}$/.test(value.macAddress)||
      (value.kind==='aglit-mac-store-vm-configuration-v1'?record.imageDigest!==customerMacVendorLegacyImage.digest:value.kind!=='aglit-mac-store-vm-configuration-v2'||value.imageDigest!==record.imageDigest))throw denied();return value;
  }
  private async imageHost(imageDigest:string){
    const image=customerMacVendorImageForDigest(imageDigest);if(image.minHostMajor<26)return;
    let text:string;
    try{text=(await execute('/usr/bin/sw_vers',['-productVersion'],{encoding:'utf8',timeout:5000,maxBuffer:1024})).stdout}
    catch(error){throw Error('Mini computer macOS compatibility check failed',{cause:error})}
    const version=/^([0-9]{1,3})(?:\.[0-9]{1,3}){1,2}\n$/.exec(text);
    if(!version)throw Error('Mini computer macOS compatibility check failed');
    if(Number(version[1])<image.minHostMajor)throw Error('This macOS image requires macOS 26 or later on your Mac');
  }
  private async retireImageSource(record:Readonly<MacStoreGuestRecord>,owner:Readonly<CustomerLocalOsPrincipal>){
    const expected=JSON.stringify(record);
    const committed=async()=>{
      await this.scope(record,owner);
      if(this.children.size||this.vm||!record.configurationSha256||JSON.stringify(await this.readCurrent())!==expected)throw denied();
      const complete=completedCustomerMacStoreImage(this.deps.admission,record.nativeVmId,record.imageDigest);
      if(!complete||complete.configurationSha256!==record.configurationSha256)throw denied();
      this.configuration(record);
    };
    try{
      await committed();this.deps.progress({vmId:record.vmId,phase:'Clearing completed setup downloads…'});
      const result=await retireCustomerMacStoreImageSource({directory:this.directory(record),imageDigest:record.imageDigest,assertCommitted:committed},this.deps.admission);
      console.info('Completed macOS setup download cleanup',{vmId:record.nativeVmId,...result});
      if(result.retainedFiles)console.warn('Unrecognized or interrupted setup downloads were preserved; mini computer setup will continue');
    }catch{
      // Source retirement is maintenance, never a reason to fail a committed VM.
      console.warn('Some macOS setup downloads were retained because cleanup could not be completed; mini computer setup will continue');
    }
  }
  async create(resources?:ComputerSetupResources):Promise<{vmId:string;restoreId:string}>{
    if(this.busy||this.closed)throw denied();
    if(resources&&!this.deps.catalogId)throw Error('App Store mini computer resource changes require native restart support');
    const selected=resources?parseComputerSetupResources(resources):undefined;
    if(this.cancellation.signal.aborted){if(this.children.size)throw denied();this.cancellation=new AbortController()}
    this.busy=true;
    const operation=(async()=>{
      let record=await this.readCurrent(true);const owner=await this.scope();
      if(record&&(record.bootstrapReceipt||record.state==='enrolled'))throw Error('Your existing mini computer is preserved; continue its original setup');
      if(record?.bootstrapStarted&&!record.configurationSha256)throw denied();
      await this.imageHost(record?.imageDigest??customerMacVendorImage.digest);await this.scope(record,owner);
      // A failed read-only startup probe can leave our original VM running.
      // Reconnect to that retained child; never allocate beside it or replay enrollment.
      if(this.vm&&(!record||!record.configurationSha256||this.vmRecord?.nativeVmId!==record.nativeVmId))throw denied();
      if(!record){
        await this.privateDirectory(this.root,true);const id=this.deps.catalogId??randomUUID();await fs.promises.mkdir(path.join(this.root,id),{mode:0o700});
        record={kind:'customer-mac-store-guest-v2',owner,nativeVmId:id,vmId:'aglit-'+id,imageDigest:customerMacVendorImage.digest,state:'downloading',configurationSha256:null,bootstrapStarted:false,bootstrapReceipt:null,identitySha256:null,knownHostsSha256:null,manuallyStopped:false};await this.save(record);
      }
      const next:MacStoreGuestRecord={...record,owner};await this.privateDirectory(this.directory(next));
      const live=async()=>{await this.scope(next,owner)};
      this.deps.progress({vmId:next.vmId,phase:'Checking your mini computer…'});
      try{
        if(!next.configurationSha256){
          const closed=path.join(this.directory(next),'image-import-closed.json'),attempt=path.join(this.directory(next),'image-import-attempt.json');
          if(fs.existsSync(attempt)){
            if(!fs.existsSync(closed))throw Error('The original image import remains uncertain; your files are preserved');
            const completed=completedCustomerMacStoreImage(this.deps.admission,next.nativeVmId,next.imageDigest);
            if(completed){next.configurationSha256=completed.configurationSha256;await this.save(next)}
            else await recoverCustomerMacStoreImage(this.deps.admission,next.nativeVmId,{imageDigest:next.imageDigest,signal:this.signal(),assertIdle:async()=>{await live();if(this.vm)throw denied()},onOwnedChild:this.owned});
          }
          if(!next.configurationSha256){
            const verification=await verifyCustomerMacStoreImageCache(this.directory(next),next.imageDigest,this.deps.admission);
            try{
              const stream=this.deps.admission.mode==='desktop'&&verification.bytes===0;
              await assertCustomerMacStoreImageCapacity(this.deps.admission,next.nativeVmId,{imageDigest:next.imageDigest,
                ...(stream?{mode:'stream'}:{mode:'image',preparedCompressedBytes:verification.bytes}),signal:this.signal(),onOwnedChild:this.owned});
              next.state='downloading';await this.save(next);
              await acquireCustomerMacStoreImage({directory:this.directory(next),imageDigest:next.imageDigest,verification,stream,signal:this.signal(),assertLive:live,
                progress:(downloadedBytes,phase)=>this.deps.progress({vmId:next.vmId,phase:`${phase==='verify'?'Checking macOS':'Downloading macOS'}… (${Math.min(100,Math.max(0,Math.floor(downloadedBytes/customerMacVendorImageForDigest(next.imageDigest).compressedBytes*100)))}%)`,downloadedBytes}),
                importImage:async transfer=>{next.state='importing';await this.save(next);this.deps.progress({vmId:next.vmId,phase:'Preparing macOS…'});const identity=await importCustomerMacStoreImage(this.deps.admission,next.nativeVmId,{imageDigest:next.imageDigest,signal:this.signal(),assertLive:live,onOwnedChild:this.owned},selected,transfer);next.configurationSha256=identity.configurationSha256;await this.save(next)}},this.deps.admission);
            }finally{await releaseCustomerMacStoreImageVerification(verification)}
          }
        }
        await this.retireImageSource(next,owner);
        const configuration=this.configuration(next);
        if(selected&&(configuration.cpuCount!==selected.cpuCount||configuration.memoryBytes!==selected.memoryMiB*1048576))
          throw Error('Preserved VM resources do not match this computer');
        const bootstrap=path.join(this.directory(next),'bootstrap');await this.privateDirectory(bootstrap,true);
        const zip=path.join(bootstrap,'customer-vendor-bootstrap.zip');
        if(!fs.existsSync(zip)){
          if(next.bootstrapStarted)throw denied();
          await fs.promises.writeFile(zip,this.deps.admission.readBootstrapArchive(),{flag:'wx',mode:0o600});
        }
        if(digest(this.held(zip,1048832))!==(next.bootstrapStarted?configuration.bootstrapArchiveSha256:this.deps.admission.bootstrapArchiveSha256))throw denied();
        next.state='bootstrapping';await this.save(next);this.deps.progress({vmId:next.vmId,phase:'Starting your mini computer…'});await this.start(next);await this.enroll(next,owner);if(!selected)await this.growDisk(next);
        return{vmId:next.vmId,restoreId:next.nativeVmId};
      }catch(error){next.state='interrupted';await this.save(next,this.cancellation.signal.aborted);throw error}
    })();this.pending=operation;
    try{return await operation}finally{this.busy=false;this.pending=undefined}
  }
  private diskOwner(record:Readonly<MacStoreGuestRecord>) {
    if(!record.configurationSha256)throw denied();const expected=JSON.stringify(record);
    return {directory:this.directory(record),configurationSha256:record.configurationSha256,originalDiskBytes:customerMacVendorImageForDigest(record.imageDigest).diskBytes,
      assertOriginal:async()=>{await this.scope(record);this.configuration(record);if(JSON.stringify(await this.current())!==expected)throw denied();},
      assertOriginalStopped:async()=>{await this.scope(record);this.configuration(record);if(this.vm||this.children.size||JSON.stringify(await this.current())!==expected)throw denied();},
      progress:(phase:string)=>this.deps.progress({vmId:record.vmId,phase})};
  }
  async diskState(){const record=await this.current();if(!record||record.state!=='enrolled')throw denied();const state=await readMacDiskGrowthState(this.diskOwner(record));return{...state,canResize:state.canResize&&!!this.vm}}
  async physicalCapacity(){
    const record=await this.current();if(!record||record.state!=='enrolled')throw denied();
    const owner=this.diskOwner(record);await owner.assertOriginal();
    const directory=owner.directory,file=path.join(directory,'disk.img'),parent=fs.lstatSync(directory,{bigint:true});
    if(!parent.isDirectory()||parent.isSymbolicLink()||parent.uid!==BigInt(process.getuid!())||(parent.mode&0o077n)||fs.realpathSync(directory)!==directory)throw denied();
    const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
    try{
      const before=fs.fstatSync(fd,{bigint:true});
      if(!before.isFile()||before.nlink!==1n||before.uid!==parent.uid||(before.mode&0o077n)||fs.realpathSync(file)!==file)throw denied();
      // ASIF backing size/mtime can grow while the enrolled disk keeps its identity.
      const identity=(s:fs.BigIntStats)=>[s.dev,s.ino,s.birthtimeNs,s.mode,s.uid,s.gid,s.nlink].map(String);
      const native=JSON.stringify([identity(parent),identity(before),owner.configurationSha256]);
      const available=fs.statfsSync(directory,{bigint:true}),free=available.bavail*available.bsize,observedAt=Date.now();
      if(available.bavail<0n||available.bsize<=0n||free>BigInt(Number.MAX_SAFE_INTEGER))throw denied();
      await owner.assertOriginal();
      if(native!==JSON.stringify([identity(fs.lstatSync(directory,{bigint:true})),identity(fs.fstatSync(fd,{bigint:true})),owner.configurationSha256])||
        JSON.stringify(identity(before))!==JSON.stringify(identity(fs.lstatSync(file,{bigint:true}))))throw denied();
      return Object.freeze({kind:'aglit-enrolled-host-capacity-v1' as const,observedAt,freeBytes:Number(free),diskIdentity:digest(native)});
    }finally{fs.closeSync(fd)}
  }
  private async diskGuest(record:Readonly<MacStoreGuestRecord>):Promise<OriginalGuestDiskTransport>{
    await this.assertLive(record);const owner=await this.deps.owner(),options=this.options(record),address=await this.privateAddress(record,this.signal()),guestUuid=String(record.bootstrapReceipt?.actualGuestUuid);
    const live=()=>this.assertLive(record);await readCustomerMacStoreEnrollment({options,guestIp:address,guestUuid,installationId:owner.installationId,hostBinding:owner.hostBinding,signal:this.signal(),assertLive:live});
    return{options,address,guestUuid,assertLive:live};
  }
  async queueDiskGrowth(diskGB:number,operationId:string,prepareRestart?:()=>Promise<void>){
    if(this.diskOperation)throw denied();
    this.diskOperation=true;
    try{
      const record=await this.current();
      if(!record||record.state!=='enrolled'||!this.vm)throw Error('Start your mini computer before resizing its disk');
      const guest=await this.diskGuest(record);
      await assertOriginalGuestDiskAdmin(guest);
      const geometry=await readOriginalGuestDisk(guest);
      if(prepareRestart){
        if(!this.deps.catalogId)throw denied();
        // Explicit growth moves Recovery and appends sparse metadata. All bytes
        // outside the APFS container bound Recovery from above. The stopped
        // image independently checks the exact partition plus its 10 GB reserve.
        const needed=Math.max(20e9,geometry.diskBytes-geometry.mainContainerBytes+10e9);
        const {freeBytes}=await this.physicalCapacity();
        if(freeBytes<needed)throw new VmUserFacingError(`Disk growth needs ${Math.ceil(needed/1e9)} GB free on this Mac. Only ${Math.floor(freeBytes/1e9)} GB is available.`);
        await prepareRestart();
        await guest.assertLive();
      }
      return await queueOriginalMacDiskGrowth(this.diskOwner(record),diskGB,operationId,geometry);
    }finally{this.diskOperation=false}
  }
  /**
   * A new mini computer starts at the vendor image's size (50 GB, under 1 GB free
   * once macOS settles), so installing its apps fails. Grow it once, right after
   * enrollment, through the same journaled path as a manual resize. Any failure
   * keeps the original size and leaves setup to continue; a queued request is
   * applied on the next start.
   */
  /** Returns why growth was skipped or failed, so callers that require the size can report it. */
  private async growDisk(record:Readonly<MacStoreGuestRecord>,diskGB=computerSetupDefaultDiskGB,prepareRestart?:()=>Promise<void>):Promise<string|undefined>{
    let reason:string|undefined;
    try{
      const state=await this.diskState();
      if(state.diskGB>=diskGB)return;
      if(!state.canResize)return reason=`disk resize unavailable (running=${!!this.vm}, current=${state.diskGB} GB)`;
      if(state.pendingDiskGB)return reason=`a ${state.pendingDiskGB} GB resize is already pending (current=${state.diskGB} GB)`;
      // Preserve the full allocation guard for automatic provisioning.
      if(!prepareRestart){
        const freeBytes=(await this.physicalCapacity()).freeBytes,neededBytes=(diskGB-state.diskGB+20)*1000**3;
        if(freeBytes<neededBytes)return reason=`host has ${Math.floor(freeBytes/1000**3)} GB free; growing ${state.diskGB}→${diskGB} GB needs ${Math.ceil(neededBytes/1000**3)} GB`;
      }
      this.deps.progress({vmId:record.vmId,phase:'Making room for your apps…'});
      await this.queueDiskGrowth(diskGB,randomUUID(),prepareRestart);
      const guest=await this.diskGuest(record);
      await this.coldCloseOriginal(record,issued=>shutdownOriginalGuestForResize(guest,issued));
      await this.start(record);
    }catch(error){
      if(prepareRestart&&error instanceof VmUserFacingError)throw error;
      reason=`growth failed: ${error instanceof Error?error.message:String(error)}`;
      if(!this.vm&&!this.closed&&!this.cancellation.signal.aborted)try{await this.start(record)}catch(restart){reason+=`; restart failed: ${restart instanceof Error?restart.message:String(restart)}`}
    }finally{
      if(reason)console.warn(`[mac-vm] disk growth to ${diskGB} GB skipped for ${record.vmId}: ${reason}`);
    }
    return reason;
  }
  async ensureDesktopDisk(diskGB:number,prepareRestart?:()=>Promise<void>) {
    if(!this.deps.catalogId)throw denied();
    const record=await this.current();
    if(!record||record.state!=='enrolled')throw denied();
    const reason=await this.growDisk(record,diskGB,prepareRestart);
    const disk=await this.diskState();
    if(prepareRestart){
      if(disk.pendingDiskGB)throw new VmUserFacingError(`A ${disk.pendingDiskGB} GB resize is pending. Check the original VM and its recovery copy before retrying.`);
      assertMacDiskGrowthSettled(this.diskOwner(record));
      if(reason||disk.diskGB!==diskGB)throw Error(reason??'The requested disk size could not be verified.');
    }
    if(disk.pendingDiskGB||disk.diskGB<diskGB)throw Error(`Requested macOS VM disk size could not be verified (wanted ${diskGB} GB, have ${disk.diskGB} GB${disk.pendingDiskGB?`, ${disk.pendingDiskGB} GB pending`:''})${reason?`: ${reason}`:''}`);
  }
  // Runs beside startup: a guest that is slow to answer must not delay or fail the start.
  private retireDiskBackups(record:Readonly<MacStoreGuestRecord>){
    const owner=this.diskOwner(record);if(this.retiringDiskBackups||record.state!=='enrolled'||!settledMacDiskBackups(owner).length)return;
    this.retiringDiskBackups=true;
    void (async()=>{const guest=await this.diskGuest(record);return retireMacDiskGrowthBackups({...owner,assertOriginal:()=>this.assertLive(record)},()=>readOriginalGuestDisk(guest))})()
      .then(count=>{if(count)console.info(`[mac-vm] deleted ${count} disk resize recovery copies for ${record.vmId}`)},
        error=>console.warn(`[mac-vm] disk resize recovery copy kept for ${record.vmId}: ${error instanceof Error?error.message:String(error)}`))
      .finally(()=>{this.retiringDiskBackups=false});
  }
  private async finishDiskGrowth(record:Readonly<MacStoreGuestRecord>){
    const owner=this.diskOwner(record),operationId=pendingMacDiskFilesystem(owner);if(!operationId){this.retireDiskBackups(record);return}
    if(this.diskOperation)throw denied();this.diskOperation=true;
    try{const guest=await this.diskGuest(record);this.deps.progress({vmId:record.vmId,phase:'Growing the Mac filesystem'});
      await completeMacDiskFilesystem({...owner,assertOriginal:()=>this.assertLive(record)},{observe:()=>readOriginalGuestDisk(guest),resize:(id,container,bytes)=>resizeOriginalGuestFilesystem(guest,id,container,bytes)});
      await this.coldCloseOriginal(record,issued=>shutdownOriginalGuestForResize(guest,issued));
      this.deps.progress({vmId:record.vmId,phase:'Verifying the disk and Recovery'});await finalizeOriginalMacDiskGrowth(owner,operationId);
    }finally{this.diskOperation=false}
    await this.start(record);
  }
  async start(record:Readonly<MacStoreGuestRecord>):Promise<void>{
    if(this.cancellation.signal.aborted){if(this.closed||this.busy||this.vm||this.children.size)throw denied();this.cancellation=new AbortController()}
    await this.scope(record);this.configuration(record);
    if(this.vm){if(this.vmRecord?.nativeVmId!==record.nativeVmId)throw denied();await this.vm.assertLive();await this.finishDiskGrowth(record);return}
    if(!record.configurationSha256)throw denied();
    if(this.diskOperation)throw denied();this.diskOperation=true;
    try{await applyPendingMacDiskGrowth(this.diskOwner(record));assertMacDiskGrowthSettled(this.diskOwner(record),true);}finally{this.diskOperation=false}
    // Earlier releases retained image layers after enrollment. The first stopped
    // reopen verifies and retires them; subsequent opens skip missing blobs.
    if(record.state==='enrolled')await this.retireImageSource(record,await this.scope(record));
    if(record.state!=='enrolled'&&!record.bootstrapStarted&&this.configuration(record).bootstrapArchiveSha256!==this.deps.admission.bootstrapArchiveSha256)throw Error('Original unfinished setup requires its admitted bootstrap archive');
    await assertCustomerMacStoreImageCapacity(this.deps.admission,record.nativeVmId,{mode:'resume',imageDigest:record.imageDigest,signal:this.signal(),onOwnedChild:this.owned});
    const vm=new CustomerMacStoreVm(this.deps.admission,{vmId:record.nativeVmId,configurationSha256:record.configurationSha256});this.vm=vm;this.vmRecord=record;
    // Native running precedes the guest login agent's RPC listener. This one
    // deadline belongs to this exact native occurrence, never to each retry.
    this.addressStartup={vm,deadline:performance.now()+180000,ready:false};
    void vm.closed.then(()=>{if(this.vm===vm){this.vm=undefined;this.vmRecord=undefined}},()=>{});
    await vm.ready;await this.scope(record);await vm.assertLive();
    if(record.manuallyStopped){const current=await this.readCurrent(true);if(!current||JSON.stringify(current)!==JSON.stringify(record))throw denied();
      const resumed={...current,manuallyStopped:false};await this.save(resumed);this.vmRecord=resumed;}
    await this.finishDiskGrowth(this.vmRecord??record);
  }
  private async enroll(record:MacStoreGuestRecord,owner:Readonly<CustomerLocalOsPrincipal>){
    if(!this.vm)throw denied();const vm=this.vm,live=async()=>{await this.scope(record,owner);await vm.assertLive()};
    const options=()=>({signal:this.signal(),deadline:performance.now()+30000,onOwnedChild:this.owned});
    await live();let identity:Readonly<{uuid:string;serial:string}>;
    try {
      // Native running is earlier than the guest's agent on a first boot.
      // The fixed read-only probe may reconnect before any RPC is sent, under
      // one bounded startup deadline. Bootstrap retains its separate one-shot boundary.
      try{identity=await vm.identify({...options(),deadline:performance.now()+180000});}
      catch(error){throw Error('Guest identity probe failed (guest agent did not answer within 180s)',{cause:error})}
      try{await vm.probeAdmin(options());}
      catch(error){throw Error('Guest admin probe failed',{cause:error})}
    }catch(error){throw Error('Mini computer guest startup did not complete',{cause:error})}
    this.deps.progress({vmId:record.vmId,phase:'Preparing your mini computer…'});
    const directory=this.directory(record),key=path.join(directory,'identity');
    if(!fs.existsSync(key)){
      if(record.bootstrapStarted)throw denied();
      await execute('/usr/bin/ssh-keygen',['-q','-t','ed25519','-N','','-C','','-f',key],{timeout:10000,maxBuffer:4096,encoding:'utf8'});await fs.promises.chmod(key,0o600)
    }
    this.held(key,16384);
    const derived=(await execute('/usr/bin/ssh-keygen',['-y','-f',key],{timeout:10000,maxBuffer:4096,encoding:'utf8'})).stdout.trim();
    // Preserve a key created by an earlier interrupted setup. OpenSSH may
    // include its comment; only the actual key belongs in the closed contract.
    const material=/^ssh-ed25519 ([A-Za-z0-9+/]{68})(?: [^\r\n\0]*)?$/.exec(derived);if(!material)throw denied();
    const publicKey='ssh-ed25519 '+material[1];
    const configured=this.configuration(record),binding={installationId:owner.installationId,hostBinding:owner.hostBinding,vmId:record.vmId,imageDigest:record.imageDigest,expectedMac:configured.macAddress,expectedSerial:identity.serial,hostPublicKey:publicKey};
    let raw:string;
    if(record.bootstrapStarted){
      // A completed guest may outlive a lost/rejected host response. Admit only
      // its completed, fully bound receipt; never replay a credential change.
      this.deps.progress({vmId:record.vmId,phase:'Recovering your mini computer…'});
      try{raw=await vm.bootstrapReceipt(options())}catch(error){throw Error('Mini computer enrollment receipt is unavailable; original setup is preserved',{cause:error})}
    }else{
      const request={kind:'aglit-customer-vendor-bootstrap-input-v1',...binding,password:'admin'};
      validateCustomerMacFactorySourceValue(request,bootstrapSchema);await live();record.bootstrapStarted=true;await this.save(record);
      const bytes=Buffer.from(JSON.stringify(request));
      try{raw=await vm.bootstrap(bytes,{signal:this.signal(),deadline:performance.now()+180000,onOwnedChild:this.owned})}finally{bytes.fill(0);request.password=''}
    }
    const receipt=parseFactoryJson(raw) as Record<string,unknown>;validateCustomerMacFactorySourceValue(receipt,bootstrapSchema.$defs.receipt);
    for(const key of ['installationId','hostBinding','vmId','imageDigest','expectedMac','expectedSerial','hostPublicKey'] as const)if(receipt[key]!==binding[key])throw Error('Mini computer enrollment receipt does not match its original identity');
    if(receipt.actualMac!==binding.expectedMac||receipt.actualSerial!==identity.serial||receipt.actualGuestUuid!==identity.uuid)throw Error('Mini computer enrollment receipt does not match its original identity');
    const knownHosts=path.join(directory,'known_hosts'),expectedKnownHosts=Buffer.from(`aglit-guest-${record.vmId} ${receipt.sshHostPublicKey}\n`);
    await live();
    if(fs.existsSync(knownHosts)){if(!this.held(knownHosts,16384).equals(expectedKnownHosts))throw denied()}
    else await fs.promises.writeFile(knownHosts,expectedKnownHosts,{flag:'wx',mode:0o600});
    record.bootstrapReceipt=receipt;record.identitySha256=digest(this.held(key,16384));record.knownHostsSha256=digest(this.held(path.join(directory,'known_hosts'),16384));record.state='enrolled';await this.save(record);
  }
  async assertLive(record:Readonly<MacStoreGuestRecord>,session?:Readonly<CustomerLocalOsPrincipal>){
    await this.scope(record,session);this.configuration(record);if(this.vmRecord?.nativeVmId!==record.nativeVmId||!this.vm)throw denied();await this.vm.assertLive();
    if(record.state==='enrolled'&&(digest(this.held(path.join(this.directory(record),'identity'),16384))!==record.identitySha256||digest(this.held(path.join(this.directory(record),'known_hosts'),16384))!==record.knownHostsSha256))throw denied();
  }
  options(record:Readonly<MacStoreGuestRecord>):LocalMacGuestOptions {if(record.state!=='enrolled')throw denied();return{vmId:record.vmId,sshUser:'admin',sshIdentityFile:path.join(this.directory(record),'identity'),sshKnownHostsFile:path.join(this.directory(record),'known_hosts'),guestApiPort:49117}}
  provenance(record:Readonly<MacStoreGuestRecord>):Readonly<CustomerMacVendorProvenance>{return parseCustomerVendorProvenance({kind:'customer-mac-vendor-provenance-v1',imageDigest:record.imageDigest,vmId:record.vmId,restoreId:record.nativeVmId,configurationSha256:record.configurationSha256,bootstrapReceiptSha256:digest(JSON.stringify(record.bootstrapReceipt)),guestUuid:record.bootstrapReceipt?.actualGuestUuid})}
  async privateAddress(record:Readonly<MacStoreGuestRecord>,signal:AbortSignal){
    await this.assertLive(record);const vm=this.vm!,startup=this.addressStartup;
    const now=performance.now();
    // A later explicit Retry can make a normal bounded read after startup's
    // one long budget expired; it cannot renew that original startup budget.
    const deadline=startup?.vm===vm&&!startup.ready&&startup.deadline>now?startup.deadline:now+30000;
    const address=await vm.privateAddress({signal,deadline,onOwnedChild:this.owned});
    await this.assertLive(record);if(this.vm!==vm)throw denied();
    if(startup?.vm===vm)startup.ready=true;
    return address;
  }
  async readResources(){const record=await this.current();if(!record||!record.configurationSha256)throw Error('Create your mini computer first');const c=this.configuration(record);
    const limits={...customerVmResourceLimits(os.cpus().length,os.totalmem()),cpuMin:2,memoryMinMiB:4096};
    return{values:parseCustomerVmResources({cpuCount:c.cpuCount,memoryMiB:Number(c.memoryBytes)/1048576,display:{width:c.displayWidth,height:c.displayHeight}},limits),
      limits,stopped:!this.vm,editable:false,revision:1,changeUnavailableReason:'native-restart-recovery-unavailable' as const};}
  async openDesktopView(){
    const vm=this.vm, launched=this.vmRecord;
    if(this.deps.admission.mode!=='desktop'||!vm||!launched?.configurationSha256)throw denied();
    // Setup may update the enrollment record while this console is opening.
    // Bind to the native VM occurrence and its unchanged hardware configuration.
    const assertDisplayOwner=async()=>{
      const saved=await this.current();
      if(!saved||saved.nativeVmId!==launched.nativeVmId||saved.configurationSha256!==launched.configurationSha256||
        this.vm!==vm||this.signal().aborted)throw denied();
    };
    await assertDisplayOwner();
    await vm.ready;
    await assertDisplayOwner();
    await vm.openView();
    await assertDisplayOwner();
  }
  async openSetup(){const record=await this.current();if(!record)throw denied();await this.start(record);return{vmId:record.vmId}}
  private developmentClosing?:{record:string;vm:CustomerMacStoreVm;issued:boolean};
  async coldCloseOriginal(record:Readonly<MacStoreGuestRecord>,shutdown:(issued:()=>void)=>Promise<void>){
    await this.scope(record,undefined,true);
    const binding=JSON.stringify(record);
    if(this.developmentClosing&&this.developmentClosing.record!==binding)throw denied();
    if(!this.developmentClosing){await this.assertLive(record);this.developmentClosing={record:binding,vm:this.vm!,issued:false}}
    const original=this.developmentClosing.vm;
    if(!this.developmentClosing.issued){
      if(this.vm!==original)throw denied();
      try{await shutdown(()=>{if(this.developmentClosing?.vm!==original)throw denied();this.developmentClosing.issued=true})}
      catch(error){if(!this.developmentClosing.issued)throw error}
    }else if(this.vm&&this.vm!==original)throw denied();
    // Retain the exact handle across an uncertain SSH result; a later retry can
    // join its positive STOPPED event without replaying a shutdown on a successor.
    await original.waitForGuestShutdown();
    if(this.vm===original){this.vm=undefined;this.vmRecord=undefined}
    this.developmentClosing=undefined;
  }
  async suspendOriginal(record:Readonly<MacStoreGuestRecord>){await this.scope(record,undefined,true);if(!this.vm)return;
    if(this.vmRecord?.nativeVmId!==record.nativeVmId||this.vmRecord.configurationSha256!==record.configurationSha256)throw denied();
    const original=this.vm;await original.suspend();await original.closed;this.vm=undefined;this.vmRecord=undefined}
  async cancelOwnedSetup(){if(this.diskOperation)throw Error('Wait for disk resizing to finish');this.cancellation.abort();await this.pending?.catch(()=>{});if(this.vm){const original=this.vm;await original.suspend();await original.closed;this.vm=undefined;this.vmRecord=undefined}if(this.children.size)throw denied();return true}
  assertOwnedClosed(){if(this.diskOperation||this.vm||this.children.size||this.busy||this.pending)throw Error('Original mini computer cleanup has not settled')}
  async markManuallyStopped(){this.assertOwnedClosed();const record=await this.readCurrent(true,true);if(record?.state==='enrolled')await this.save({...record,manuallyStopped:true},true)}
  async deleteComputer(){
    this.assertOwnedClosed();
    const record = await this.readCurrent(true,true);
    if (!record) return;
    const directory = this.directory(record);
    await this.privateDirectory(this.root);
    if (fs.existsSync(directory)) await this.privateDirectory(directory);
    await this.scope(record,undefined,true);
    if (JSON.stringify(await this.readCurrent(false,true)) !== JSON.stringify(record)) throw denied();
    // The record's native UUID, never a renderer path, identifies the only VM removed.
    await fs.promises.rm(directory,{recursive:true,force:true});
    await this.deps.storage.put(namespace,'current',null); this.originalJson=null;
    this.cancellation=new AbortController();
  }
  async dispose(){if(this.diskOperation)throw Error('Wait for disk resizing to finish');this.closed=true;this.cancellation.abort();await this.pending?.catch(()=>{});if(this.vm){const original=this.vm;await original.suspend();await original.closed}if(this.children.size)throw denied()}
}
