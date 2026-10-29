import {app,safeStorage} from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {configureWindowsDevelopment,isCustomerHostRuntime} from './windows-runtime';
import {readCustomerWindowsNativeOwner} from '../electron/customer-windows-native';
import {ensureCustomerWindowsPrivateDirectory} from '../electron/customer-windows-guest-custody';
import {createCustomerWindowsRecordStorage} from '../electron/customer-windows-record-storage';
import {customerWindowsStorageRecord,parseCustomerWindowsStorageRecord} from '../../host-setup-shared/src/contracts/customer-windows-storage-record';
import {parseCustomerHostComputerCatalog} from '../../host-setup-shared/src/contracts/customer-host-computers';
import {recoverStoredCustomerLocalDraft} from '../electron/customer-local-setup-storage';
import {validCustomerWindowsGuestCredential} from '../electron/customer-windows-guest-credential-policy';

// One-time source-profile migration in the ORIGINAL unpackaged encryption
// context. No VM is started or rebound, and no credential is logged.
process.env.NODE_ENV='development';
async function main(){
 const selected=await configureWindowsDevelopment();await app.whenReady();
 const assertOwner=()=>{if(!isCustomerHostRuntime())throw Error('Original development profile required');};
 const owner=await readCustomerWindowsNativeOwner();
 const storage=createCustomerWindowsRecordStorage({profile:selected.profile,assertRuntime:assertOwner,encryption:safeStorage});
 const prefix=Buffer.from(customerWindowsStorageRecord.prefix,'ascii');
 const candidates=[
  ['customer-windows-setup-v1/choices.dpapi','customer-windows-setup-v1'],
  ['customer-windows-setup-v1/computers.dpapi','customer-windows-computer-catalog-v1'],
  ['customer-windows-openvmm-v1/guest-provisioning.dpapi','customer-windows-provisioning-v1'],
 ];
 const accounts=path.join(selected.profile,'customer-windows-accounts-v1');
 if(fs.existsSync(accounts)){
  await ensureCustomerWindowsPrivateDirectory(accounts);
  const files=fs.readdirSync(accounts);if(files.length>256)throw Error('Bounded original account directory required');
  for(const leaf of files){
   const kind=leaf==='codex-login.dpapi'?'customer-windows-codex-login-v1':/^index-[a-f0-9-]{36}\.dpapi$/.test(leaf)?'customer-windows-account-index-v1':/^[a-f0-9-]{36}\.dpapi$/.test(leaf)?'customer-windows-account-v1':null;
   if(kind)candidates.push(['customer-windows-accounts-v1/'+leaf,kind]);
  }
 }
 const keySets:Record<string,string[]>={
  'customer-windows-setup-v1':['draft','hostBinding','kind','sid'],
  'customer-windows-computer-catalog-v1':['catalog','hostBinding','kind','sid'],
  'customer-windows-account-index-v1':['accounts','hostBinding','kind','sid','vmId'],
  'customer-windows-account-v1':['accountId','credential','hostBinding','kind','provider','sid','vmId'],
  'customer-windows-codex-login-v1':['credential','hostBinding','kind','sid'],
  'customer-windows-provisioning-v1':['kind','sid','hostBinding','installationId','vmId','user','password','credentialPolicy','state','enrollment','signInMode','pendingPassword','activationTracking','activation'],
 };
 const stamp=(value:fs.Stats)=>[value.dev,value.ino,value.nlink,value.size,value.mtimeMs,value.ctimeMs].join(':');
 const readBuffers:Buffer[]=[];
 const planned:Array<{file:string;relative:string;original:Buffer;next:Buffer;stamp:string}>=[];
 try{
  // Validate the complete bounded migration before replacing any record.
  for(const [relative,kind] of candidates){
   const file=path.join(selected.profile,relative);if(!fs.existsSync(file))continue;
   await ensureCustomerWindowsPrivateDirectory(path.dirname(file));assertOwner();
   const before=fs.lstatSync(file);
   if(!before.isFile()||before.isSymbolicLink()||before.nlink!==1||before.size<1||before.size>400*1024||fs.realpathSync.native(file)!==file)throw Error('Original bounded storage file required');
   const original=fs.readFileSync(file);readBuffers.push(original);
   if(stamp(before)!==stamp(fs.lstatSync(file)))throw Error('Original storage file changed');
   if(original.subarray(0,prefix.length).equals(prefix)&&parseCustomerWindowsStorageRecord(JSON.parse(original.subarray(prefix.length).toString('utf8'))).encoding==='utf8'){original.fill(0);continue;}
   let text:string;
   try{text=storage.decodeString(original);}catch{original.fill(0);throw Error('Original encrypted storage could not decrypt; preserved without replacement');}
   const value=JSON.parse(text);
   const keys=Object.keys(value??{}).sort(),allowed=keySets[kind];
   if(!value||value.kind!==kind||value.sid!==owner.sid||value.hostBinding!==owner.hostBinding||keys.some(key=>!allowed.includes(key))||(kind!=='customer-windows-provisioning-v1'&&keys.join(',')!==[...allowed].sort().join(',')))throw Error('Original closed storage owner required');
   if(kind==='customer-windows-setup-v1')recoverStoredCustomerLocalDraft(value.draft);
   if(kind==='customer-windows-computer-catalog-v1')parseCustomerHostComputerCatalog(value.catalog);
   if(kind==='customer-windows-provisioning-v1'&&(!validCustomerWindowsGuestCredential(value)||!['prepared','enrolled'].includes(value.state)||typeof value.vmId!=='string'||typeof value.installationId!=='string'||value.state==='enrolled'&&(!value.enrollment||value.enrollment.hostBinding!==value.hostBinding||value.enrollment.installationId!==value.installationId||value.enrollment.vmId!=='aglit-'+value.vmId)))throw Error('Original VM enrollment required');
   const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
   const providers=['codex','claude','grok','gemini'];
   if(kind==='customer-windows-account-index-v1'&&(!uuid.test(value.vmId)||!value.accounts||typeof value.accounts!=='object'||Array.isArray(value.accounts)||Object.entries(value.accounts).some(([provider,id])=>!providers.includes(provider)||typeof id!=='string'||!uuid.test(id))))throw Error('Original closed account index required');
   if(kind==='customer-windows-account-v1'&&(!uuid.test(value.vmId)||!uuid.test(value.accountId)||!providers.includes(value.provider)||path.basename(relative)!==value.accountId+'.dpapi'))throw Error('Original scoped account required');
   if(kind==='customer-windows-account-v1'||kind==='customer-windows-codex-login-v1'){
    if(typeof value.credential!=='string'||!/^[A-Za-z0-9+/]+={0,2}$/.test(value.credential))throw Error('Original encoded credential required');
    const credential=Buffer.from(value.credential,'base64');try{if(credential.toString('base64')!==value.credential)throw Error('Canonical original credential required');const parsed=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(credential));if(!parsed||typeof parsed!=='object'||Array.isArray(parsed))throw Error('Original credential object required');}finally{credential.fill(0);}
   }
   planned.push({file,relative,original,next:storage.encodeString(text),stamp:stamp(before)});
  }
  if(planned.length){
   const backup=path.join(selected.profile,'development-storage-migration-'+randomUUID());await ensureCustomerWindowsPrivateDirectory(backup);
   const journal={kind:'aglit-source-storage-migration-v1',phase:'prepared',records:planned.map(row=>row.relative),originalEncryptedBackups:true,identitiesPreserved:true};
   fs.writeFileSync(path.join(backup,'migration.json'),JSON.stringify(journal),{flag:'wx',mode:0o600});
   const localState=path.join(selected.profile,'Local State');
   if(fs.existsSync(localState)){
    const stat=fs.lstatSync(localState);
    if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1||stat.size>1024*1024)throw Error('Original encryption context required');
    fs.copyFileSync(localState,path.join(backup,'Local State.original'),fs.constants.COPYFILE_EXCL);
   }
   for(let index=0;index<planned.length;index++){
    const row=planned[index],current=await readCustomerWindowsNativeOwner();assertOwner();
    if(current.sid!==owner.sid||current.hostBinding!==owner.hostBinding||stamp(fs.lstatSync(row.file))!==row.stamp||!fs.readFileSync(row.file).equals(row.original))throw Error('Original storage changed before migration');
    fs.writeFileSync(path.join(backup,index+'.encrypted'),row.original,{flag:'wx',mode:0o600});
    const temporary=row.file+'.'+randomUUID()+'.tmp';
    try{fs.writeFileSync(temporary,row.next,{flag:'wx',mode:0o600});fs.renameSync(temporary,row.file);}finally{if(fs.existsSync(temporary))fs.unlinkSync(temporary);}
   }
   const committed=path.join(backup,'committed.json');
   fs.writeFileSync(committed,JSON.stringify({...journal,phase:'committed'}),{flag:'wx',mode:0o600});
  }
  console.log(JSON.stringify({kind:'aglit-source-storage-migration-v1',migrated:planned.length,originalContext:'unpackaged',vmStarted:false}));
 }finally{for(const buffer of readBuffers)buffer.fill(0);for(const row of planned)row.next.fill(0);}
 app.quit();
}
void main().catch(()=>{console.error('Original source storage migration failed; existing records were preserved');app.exit(1);});
