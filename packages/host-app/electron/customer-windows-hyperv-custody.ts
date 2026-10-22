import {customerWindowsHyperVUiCommand} from './customer-windows-hyperv-ui-program';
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
import provisionScript from '../../../scripts/vm/windows/provision-windows-virtual-disk.ps1';

type Record=CustomerWindowsGuestRecord&{hypervId:string|null};
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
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
  const facts=await this.native();const file=path.win32.join(this.root,'current.json');
  const stat=await fs.promises.lstat(file).catch(error=>{if(error.code==='ENOENT')return null;throw error;});if(!stat)return null;
  if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1||stat.size>4096)throw Error('Private Hyper-V record required');
  const v=JSON.parse(await fs.promises.readFile(file,'utf8')) as Record;
  if(Object.keys(v).sort().join(',')!=='hostBinding,hypervId,imageSha256,installationId,kind,phase,sid,vmId'||v.kind!=='customer-windows-guest-v1'||v.sid!==facts.sid||v.hostBinding!==facts.hostBinding||!uuid.test(v.installationId)||!uuid.test(v.vmId)||!(v.hypervId===null||uuid.test(v.hypervId))||!['creating','setup'].includes(v.phase)||!/^[a-f0-9]{64}$/.test(v.imageSha256))throw Error('Original native Hyper-V record required');
  return v;
 }
 private async write(record:Record){
  const file=path.win32.join(this.root,randomUUID()+'.tmp');await fs.promises.writeFile(file,JSON.stringify(record),{flag:'wx',mode:0o600});await fs.promises.rename(file,path.win32.join(this.root,'current.json'));
 }
 private async execute(action:string,record:Record,options:object={kind:'native'},timeout=30000,signal?:AbortSignal):Promise<string>{
  await this.native();signal?.throwIfAborted();
  const result=await new Promise<string>((resolve,reject)=>{
   const child=spawn(customerWindowsPowerShell(),['-NoLogo','-NoProfile','-NonInteractive','-Command',customerWindowsHyperVProgram],{windowsHide:true,env:customerWindowsPowerShellEnvironment(),stdio:['pipe','pipe','pipe']});
   let output='';let bytes=0;let failed=false;
   const timer=setTimeout(()=>{failed=true;child.kill();},timeout);
   child.stdout.on('data',chunk=>{bytes+=chunk.length;if(bytes>8*1024**2){failed=true;child.kill();}else output+=chunk.toString();});
   let diagnostic='';child.stderr.on('data',chunk=>{if(diagnostic.length<16384)diagnostic+=chunk.toString();});child.stdin.on('error',()=>{});
   child.once('error',()=>{clearTimeout(timer);reject(Error('Native Hyper-V operation unavailable'));});
   child.once('close',code=>{clearTimeout(timer);if(code!==0&&process.env.NODE_ENV==='development')fs.writeFileSync(path.win32.join(this.root,'development-hyperv-'+action+'-'+Date.now()+'.log'),diagnostic,{flag:'wx',mode:0o600});code===0&&!failed?resolve(output.trim()):reject(Error('Mini computer operation failed; existing machines preserved'));});
   child.stdin.end(JSON.stringify({action,root:this.root,record,options}));
  });
  signal?.throwIfAborted();return result;
 }
 async create():Promise<CustomerWindowsGuestRecord|null>{
  if(this.busy)throw Error('Mini computer setup is already active');this.busy=true;
  try{
   const facts=await this.native();if(await this.record())throw Error('Existing mini computer preserved');
   const elevated=await runCustomerWindowsVerification(String.raw`$p=New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent());[Console]::Write($p.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator))`);
   if(elevated!=='True')throw Error('Windows administrator approval is required for Hyper-V setup');
   if(!facts.hypervisorPresent||facts.hypervState!==1)throw Error('Enable Hyper-V and restart Windows before setup');
   const media=await this.deps.selectWindowsImage();if(!media)return null;
   const source=await fs.promises.lstat(media.path);if(!source.isFile()||source.isSymbolicLink()||source.nlink!==1||source.size<1024**3||source.size>16*1024**3||!path.win32.isAbsolute(media.path)||!/^[a-f0-9]{64}$/.test(media.sha256))throw Error('Verified Windows installation image required');
   const hash=createHash('sha256');for await(const bytes of fs.createReadStream(media.path,{highWaterMark:4*1024**2}))hash.update(bytes);if(hash.digest('hex')!==media.sha256)throw Error('Windows image changed');
   const record:Record={kind:'customer-windows-guest-v1',sid:facts.sid,hostBinding:facts.hostBinding,installationId:randomUUID(),vmId:randomUUID(),hypervId:null,phase:'creating',imageSha256:media.sha256};
   await this.deps.assertConsent('create-mini-computer',record.vmId);
   const capacity=await fs.promises.statfs(this.root);if(capacity.bavail*capacity.bsize<source.size+64*1024**3)throw Error('Free more space before mini computer setup');
   await this.write(record);
   const target=path.win32.join(this.root,'installation.iso');await fs.promises.copyFile(media.path,target,fs.constants.COPYFILE_EXCL);
   const copied=createHash('sha256');for await(const bytes of fs.createReadStream(target,{highWaterMark:4*1024**2}))copied.update(bytes);if(copied.digest('hex')!==record.imageSha256)throw Error('Copied Windows image changed');
   await ensureCustomerWindowsPrivateDirectory(path.win32.join(this.root,'machines',record.installationId),true);
   const created=JSON.parse(await this.execute('create',record,{cpuCount:Math.min(4,os.cpus().length),memoryMiB:os.freemem()>=12*1024**3?8192:4096},120000));
   if(!uuid.test(created.hypervId)||!uuid.test(created.vmId))throw Error('Actual Hyper-V creation identity required');
   record.hypervId=created.hypervId;record.vmId=created.vmId;record.phase='setup';await this.write(record);
   return Object.freeze({...record});
  }finally{this.busy=false;}
 }
 async ownerRecord():Promise<Readonly<CustomerWindowsGuestRecord>>{const record=await this.record();if(!record||record.phase!=='setup')throw Error('Owned Windows mini computer required');await this.execute('inspect',record);return Object.freeze({...record});}
 async ownedPaths(){const record=await this.ownerRecord();return{root:this.root,machine:path.win32.join(this.root,'machines',record.installationId),image:path.win32.join(this.root,'installation.iso')};}
 async savedState(){const record=await this.record();return record?{state:record.phase,vmId:record.vmId}:{state:'new' as const};}
 async inspect():Promise<{state:'new'|'creating'|'setup';vmId?:string;runtime?:'running'|'stopped'}>{const record=await this.record();if(!record)return{state:'new'};if(record.phase==='creating')return{state:'creating',vmId:record.vmId};const result=JSON.parse(await this.execute('inspect',record));return{state:'setup',vmId:record.vmId,runtime:result.state==='Running'?'running':'stopped'};}
 async prepareUnattended(passwordFile:string,user:CustomerWindowsGuestUser,signal?:AbortSignal,retry=false){
  const record=await this.record();if(!record||record.phase!=='setup')throw Error('New Hyper-V computer required');
  if(path.win32.dirname(passwordFile).toLowerCase()!==this.root.toLowerCase()||!/^guest-password-[a-f0-9-]{36}\.tmp$/.test(path.win32.basename(passwordFile)))throw Error('Private generated guest password required');
  const st=await fs.promises.lstat(passwordFile);if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1||st.size<6||st.size>256)throw Error('Private guest password file required');
  await this.execute('prepare',record,{passwordFile,user,provisionScript},25*60*1000,signal);
 }
 async recordUnattendedPreparation(){const paths=await this.ownedPaths();const p=JSON.parse(await fs.promises.readFile(path.win32.join(paths.machine,'native-preparation.json'),'utf8'));if(p.state!=='prepared')throw Error('Completed native Hyper-V preparation required');}
 async retireAnswerMedia(_signal?:AbortSignal){await this.recordUnattendedPreparation();}
 async open(display:'separate'|'headless'='separate'){
  if(!['separate','headless'].includes(display))throw Error('Known mini computer display required');const record=await this.record();if(!record)throw Error('Original Hyper-V computer required');await this.recordUnattendedPreparation();await this.deps.assertConsent('open-mini-computer',record.vmId);await this.execute('open',record,undefined,60000);
 }
 async stop(beforeStop?:()=>Promise<unknown>){const record=await this.record();if(!record)return;await this.deps.assertConsent('stop-mini-computer',record.vmId);await beforeStop?.();await this.execute('stop',record,undefined,90000);}
 async readControlState():Promise<'running'|'stopped'|'unavailable'>{const record=await this.record();if(!record)return'unavailable';const result=JSON.parse(await this.execute('inspect',record));return result.state==='Running'?'running':['Off','Saved'].includes(result.state)?'stopped':'unavailable';}
 async readResources():Promise<CustomerVmResourceState>{const record=await this.record();if(!record)throw Error('Owned Hyper-V computer required');const result=JSON.parse(await this.execute('inspect',record));return{values:{cpuCount:result.cpuCount,memoryMiB:result.memoryMiB,display:null},limits:{...customerVmResourceLimits(os.cpus().length,os.totalmem()),memoryMinMiB:4096},stopped:result.state==='Off',editable:false,revision:0,changeUnavailableReason:'native-restart-recovery-unavailable'};}
 async saveResources(value:unknown):Promise<CustomerVmResourceState>{parseCustomerVmResources(value,{...customerVmResourceLimits(os.cpus().length,os.totalmem()),memoryMinMiB:4096});throw Error('Hyper-V resource editing requires native transaction recovery');}
 async readUpdatePreservation():Promise<Awaited<ReturnType<CustomerWindowsCustody['readUpdatePreservation']>>>{throw Error('Hyper-V updates require a native preservation contract');}
 async openUiRelay(user:CustomerWindowsGuestUser,passwordFile:string){
  const record=await this.record();if(!record)throw Error('Original enrolled Hyper-V computer required');
  const child=spawn(customerWindowsPowerShell(),['-NoLogo','-NoProfile','-NonInteractive','-Command',customerWindowsHyperVUiCommand],{windowsHide:true,env:customerWindowsPowerShellEnvironment(),stdio:['pipe','pipe','ignore']});
  const packet=Buffer.from(JSON.stringify({action:'ui',root:this.root,record,options:{user,passwordFile}})+'\n');child.stdin.on('error',()=>{});child.stdin.write(packet,()=>packet.fill(0));
  return child;
 }
 async guestControl(args:readonly string[],input?:Buffer,timeout=30000,signal?:AbortSignal):Promise<string>{
  const record=await this.record();if(!record)throw Error('Owned Hyper-V guest required');
  const value=(name:string)=>{const at=args.indexOf(name);if(at<0||at+1>=args.length)throw Error('Fixed native guest operation required');return args[at+1];};
  const user=value('--username'),passwordFile=value('--passwordfile');
  if(args[0]==='run')return this.execute('run',record,{user,passwordFile,encoded:value('-EncodedCommand'),input:(input??Buffer.alloc(0)).toString('base64')},timeout,signal);
  if(args[0]==='copyto'&&args.includes('--no-replace')&&args.length===8)return this.execute('copy',record,{user,passwordFile,source:args[6],destination:args[7]},timeout,signal);
  throw Error('Known native Hyper-V guest operation required');
 }
}
