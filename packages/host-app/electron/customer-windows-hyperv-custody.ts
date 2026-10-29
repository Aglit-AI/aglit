import {getWindowsDevelopmentSourceCapability} from './customer-windows-development-capability';
import {customerWindowsDevelopmentForwardNativeProgram,customerWindowsDevelopmentForwardRemoteProgram} from './customer-windows-development-forward-native';
import {customerWindowsDevelopmentForwardGuestProgram} from './customer-windows-development-forward';
import { admitComputerSetupResources } from './customer-computer-resources';
import type { ComputerSetupResources } from '../../host-setup-shared/src/contracts/customer-computer-resources';
import {windowsBootRepairIso} from './customer-windows-boot-media';
import completeGuestBootScript from '../../../scripts/vm/windows/complete-new-windows-guest-boot.ps1';
import {customerWindowsGuestUiProgram} from './customer-windows-guest-ui-program';
import {customerWindowsHyperVUiProgram,customerWindowsHyperVUiRemoteProgram} from './customer-windows-hyperv-ui-program';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {randomUUID,createHash} from 'node:crypto';
import {spawn} from 'node:child_process';
import {customerWindowsHyperVProgram} from './customer-windows-hyperv-program';
import {readCustomerWindowsNativeFacts,customerWindowsPowerShell,customerWindowsPowerShellEnvironment,customerWindowsProSupported} from './customer-windows-native';
import {ensureCustomerWindowsPrivateDirectory,runCustomerWindowsVerification} from './customer-windows-private-custody';
import type {CustomerWindowsGuestRecord,CustomerWindowsGuestDependencies,CustomerWindowsCustody} from './customer-windows-guest-custody';
import type {CustomerWindowsGuestUser} from './customer-windows-guest-credential-policy';
import {customerVmResourceLimits,parseCustomerVmResources,type CustomerVmResourceState} from '../../host-setup-shared/src/contracts/customer-vm-resources';
import repairBootScript from '../../../scripts/vm/windows/repair-new-windows-virtual-disk-boot.ps1';
import provisionScript from '../../../scripts/vm/windows/provision-windows-virtual-disk.ps1';

