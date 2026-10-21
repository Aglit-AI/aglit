// Development composition only; installation and setup use the shipping native helpers.
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID,createHash} from 'node:crypto';
import {spawn} from 'node:child_process';
import {dialog,type BrowserWindow} from 'electron';
import {CustomerMacVendorConsumer} from '../electron/customer-mac-vendor-consumer';
import {NativeCustomerMacGuestAuthority,type NativeCustomerGuestEnrollment} from '../electron/customer-mac-guest-authority';
import {installCustomerGuestApp,type CustomerGuestArtifact} from '../electron/customer-mac-guest-provisioning';
import {installCustomerGuestLocalOwner} from '../electron/customer-guest-local-owner';
import {copyCustomerGuestAccounts} from '../electron/customer-guest-account-copy';
import {bootstrapCustomerGuestNative} from '../electron/customer-guest-native-bootstrap';
import {startCustomerGuestModelSelection} from '../electron/customer-guest-model-selection';
import {requestCustomerGuestNativeValidation} from '../electron/customer-guest-native-validation';
import {parseCustomerGuestBaseline} from '../../host-setup-shared/src/contracts/customer-guest-baseline-contract';
import type {createCustomerLocalOsOwner} from '../electron/customer-local-os-owner';
import type {customerLocalSetupStorage} from '../electron/customer-local-setup-storage';
import type {mountCustomerControllerAccounts} from '../electron/customer-controller-accounts';