type Record=CustomerWindowsGuestRecord&{hypervId:string|null};
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const scriptPublications=new Map<string,Promise<void>>();
/** Fresh customer computers only. Existing registered/employee VMs are never adopted. */
export class CustomerWindowsHyperVCustody {
 private readonly root:string;
 private busy=false;
 private binding?:{sid:string;hostBinding:string};
 constructor(private readonly deps:CustomerWindowsGuestDependencies){
  if(!path.win32.isAbsolute(deps.profile))throw Error('Native Windows profile required');
  this.root=path.win32.join(deps.profile,'customer-windows-hyperv-v1');
 }
 private async native(){
  this.deps.assertRuntime();
  const facts=await readCustomerWindowsNativeFacts();
  if(!customerWindowsProSupported(facts)||process.arch!=='x64')throw Error('Windows 11 Pro x64 is required');
  if(this.binding&&(facts.sid!==this.binding.sid||facts.hostBinding!==this.binding.hostBinding))throw Error('Original Windows user and physical computer required');
  this.binding??={sid:facts.sid,hostBinding:facts.hostBinding};
  await ensureCustomerWindowsPrivateDirectory(this.root);
  await ensureCustomerWindowsPrivateDirectory(path.win32.join(this.root,'machines'));
  return facts;
 }
 private async record():Promise<Record|null>{
  // This is metadata, not an authorization. Each native effect/VM inspection
  // independently verifies the live Windows identity, physical host and ACL.
  this.deps.assertRuntime();
  const facts=this.binding??await this.native();const file=path.win32.join(this.root,'current.json');
  const stat=await fs.promises.lstat(file).catch(error=>{if(error.code==='ENOENT')return null;throw error;});if(!stat)return null;
  if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1||stat.size>4096)throw Error('Private Hyper-V record required');
  const v=JSON.parse(await fs.promises.readFile(file,'utf8')) as Record;
  if(Object.keys(v).sort().join(',')!=='hostBinding,hypervId,imageSha256,installationId,kind,phase,sid,vmId'||v.kind!=='customer-windows-guest-v1'||v.sid!==facts.sid||v.hostBinding!==facts.hostBinding||!uuid.test(v.installationId)||!uuid.test(v.vmId)||!(v.hypervId===null||uuid.test(v.hypervId))||!['creating','setup'].includes(v.phase)||!/^[a-f0-9]{64}$/.test(v.imageSha256))throw Error('Original native Hyper-V record required');
  return v;
 }
 private async write(record:Record){
  const file=path.win32.join(this.root,randomUUID()+'.tmp');await fs.promises.writeFile(file,JSON.stringify(record),{flag:'wx',mode:0o600});await fs.promises.rename(file,path.win32.join(this.root,'current.json'));
 }
 /** Fixed, readable resources only. Request stdin carries data, never host code. */
 private async scripts(){
  const sources={'hyperv-development-forward.ps1':customerWindowsDevelopmentForwardNativeProgram,'hyperv-development-forward-remote.ps1':customerWindowsDevelopmentForwardRemoteProgram,'guest-development-forward.ps1':customerWindowsDevelopmentForwardGuestProgram,'hyperv.ps1':customerWindowsHyperVProgram,'hyperv-ui.ps1':customerWindowsHyperVUiProgram,'hyperv-ui-remote.ps1':customerWindowsHyperVUiRemoteProgram,'guest-ui.ps1':customerWindowsGuestUiProgram.replaceAll('$input','$scopeInputStream'),'complete-new-windows-guest-boot.ps1':completeGuestBootScript,'repair-new-windows-virtual-disk-boot.ps1':repairBootScript,'provision-windows-virtual-disk.ps1':provisionScript};
  const sha=createHash('sha256').update(JSON.stringify(sources)).digest('hex');
  const folder=path.win32.join(this.root,'scripts-'+sha.slice(0,16));
  let publication=scriptPublications.get(folder);
  if(!publication){
   publication=(async()=>{
    await ensureCustomerWindowsPrivateDirectory(folder);
    for(const [name,source] of Object.entries(sources)){
     try{await fs.promises.writeFile(path.win32.join(folder,name),Buffer.from('\ufeff'+source),{flag:'wx',mode:0o600});}
     catch(error){if((error as NodeJS.ErrnoException).code!=='EEXIST')throw error;}
    }
   })();
   scriptPublications.set(folder,publication);
  }
  try{await publication;}finally{if(scriptPublications.get(folder)===publication)scriptPublications.delete(folder);}
  await ensureCustomerWindowsPrivateDirectory(folder);
  for(const [name,source] of Object.entries(sources)){
   const file=path.win32.join(folder,name),bytes=Buffer.from('\ufeff'+source);
   const st=await fs.promises.lstat(file);
   if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1||!(await fs.promises.readFile(file)).equals(bytes))throw Error('Original fixed Hyper-V helper required');
  }
  return folder;
 }
 private async execute(action:string,record:Record,options:object={kind:'native'},timeout=30000,signal?:AbortSignal):Promise<string>{
  // The fixed native helper independently admits the live host, user, ACL and VM.
  this.deps.assertRuntime();signal?.throwIfAborted();
  const scripts=await this.scripts();
  const result=await new Promise<string>((resolve,reject)=>{
   const child=spawn(customerWindowsPowerShell(),['-NoLogo','-NoProfile','-NonInteractive','-WindowStyle','Hidden','-File',path.win32.join(scripts,'hyperv.ps1')],{windowsHide:true,env:customerWindowsPowerShellEnvironment(),stdio:['pipe','pipe','pipe']});
   let output='';let bytes=0;let failed=false;
   const timer=setTimeout(()=>{failed=true;child.kill();},timeout);
   child.stdout.on('data',chunk=>{bytes+=chunk.length;if(bytes>8*1024**2){failed=true;child.kill();}else output+=chunk.toString();});
   let diagnostic='',reportedFallback=false;
   child.stderr.on('data',chunk=>{
    if(diagnostic.length<16384)diagnostic+=chunk.toString();
    if(action==='copy'&&process.env.NODE_ENV==='development'&&!reportedFallback){
     const fallback=/NativeBaselineCopyFallback=([A-Za-z0-9]+Exception):(-?[0-9]+)/.exec(diagnostic),errorId=/NativeBaselineCopyErrorId=([A-Za-z0-9_.,:-]{1,180})/.exec(diagnostic);
     if(fallback&&errorId){reportedFallback=true;console.log(JSON.stringify({kind:'development-guest-baseline-transfer-fallback',nativeClass:fallback[1],nativeCode:Number(fallback[2]),nativeErrorId:errorId[1]}));}
    }
   });child.stdin.on('error',()=>{});
   child.once('error',()=>{clearTimeout(timer);reject(Error('Native Hyper-V operation unavailable'));});
   child.once('close',code=>{clearTimeout(timer);if(code===0&&action==='copy'&&process.env.NODE_ENV==='development'){const transfer=/NativeBaselineTransfer=(hyper-v-file-service|powershell-direct)/.exec(diagnostic);if(transfer)console.log(JSON.stringify({kind:'development-guest-baseline-transfer',transport:transfer[1]}));const fallback=/NativeBaselineCopyFallback=([A-Za-z0-9]+Exception):(-?[0-9]+)/.exec(diagnostic);if(fallback&&!reportedFallback)console.log(JSON.stringify({kind:'development-guest-baseline-transfer-fallback',nativeClass:fallback[1],nativeCode:Number(fallback[2])}));}if(code!==0&&process.env.NODE_ENV==='development')fs.writeFileSync(path.win32.join(this.root,'development-hyperv-'+action+'-'+Date.now()+'.log'),diagnostic,{flag:'wx',mode:0o600});code===0&&!failed?resolve(output.trim()):reject(Error(diagnostic.includes('Guest local script policy denied')?'Guest local script policy denied':diagnostic.includes('Owned guest program failed')?('Guest provisioning program failed '+(diagnostic.match(/Owned guest program failed ([A-Za-z]+Exception:[0-9]+:guard-?[0-9]+)/)?.[1]??'')):'Mini computer operation failed; existing machines preserved'));});
   child.stdin.end(JSON.stringify({action,root:this.root,record,options}));
  });
  signal?.throwIfAborted();return result;
 }
 async canResumeCreation(){const record=await this.record();if(!record)return false;if(record.phase==='setup')return true;if(record.phase!=='creating'||record.hypervId!==null)return false;const folder=path.win32.join(this.root,'machines',record.installationId);await ensureCustomerWindowsPrivateDirectory(folder);const entries=await fs.promises.readdir(folder);if(!entries.length)return true;if(entries.length!==1||entries[0]!=='aglit-'+record.vmId)return false;const leaf=path.win32.join(folder,entries[0]);const st=await fs.promises.lstat(leaf);return st.isDirectory()&&!st.isSymbolicLink()&&(await fs.promises.readdir(leaf)).length===0;}
 async create(resources?: ComputerSetupResources):Promise<CustomerWindowsGuestRecord|null>{
  if(this.busy)throw Error('Mini computer setup is already active');this.busy=true;
  try{
   const facts=await this.native();const existing=await this.record();
   if(existing&&(existing.phase!=='creating'||existing.hypervId!==null))throw Error('Existing mini computer preserved');
   const elevated=await runCustomerWindowsVerification(String.raw`$p=New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent());[Console]::Write($p.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator))`);
   if(elevated!=='True')throw Error('Windows administrator approval is required for Hyper-V setup');
   if(!facts.hypervisorPresent||facts.hypervState!==1)throw Error('Enable Hyper-V and restart Windows before setup');
   const media=await this.deps.selectWindowsImage();if(!media)return null;
   const source=await fs.promises.lstat(media.path);if(!source.isFile()||source.isSymbolicLink()||source.nlink!==1||source.size<1024**3||source.size>16*1024**3||!path.win32.isAbsolute(media.path)||!/^[a-f0-9]{64}$/.test(media.sha256))throw Error('Verified Windows installation image required');
   const hash=createHash('sha256');for await(const bytes of fs.createReadStream(media.path,{highWaterMark:4*1024**2}))hash.update(bytes);if(hash.digest('hex')!==media.sha256)throw Error('Windows image changed');
   const record:Record=existing??{kind:'customer-windows-guest-v1',sid:facts.sid,hostBinding:facts.hostBinding,installationId:randomUUID(),vmId:randomUUID(),hypervId:null,phase:'creating',imageSha256:media.sha256};
   if(record.imageSha256!==media.sha256)throw Error('Original Windows image required for interrupted setup');
   await this.deps.assertConsent('create-mini-computer',record.vmId);
   const capacity=await fs.promises.statfs(this.root);if(capacity.bavail*capacity.bsize<source.size+64*1024**3)throw Error('Free more space before mini computer setup');
   if(!existing)await this.write(record);
   const target=path.win32.join(this.root,'installation.iso');
   if(!existing)await fs.promises.copyFile(media.path,target,fs.constants.COPYFILE_EXCL);
   const imageStat=await fs.promises.lstat(target);if(!imageStat.isFile()||imageStat.isSymbolicLink()||imageStat.nlink!==1||imageStat.size!==source.size)throw Error('Original private installation image required');
   const copied=createHash('sha256');for await(const bytes of fs.createReadStream(target,{highWaterMark:4*1024**2}))copied.update(bytes);if(copied.digest('hex')!==record.imageSha256)throw Error('Copied Windows image changed');
   const machine=path.win32.join(this.root,'machines',record.installationId);
   await ensureCustomerWindowsPrivateDirectory(machine,!existing);
   if((await fs.promises.readdir(machine)).length!==0&&!await this.canResumeCreation())throw Error('Interrupted native creation needs recovery; existing files preserved');
   const allocation=await admitComputerSetupResources(this.deps.profile,resources);
   const created=JSON.parse(await this.execute('create',record,allocation,120000));
   if(created.cpuCount!==allocation.cpuCount||created.memoryMiB!==allocation.memoryMiB||created.diskGB!==allocation.diskGB)throw Error('Native VM resource allocation changed');
   if(!uuid.test(created.hypervId)||!uuid.test(created.vmId))throw Error('Actual Hyper-V creation identity required');
   record.hypervId=created.hypervId;record.vmId=created.vmId;record.phase='setup';await this.write(record);
   return Object.freeze({...record});
  }finally{this.busy=false;}
 }
 async ownerRecord():Promise<Readonly<CustomerWindowsGuestRecord>>{const record=await this.record();if(!record||record.phase!=='setup')throw Error('Owned Windows mini computer required');await this.execute('inspect',record);return Object.freeze({...record});}
 /** Private journal metadata never grants access to a VM; native effects admit it live. */
 async ownerMetadata(){const record=await this.record();if(!record||record.phase!=='setup')throw Error('Original local mini computer journal required');await ensureCustomerWindowsPrivateDirectory(this.root);return Object.freeze({...record});}
 async ownedPaths(){const record=await this.ownerMetadata();return{root:this.root,machine:path.win32.join(this.root,'machines',record.installationId),image:path.win32.join(this.root,'installation.iso')};}
 async savedState(){const record=await this.record();return record?{state:record.phase,vmId:record.vmId}:{state:'new' as const};}
 async inspect():Promise<{state:'new'|'creating'|'setup';vmId?:string;runtime?:'running'|'stopped'}>{const record=await this.record();if(!record)return{state:'new'};if(record.phase==='creating')return{state:'creating',vmId:record.vmId};const result=JSON.parse(await this.execute('inspect',record));return{state:'setup',vmId:record.vmId,runtime:result.state==='Running'?'running':'stopped'};}
 async prepareUnattended(passwordFile:string,user:CustomerWindowsGuestUser,signal?:AbortSignal,retry=false){
  const record=await this.record();if(!record||record.phase!=='setup')throw Error('New Hyper-V computer required');
  if(path.win32.dirname(passwordFile).toLowerCase()!==this.root.toLowerCase()||!/^guest-password-[a-f0-9-]{36}\.tmp$/.test(path.win32.basename(passwordFile)))throw Error('Private generated guest password required');
  const st=await fs.promises.lstat(passwordFile);if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1||st.size<6||st.size>256)throw Error('Private guest password file required');
  const layout=JSON.parse(await this.execute('prepare',record,{passwordFile,user,retry},25*60*1000,signal));
  if(Object.keys(layout).sort().join(',')!=='efiPartition,windowsPartition'||![1,2].includes(layout.efiPartition)||![3,4].includes(layout.windowsPartition))throw Error('Observed new Windows disk layout required');
  const nonce=randomUUID(),bytes=windowsBootRepairIso(nonce,layout.efiPartition,layout.windowsPartition);
  const answer=path.win32.join(this.root,'machines',record.installationId,'boot-repair-'+nonce+'.iso');
  await fs.promises.writeFile(answer,bytes,{flag:'wx'});
  await this.execute('prepare-pe',record,{nonce,answerSha256:createHash('sha256').update(bytes).digest('hex'),windowsPartition:layout.windowsPartition},5*60*1000,signal);
 }
 async hasPreparedInstallation(){
  const record=await this.ownerMetadata(),file=path.win32.join(this.root,'machines',record.installationId,'native-preparation.json');
  const stat=await fs.promises.lstat(file).catch(error=>{if(error.code==='ENOENT')return null;throw error;});if(!stat)return false;
  if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1||stat.size>4096)throw Error('Original native preparation receipt required');
  const p=JSON.parse(await fs.promises.readFile(file,'utf8'));
  if(Object.keys(p).sort().join(',')!=='hypervId,state,vmId'||p.state!=='prepared'||p.hypervId!==record.hypervId||p.vmId!==record.vmId)throw Error('Original native preparation receipt required');
  return true;
 }
 async recordUnattendedPreparation(){if(!await this.hasPreparedInstallation())throw Error('Completed native Hyper-V preparation required');}
 async retireAnswerMedia(_signal?:AbortSignal){await this.recordUnattendedPreparation();}
 async retireDevelopmentInstallationMedia(apply:boolean){
  if(process.env.NODE_ENV!=='development'||require('electron').app.isPackaged)throw Error('Unpackaged original development required');
  const record=await this.record();if(!record||record.phase!=='setup')throw Error('Original prepared development VM required');
  return JSON.parse(await this.execute('retire-installed-image',record,{apply},180000));
 }
 async open(display:'separate'|'headless'='separate'){
  if(!['separate','headless'].includes(display))throw Error('Known mini computer display required');const record=await this.record();if(!record)throw Error('Original Hyper-V computer required');const journal=await this.resourceJournal(record);if(journal){const actual=await this.resourceSnapshot(record);if(journal.state!=='settled'||journal.identitySha256!==actual.identitySha256||JSON.stringify(journal.actualValues)!==JSON.stringify(actual.values))throw Error('Resolve original Hyper-V resources before starting');}await this.recordUnattendedPreparation();await this.deps.assertConsent('open-mini-computer',record.vmId);await this.execute('open',record,undefined,60000);
 }
 async powerState():Promise<'running'|'stopped'|'suspended'|'unavailable'>{
  const record=await this.record();if(!record||record.phase!=='setup')return'unavailable';
  const result=JSON.parse(await this.execute('inspect',record));
  return result.state==='Running'?'running':result.state==='Saved'?'suspended':result.state==='Off'?'stopped':'unavailable';
 }
 async save(beforeSave?:()=>Promise<unknown>){
  const record=await this.record();if(!record||record.phase!=='setup')return;
  await this.execute('inspect',record);await beforeSave?.();
  if(JSON.stringify(await this.record())!==JSON.stringify(record))throw Error('Original VM changed before save');
  const result=JSON.parse(await this.execute('save',record,undefined,90000));
  if(Object.keys(result).join(',')!=='state'||!['Saved','Off'].includes(result.state)||JSON.stringify(await this.record())!==JSON.stringify(record))
    throw Error('Original Hyper-V saved state remains unconfirmed');
  const actual=JSON.parse(await this.execute('inspect',record));
  if(actual.state!==result.state)throw Error('Original Hyper-V saved state changed before close');
 }
 async stop(beforeStop?:()=>Promise<unknown>){const record=await this.record();if(!record)return;await this.deps.assertConsent('stop-mini-computer',record.vmId);await beforeStop?.();await this.execute('stop',record,undefined,90000);}
 async readControlState():Promise<'running'|'stopped'|'unavailable'>{const record=await this.record();if(!record||record.phase!=='setup')return'unavailable';const result=JSON.parse(await this.execute('inspect',record));return result.state==='Running'?'running':['Off','Saved'].includes(result.state)?'stopped':'unavailable';}
 async growDisk(additionalBytes:number,signal:AbortSignal){
  if(!Number.isSafeInteger(additionalBytes)||additionalBytes<1024**3||additionalBytes>32*1024**3||additionalBytes%1024**3)throw Error('Bounded native disk growth required');
  const trace=(phase:string)=>{if(process.env.NODE_ENV==='development')fs.writeFileSync(path.win32.join(this.root,'development-grow-stage.json'),JSON.stringify({kind:'aglit-development-disk-growth-stage-v1',phase,additionalBytes}),{mode:0o600});};
  trace('original-record');
  const record=await this.record();if(!record)throw Error('Original Hyper-V disk required');
  trace('native-execution');
  const result=JSON.parse(await this.execute('grow-disk',record,{additionalBytes},60000,signal));
  if(!Number.isSafeInteger(result.previousBytes)||!Number.isSafeInteger(result.sizeBytes)||result.sizeBytes-result.previousBytes!==additionalBytes)throw Error('Original disk growth unconfirmed');
  trace('completed');
 }
 async readDisk(){const record=await this.record();if(!record)throw Error('Original Hyper-V disk required');return JSON.parse(await this.execute('disk-info',record)) as {bytes:number;identifier:string};}
 async expandDisk(targetBytes:number,expected:{bytes:number;identifier:string},signal?:AbortSignal){const record=await this.record();if(!record)throw Error('Original Hyper-V disk required');await this.execute('resize-disk',record,{targetBytes,...expected},60000,signal);}
 private async resourceSnapshot(record:Record){
  const value=JSON.parse(await this.execute('inspect',record,{kind:'resources'}));
  const values=parseCustomerVmResources({cpuCount:value.cpuCount,memoryMiB:value.memoryMiB,display:null},{cpuMax:64,memoryMaxMiB:131072,memoryMinMiB:4096});
  if(!['Off','Saved','Running'].includes(value.state)||!['identitySha256','configurationSha256','diskSha256'].every(key=>typeof value[key]==='string'&&/^[a-f0-9]{64}$/.test(value[key])))throw Error('Original Hyper-V resource snapshot required');
  return{state:value.state as string,values,identitySha256:value.identitySha256 as string,configurationSha256:value.configurationSha256 as string,diskSha256:value.diskSha256 as string};
 }
 private async resourceJournal(record:Record){
  const file=path.win32.join(this.root,'resources.json');
  try{const st=await fs.promises.lstat(file);if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1||st.size<1||st.size>8192)throw Error('Private Hyper-V resource journal required');
   const value=JSON.parse(await fs.promises.readFile(file,'utf8'));
   if(!value||Object.keys(value).sort().join(',')!=='actualValues,beforeSha256,configurationSha256,diskSha256,hostBinding,identitySha256,originalEnrollmentSha256,previousSha256,requested,revision,sid,state,vmId'||value.vmId!==record.vmId||value.sid!==record.sid||value.hostBinding!==record.hostBinding||!Number.isSafeInteger(value.revision)||value.revision<1||!['pending','settled','failed'].includes(value.state)||!['beforeSha256','configurationSha256','diskSha256','identitySha256','originalEnrollmentSha256'].every(key=>typeof value[key]==='string'&&/^[a-f0-9]{64}$/.test(value[key]))||!(value.previousSha256===null||/^[a-f0-9]{64}$/.test(value.previousSha256))||value.originalEnrollmentSha256!==createHash('sha256').update(JSON.stringify(record)).digest('hex'))throw Error('Original Hyper-V resource journal required');
   parseCustomerVmResources(value.requested,{cpuMax:64,memoryMaxMiB:131072,memoryMinMiB:4096});parseCustomerVmResources(value.actualValues,{cpuMax:64,memoryMaxMiB:131072,memoryMinMiB:4096});return value;
  }catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return null;throw error;}
 }
 async readResources():Promise<CustomerVmResourceState>{
  const record=await this.record();if(!record)throw Error('Owned Hyper-V computer required');const actual=await this.resourceSnapshot(record),journal=await this.resourceJournal(record);
  if(journal?.state==='settled'&&(JSON.stringify(journal.actualValues)!==JSON.stringify(actual.values)||journal.identitySha256!==actual.identitySha256))throw Error('Original Hyper-V resource revision changed');
  return{values:actual.values,limits:{...customerVmResourceLimits(os.cpus().length,os.totalmem()),memoryMinMiB:4096},stopped:actual.state==='Off',editable:!this.busy&&actual.state==='Off'&&(!journal||journal.state==='settled'),revision:journal?.revision??0};
 }
 async saveResources(value:unknown):Promise<CustomerVmResourceState>{
  const requested=parseCustomerVmResources(value,{...customerVmResourceLimits(os.cpus().length,os.totalmem()),memoryMinMiB:4096});
  if(requested.display!==null)throw Error('Hyper-V display changes are unavailable');if(this.busy)throw Error('Finish the current Hyper-V operation first');this.busy=true;
  try{const record=await this.record();if(!record)throw Error('Original Hyper-V computer required');const before=await this.resourceSnapshot(record),previous=await this.resourceJournal(record);
   if(before.state!=='Off'||previous&&previous.state!=='settled')throw Error('Stopped original Hyper-V VM and settled resources required');
   if(previous&&(previous.identitySha256!==before.identitySha256||JSON.stringify(previous.actualValues)!==JSON.stringify(before.values)))throw Error('Original Hyper-V resource revision changed');
   const journal={vmId:record.vmId,sid:record.sid,hostBinding:record.hostBinding,revision:(previous?.revision??0)+1,previousSha256:previous?createHash('sha256').update(JSON.stringify(previous)).digest('hex'):null,identitySha256:before.identitySha256,diskSha256:before.diskSha256,configurationSha256:before.configurationSha256,beforeSha256:before.configurationSha256,actualValues:before.values,originalEnrollmentSha256:createHash('sha256').update(JSON.stringify(record)).digest('hex'),requested,state:'pending'};
   const file=path.win32.join(this.root,'resources.json');const publish=async()=>{const temp=path.win32.join(this.root,randomUUID()+'.tmp');await fs.promises.writeFile(temp,JSON.stringify(journal),{flag:'wx',mode:0o600});await fs.promises.rename(temp,file);};await publish();
   try{await this.execute('resources',record,requested);const after=await this.resourceSnapshot(record);
    if(after.state!=='Off'||after.identitySha256!==before.identitySha256||after.diskSha256!==before.diskSha256||JSON.stringify(after.values)!==JSON.stringify(requested))throw Error('Original Hyper-V resource readback differs');
    journal.actualValues=after.values;journal.configurationSha256=after.configurationSha256;journal.state='settled';await publish();
   }catch(error){journal.state='failed';await publish();throw error;}
  }finally{this.busy=false;}return this.readResources();
 }
 async readUpdatePreservation():Promise<Awaited<ReturnType<CustomerWindowsCustody['readUpdatePreservation']>>>{throw Error('Hyper-V updates require a native preservation contract');}
 async openUiRelay(user:CustomerWindowsGuestUser,passwordFile:string){
  const record=await this.record();if(!record)throw Error('Original enrolled Hyper-V computer required');
  const scripts=await this.scripts();
  const startedAt=Date.now();let diagnostic='';
  const child=spawn(customerWindowsPowerShell(),['-NoLogo','-NoProfile','-NonInteractive','-WindowStyle','Hidden','-File',path.win32.join(scripts,'hyperv-ui.ps1')],{windowsHide:true,env:customerWindowsPowerShellEnvironment(),stdio:['pipe','pipe','pipe']});
  child.stderr.on('data',chunk=>{const text=chunk.toString();if(diagnostic.length<8192)diagnostic+=text;
   if(process.env.NODE_ENV==='development'){const progress=[...text.matchAll(/NativeStreamProgress=([0-9]+):([0-9]+):([0-9]+)/g)].at(-1);if(progress)fs.writeFileSync(path.win32.join(this.root,'development-native-stream-progress.json'),JSON.stringify({received:Number(progress[1]),forwarded:Number(progress[2]),returned:Number(progress[3])}),{mode:0o600});}
  });
  child.once('close',code=>{if(process.env.NODE_ENV!=='development')return;const stages=[...diagnostic.matchAll(/HyperVUiStage=([a-z-]+)/g)].map(match=>match[1]);const failure=/HyperVUiFailure=([A-Za-z]+Exception):([0-9]+):(-?[0-9]+)/.exec(diagnostic);fs.writeFileSync(path.win32.join(this.root,'development-hyperv-ui-'+Date.now()+'.json'),JSON.stringify({kind:'aglit-development-hyperv-ui-v1',elapsedMs:Date.now()-startedAt,exitCode:code,stages,failure:failure?{nativeClass:failure[1],line:Number(failure[2]),nativeCode:Number(failure[3])}:null}),{flag:'wx',mode:0o600});});
  const packet=Buffer.from(JSON.stringify({action:'ui',root:this.root,record,options:{user,passwordFile}})+'\n');child.stdin.on('error',()=>{});child.stdin.write(packet,()=>packet.fill(0));
  return child;
 }
 /** Fixed loopback source transport; never exposed to renderer actions. */
 async openDevelopmentRelay(user:CustomerWindowsGuestUser,passwordFile:string){
  this.deps.assertRuntime();if(!getWindowsDevelopmentSourceCapability())throw Error('Native development source context required');
  const record=await this.record();if(!record||record.phase!=='setup')throw Error('Original enrolled source VM required');
  const scripts=await this.scripts();
  const child=spawn(customerWindowsPowerShell(),['-NoLogo','-NoProfile','-NonInteractive','-WindowStyle','Hidden','-File',path.win32.join(scripts,'hyperv-development-forward.ps1')],{windowsHide:true,env:customerWindowsPowerShellEnvironment(),stdio:['pipe','pipe','pipe']});
  child.stderr.resume();child.stdin.on('error',()=>{});
  const packet=Buffer.from(JSON.stringify({action:'development-source',root:this.root,record,options:{user,passwordFile}})+'\n');child.stdin.write(packet,()=>packet.fill(0));return child;
 }
 async runGuestProgram(user:CustomerWindowsGuestUser,passwordFile:string,source:string,data:object,scope:{guestHardwareId:string;guestSid:string|null},timeout:number,signal?:AbortSignal){
  const record=await this.record();if(!record||scope.guestHardwareId!==record.vmId||source.length<1||source.length>131072||JSON.stringify(data).length>4*1024**2)throw Error('Bounded original guest operation required');
  try{return await this.execute('run',record,{user,passwordFile,source,data,scope,timeoutMs:Math.min(timeout,1500000)},timeout+35000,signal);}catch(error){
   if(process.env.NODE_ENV==='development'){
    const index=Number(error instanceof Error?error.message.match(/:guard(-?[0-9]+)/)?.[1]:NaN);
    const guards=[...source.matchAll(/throw '([A-Za-z0-9 .;:_/-]{1,160})'/g)].map(match=>match[1]);
    const detail={kind:'guest-program-failure',sourceSha256:createHash('sha256').update(source).digest('hex'),native:error instanceof Error?error.message.match(/([A-Za-z]+Exception:[0-9]+:guard-?[0-9]+)/)?.[1]??null:null,guard:Number.isInteger(index)&&index>=0?guards[index]??null:null};
    fs.writeFileSync(path.win32.join(this.root,'development-guest-program-failure-'+Date.now()+'.json'),JSON.stringify(detail),{flag:'wx',mode:0o600});
    console.error(JSON.stringify(detail));
   }throw error;
  }
 }
 async guestControl(args:readonly string[],input?:Buffer,timeout=30000,signal?:AbortSignal):Promise<string>{
  const record=await this.record();if(!record)throw Error('Owned Hyper-V guest required');
  const value=(name:string)=>{const at=args.indexOf(name);if(at<0||at+1>=args.length)throw Error('Fixed native guest operation required');return args[at+1];};
  const user=value('--username'),passwordFile=value('--passwordfile');

  if(args[0]==='copyto'&&args.includes('--no-replace')&&args.length===8)return this.execute('copy',record,{user,passwordFile,source:args[6],destination:args[7]},timeout,signal);
  throw Error('Known native Hyper-V guest operation required');
 }
}