export function developmentGuestRuntime(deps:{profile:string;resources:string;consumer:CustomerMacVendorConsumer;
 owner:ReturnType<typeof createCustomerLocalOsOwner>;configuration:ReturnType<typeof customerLocalSetupStorage>;
 accounts:ReturnType<typeof mountCustomerControllerAccounts>;signal:AbortSignal;assertDevelopment():void;window():BrowserWindow}){
 let enrollment:NativeCustomerGuestEnrollment|undefined;
 let configuration:{state:'bootstrapping'|'installed'|'ready'|'error';agentId?:string}|undefined;
 let validation:Awaited<ReturnType<typeof requestCustomerGuestNativeValidation>>|undefined;
 let transport:Awaited<ReturnType<typeof startCustomerGuestModelSelection>>|undefined;
 let connection:{ssh:readonly string[];destination:string}|undefined;
 const baseline=()=>{
  deps.assertDevelopment();
  const value=parseCustomerGuestBaseline(JSON.parse(fs.readFileSync(path.join(deps.resources,'customer-native-guest.json'),'utf8')));
  if(value.kind!=='aglit-customer-native-guest-archive-v2'||!value.url.startsWith('https://github.com/Aglit-AI/desktop-app-release'))throw Error('Actual public native guest release required');
  return value;
 };
 const artifact=async():Promise<CustomerGuestArtifact>=>{
  const pin=baseline(),directory=path.join(deps.profile,'public-guest-runtime');
  fs.mkdirSync(directory,{recursive:true,mode:0o700});
  const file=path.join(directory,pin.sha256+'.zip');
  if(!fs.existsSync(file)){
   const fd=fs.openSync(file,'wx',0o600);let complete=false;
   try{
    await new Promise<void>((resolve,reject)=>{
     const child=spawn('/usr/bin/curl',['--disable','--fail','--silent','--show-error','--location','--proto','=https','--proto-redir','=https','--max-redirs','4','--max-time','1200','--max-filesize',String(pin.bytes),pin.url],{stdio:['ignore',fd,'ignore'],signal:deps.signal});
     child.once('error',reject);child.once('close',code=>code===0?resolve():reject(Error('Public guest runtime download failed')));
    });fs.fsyncSync(fd);complete=true;
   }finally{fs.closeSync(fd);if(!complete)fs.unlinkSync(file);}
  }
  const st=fs.lstatSync(file);if(!st.isFile()||st.isSymbolicLink()||st.uid!==process.getuid?.()||(st.mode&0o077)||st.nlink!==1||st.size!==pin.bytes)throw Error('Actual public guest runtime bytes required');
  const hash=createHash('sha256');for await(const chunk of fs.createReadStream(file))hash.update(chunk);
  if(hash.digest('hex')!==pin.sha256)throw Error('Public guest runtime differs from its native publication');
  return{file,sha256:pin.sha256,nativeBaseline:pin};
 };
 const live=async(expected:Readonly<NativeCustomerGuestEnrollment>)=>{
  deps.assertDevelopment();if(expected!==enrollment&&JSON.stringify(expected)!==JSON.stringify(enrollment))throw Error('Original development enrollment required');
  const record=await deps.consumer.current();if(!record||record.vmId!==expected.options.vmId)throw Error('Original development VM changed');
  await deps.consumer.assertLive(record,await deps.owner());
 };
 const authority=new NativeCustomerMacGuestAuthority({
  async resolve(vmId){
   const record=await deps.consumer.activate(await deps.owner());if(record.vmId!==vmId)throw Error('Original development VM required');
   if(!enrollment)enrollment=Object.freeze({owner:await deps.owner(),hostEnrollmentId:record.owner.hostBinding,restoreId:record.restoreId,
    vendorProvenance:deps.consumer.provenance(record),revision:randomUUID(),options:deps.consumer.options(record),artifact:await artifact(),publisherTeamId:'8DVJD3J343',expiresAt:Date.now()+24*60*60*1000});
   await live(enrollment);return enrollment;
  },assertLive:live,
  async confirmActivation(current){await live(current);const result=await dialog.showMessageBox(deps.window(),{type:'question',message:'Finish setting up this development mini computer?',detail:'Install the published Aglit runtime, Chrome and Codex inside the separate development VM, and use the Codex login selected in setup.',buttons:['Cancel','Set up apps'],defaultId:1,cancelId:0});return result.response===1;},
  onRevoked:()=>()=>{},
  async ownedVm(current){await live(current);const record=(await deps.consumer.current())!;return{privateAddress:(signal)=>deps.consumer.privateAddress(record,signal),stopOriginal:()=>deps.consumer.stopOriginal(record)};},
  async install(current,ssh,destination,signal){
   configuration={state:'bootstrapping'};const assertLive=()=>live(current);
   try{
    await installCustomerGuestApp(current.options.vmId,current.artifact,current.publisherTeamId,ssh,destination,assertLive,signal);
    await installCustomerGuestLocalOwner({enrollment:current,sshArgs:ssh,destination,signal,assertLive});
    const draft=await deps.configuration.readReady(),account=deps.accounts.list(current.owner.installationId).find(v=>v.provider==='codex');
    if(!account||draft.primaryProvider!=='codex'||!draft.model)throw Error('Connect Codex before finishing setup');
    await copyCustomerGuestAccounts({principal:current.owner,options:current.options,guestIp:destination.slice(destination.indexOf('@')+1),accounts:[{provider:'codex',accountId:account.id}],credential:(id,provider)=>deps.accounts.credential(current.owner.installationId,id,provider),signal,assertLive});
    const installed=await bootstrapCustomerGuestNative({enrollment:current,privateIp:destination.slice(destination.indexOf('@')+1),signal,assertLive,assertConsent:assertLive});
    transport=await startCustomerGuestModelSelection({enrollment:current,sshArgs:ssh,destination,signal,assertLive,assertOwner:deps.owner,provider:'codex',selectedAccountId:account.id,browserAccountId:account.id,employeeName:draft.employeeName,systemPrompt:draft.systemPrompt,model:draft.model});
    const selected=await transport.configuration;configuration={state:'installed',agentId:selected.agentId};connection={ssh,destination};
    console.log(JSON.stringify({development:true,vmId:current.options.vmId,nativeApps:installed.state,configuration:configuration.state}));
   }catch(error){configuration={state:'error'};throw error;}
  },async stop(){await transport?.close();transport=undefined;connection=undefined;},
 });
 const check=async(action:'start'|'status')=>{
  if(!enrollment||!connection)throw Error('Finish native app setup first');
  validation=await requestCustomerGuestNativeValidation({sshArgs:connection.ssh,destination:connection.destination,installationId:enrollment.owner.installationId,signal:deps.signal,assertLive:()=>live(enrollment!)},action);
  if(validation.state==='validated'&&configuration)configuration={...configuration,state:'ready'};
 };
 return{authority,async state(){if(validation?.state==='validating')await check('status');return{configuration,nativeValidation:validation};},async validate(){
  await check('start');
 },async dispose(){await transport?.close();}};
}
