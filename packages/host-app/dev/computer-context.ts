// One source-development runtime per original native computer profile.
import {BrowserWindow,dialog,shell} from 'electron';
import {parseComputerSetupInput,computerSetupTermUrl} from '../../host-setup-shared/src/contracts/customer-computer-setup';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {execFileSync} from 'node:child_process';
import {CustomerMacVendorConsumer} from '../electron/customer-mac-vendor-consumer';
import {installCustomerTartRuntime,customerVendorTartRelease,customerTartRelease} from '../electron/customer-tart-runtime';
import {createCustomerLocalOsOwner,sameLocalOsSession} from '../electron/customer-local-os-owner';
import {createCustomerControllerStorage} from '../electron/customer-controller-storage';
import {customerLocalSetupStorage,parseCustomerLocalDraft} from '../electron/customer-local-setup-storage';
import {detectCustomerAccounts,type CustomerAccountDetection} from '../electron/customer-account-discovery';
import {mountCustomerControllerAccounts} from '../electron/customer-controller-accounts';
import {inspectCustomerHostPlatform} from '../electron/customer-host-platform';
import {LocalMacGuestController} from '../electron/local-mac-guest';
import type {CustomerHostProductConnection} from '../electron/customer-host-sdk';
import type {CustomerHostComputerContext} from '../electron/customer-host-computers';
import type {CustomerHostVmControlState} from '../../host-setup-shared/src/contracts/customer-host-vm-control';
import {customerDefaultEmployeeName} from '../../host-setup-shared/src/contracts/customer-local-setup-contract';
import {customerVmResourceLimits,parseCustomerVmResources} from '../../host-setup-shared/src/contracts/customer-vm-resources';
import {parseCustomerOAuthAccountRequest,customerOAuthProviders,type CustomerOAuthAccountView} from '../../host-setup-shared/src/contracts/customer-oauth-account';
import {developmentGuestRuntime} from './guest-runtime';
import {prepareDevelopmentGuestPrerequisites} from './guest-prerequisites';
import {assertDevelopmentVendorBootstrapSource} from './vendor-bootstrap-source';

export interface DevelopmentComputerContext extends CustomerHostComputerContext {
  readonly storage: ReturnType<typeof createCustomerControllerStorage>;
  readonly consumer: CustomerMacVendorConsumer;
  connection(): CustomerHostProductConnection | undefined;
  sourceUiOrigin():Readonly<{origin:string}>|undefined;
  assertOwner(): Promise<void>;
  request(request: unknown): Promise<unknown>;
  assertCloseReady(): Promise<void>;
  freeze(): Promise<void>;
}

export function openDevelopmentComputerContext(deps:{
  profile:string;resources:string;oauthLibraryPath:string;accountsOnly:boolean;
  assertDevelopment():void;window():BrowserWindow;
  show(setup:boolean):Promise<void>;changed():void;
}):DevelopmentComputerContext {
const {profile,resources}=deps;
const assertDevelopment=()=>{
 deps.assertDevelopment();const s=fs.lstatSync(profile);
 if(!s.isDirectory()||s.isSymbolicLink()||s.uid!==process.getuid?.()||(s.mode&0o077)||fs.realpathSync(profile)!==profile)throw Error('Original private development computer profile required');
};
assertDevelopment();
const cancellation=new AbortController(),owner=createCustomerLocalOsOwner(profile,assertDevelopment);
const storage=createCustomerControllerStorage(profile,assertDevelopment),configuration=customerLocalSetupStorage(storage,owner);
const accounts=mountCustomerControllerAccounts(assertDevelopment,{profile,oauthLibraryPath:deps.oauthLibraryPath});
const assertOwner=async(expected:Awaited<ReturnType<typeof owner>>)=>{assertDevelopment();if(!sameLocalOsSession(expected,await owner()))throw Error('Development owner changed');};
let detectedAccounts:CustomerAccountDetection[]=[],phase:string|undefined,modelAccounts:CustomerOAuthAccountView[]=[];
let busy=false,closed=false,product:CustomerHostProductConnection|undefined;
let activationWork:{stage:'prerequisites'|'runtime';settled:Promise<void>}|undefined;
const invalidations=new Set<()=>void>();
const recordModelAccount=(view:CustomerOAuthAccountView)=>{modelAccounts=[...modelAccounts.filter(account=>account.provider!==view.provider),view];detectedAccounts=[...detectedAccounts.filter(account=>account.provider!==view.provider),{provider:view.provider,status:view.status==='connected'&&view.models.length?'available':view.status==='sign-in-required'?'missing':'unavailable',source:'protected-local-login'}];};
const consumer=new CustomerMacVendorConsumer({profile,resources,signal:cancellation.signal,developmentCpuChanges:true,
 storage,owner,
 assertPublisher:async()=>assertDevelopment(),
 tart:async(vmId,live,signal,existing)=>{
  const verify=async(file:string,bundle:string|undefined,versions:readonly string[])=>{
   await live();if(signal.aborted)throw Error('Development setup cancelled');
   const requirement='=identifier "com.github.cirruslabs.tart" and anchor apple generic and certificate leaf[subject.OU] = "9M2P8L4D89"';
   const real=fs.realpathSync(file);
   execFileSync('/usr/bin/codesign',['--verify',...(bundle?['--deep']:[]),'--strict','-R',requirement,bundle??real],{timeout:15000,stdio:'pipe'});
   execFileSync('/usr/sbin/spctl',['--assess','--type','execute',bundle??real],{timeout:15000,stdio:'pipe'});
   const version=execFileSync(real,['--version'],{timeout:15000,encoding:'utf8'}).trim();
   if(!versions.includes(version))throw Error('Reviewed official Tart version required');
   await live();return real;
  };
  if(existing){
   const bundle=existing.tart.endsWith('/Contents/MacOS/tart')?path.resolve(existing.tart,'../../..'):undefined;
   return verify(existing.tart,bundle,[customerTartRelease.version,customerVendorTartRelease.version]);
  }
  const selected=await storage.get<{appBundle:string}>('development-vm-runtime',customerVendorTartRelease.version);
  if(selected)try{return await verify(path.join(selected.appBundle,'Contents/MacOS/tart'),selected.appBundle,[customerVendorTartRelease.version]);}catch{await live();}
  const root=path.join(profile,'vm-runtime');fs.mkdirSync(root,{recursive:true,mode:0o700});
  const bundle=await installCustomerTartRuntime({root,release:customerVendorTartRelease,signal,assertLive:live,
   progress:downloadedBytes=>{phase='Downloading the VM engine…';console.log(JSON.stringify({development:true,vmId,phase,downloadedBytes}));},
   verifyAndSave:async appBundle=>{await verify(path.join(appBundle,'Contents/MacOS/tart'),appBundle,[customerVendorTartRelease.version]);await live();await storage.put('development-vm-runtime',customerVendorTartRelease.version,{appBundle});}});
  return verify(path.join(bundle,'Contents/MacOS/tart'),bundle,[customerVendorTartRelease.version]);
 },progress:value=>{phase=value.phase;console.log(JSON.stringify({development:true,...value}));}});
const guestRuntime=developmentGuestRuntime({profile,resources,consumer,owner,configuration,signal:cancellation.signal,assertDevelopment});
const controller=new LocalMacGuestController(()=>{for(const listener of invalidations)listener();deps.changed();},guestRuntime.authority);
const publish=(active:Awaited<ReturnType<LocalMacGuestController['start']>>)=>{
 product={url:active.url,token:active.token,isLive:()=>controller.getStatus().state==='ready'&&Boolean(guestRuntime.sourceUiOrigin()),onInvalidated:listener=>{invalidations.add(listener);return()=>{invalidations.delete(listener);};}};
 deps.changed();
};
type ActivationState={version:1;installationId:string;vmId:string;state:'failed'|'cleared'|'stopped';reason:'prerequisites'|'runtime'|null};
async function activationState(vmId:string){
 const value=await storage.get<ActivationState>('customer-development-activation-v1','current');if(!value)return;
 const principal=await owner();
 if(typeof value!=='object'||Array.isArray(value)||Object.keys(value).sort().join(',')!=='installationId,reason,state,version,vmId'||
  value.version!==1||value.installationId!==principal.installationId||value.vmId!==vmId||
  !(['cleared','stopped'].includes(value.state)&&value.reason===null||value.state==='failed'&&['prerequisites','runtime'].includes(value.reason as string)))throw Error('Original development activation status required');
 return value;
}
async function saveActivationState(vmId:string,state:ActivationState['state'],reason:ActivationState['reason']){
 const principal=await owner(),current=await consumer.current();if(current?.vmId!==vmId)throw Error('Original development activation changed');
 await storage.put('customer-development-activation-v1','current',{version:1,installationId:principal.installationId,vmId,state,reason});
}
const assertIdle=()=>{assertDevelopment();if(closed||busy)throw Error('Finish the current computer operation first');};
async function control():Promise<CustomerHostVmControlState>{
 const record=await consumer.current();if(!record||record.state!=='enrolled')return{state:'unavailable',canStart:false,canStop:false,canRestart:false};
 const state=await consumer.readResources();return{state:state.stopped?'stopped':'running',canStart:!busy&&state.stopped,canStop:!busy&&!state.stopped,canRestart:!busy&&!state.stopped};
}
async function shutdown(){
 assertIdle();busy=true;
 try{const record=await consumer.current();if(!record||record.state!=='enrolled')throw Error('Finish the original computer setup before shutting it down');await controller.stop();await consumer.shutdownOriginal(record);await saveActivationState(record.vmId,'stopped',null);phase='Your mini computer is stopped.';product=undefined;deps.changed();}
 finally{busy=false;}
}
async function assertCloseReady(){if(closed)return;assertIdle();const record=await consumer.current();if(record&&record.state!=='enrolled')await consumer.assertCancelledSetupQuiescent();}
async function freeze(){
 if(closed)return;await assertCloseReady();busy=true;
 try{const record=await consumer.current();await guestRuntime.dispose();if(record?.state==='enrolled'){const state=await consumer.readResources();if(!state.stopped)await consumer.suspendOriginal(record);}await controller.stop();product=undefined;deps.changed();}
 finally{busy=false;}
}
async function request(request:unknown){
 if(!request||typeof request!=='object'||Array.isArray(request))throw Error('Closed development setup request required');
 const fields=request as Record<string,unknown>,{action,input}=fields;
 if(Object.keys(fields).some(key=>!['action','input'].includes(key))||typeof action!=='string'||
  !['state','detect-accounts','save','connect-provider','oauth-provider','create-vm','open-setup-terms','open-vm-setup','vm-instructions','enroll-vm','activate-vm','stop-vm','open-devices','check-native-setup','read-vm-control','start-vm','restart-vm','read-resources','save-resources','stop-for-resources'].includes(action)||
  !['save','connect-provider','oauth-provider','enroll-vm','save-resources','create-vm','open-setup-terms'].includes(action)&&input!==undefined)throw Error('Unknown development action');
 if(deps.accountsOnly&&!['state','detect-accounts','save','connect-provider','oauth-provider'].includes(action))throw Error('This development run is limited to model accounts');
 if(action==='save')parseCustomerLocalDraft(input);
 if(action==='oauth-provider')parseCustomerOAuthAccountRequest(input);
 if(action==='connect-provider'&&(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).sort().join(',')!=='provider,source'||(input as Record<string,unknown>).provider!=='codex'||(input as Record<string,unknown>).source!=='new-login'))throw Error('Codex login required');
 if(action==='save-resources')parseCustomerVmResources(input,customerVmResourceLimits(os.cpus().length,os.totalmem()));
 const creation=action==='create-vm'?parseComputerSetupInput(input,'mac'):undefined;
 const termUrl=action==='open-setup-terms'?computerSetupTermUrl(input,'mac'):undefined;
 assertDevelopment();if(closed)throw Error('Development computer has closed');
 if(action==='state'){
  const record=await consumer.current(),runtime=controller.getStatus();
  const activation=record&&!busy?await activationState(record.vmId):undefined;
  const failed=record&&!busy&&runtime.state!=='ready'&&activation?.state==='failed';
  const stopped=!busy&&runtime.state==='stopped'&&activation?.state==='cleared';
  const manuallyStopped=Boolean(record?.state==='enrolled'&&!busy&&runtime.state==='stopped'&&activation?.state==='stopped'&&(await consumer.readResources()).stopped);
  const native=failed||stopped||manuallyStopped?{}:await guestRuntime.state();
  return{localSetupAvailable:true,configurationAvailable:true,platform:await inspectCustomerHostPlatform(),detectedAccounts,modelAccounts,draft:await configuration.read(),vm:{...(manuallyStopped?{manuallyStopped:true}:{}),state:busy&&record?.state!=='enrolled'?'creating':!record?'new':record.state==='enrolled'?'enrolled':'setup',setupMethod:'vendor',...(record?{vmId:record.vmId}:{}),...(record?.state==='interrupted'&&!busy?{phase:'Setup was interrupted. Your mini computer is preserved.'}:phase?{phase}:{}),...native,...(failed?{configuration:{state:'error'}}:{}),runtime}};
 }
 if(action==='read-vm-control')return control();
 if(action==='read-resources')return consumer.readResources();
 if(action==='save-resources'||action==='stop-for-resources')throw Error('Mac VM resource changes require native restart recovery');
 if(action==='open-vm-setup'&&busy){
  const record=await consumer.current();
  if(record?.state!=='enrolled')throw Error('Finish enrolling the original mini computer before opening it');
  return consumer.openSetup(cancellation.signal);
 }
 if(action==='stop-vm'&&busy){
  const attempt=activationWork;
  if(attempt?.stage==='prerequisites')throw Error('Finish the current setup prerequisite before stopping. Your mini computer is preserved.');
  let stopped=await consumer.cancelOwnedSetup();
  if(!stopped){
   await controller.stop();await attempt?.settled;
   const record=await consumer.current();
   if(record?.state==='enrolled'){
    await consumer.shutdownOriginal(record);
    await saveActivationState(record.vmId,'stopped',null);
    product=undefined;deps.changed();stopped=true;
   }
  }
  if(stopped)phase='Setup stopped. Your mini computer is preserved.';
  return{stopped};
 }
 assertIdle();busy=true;
 try{
  if(action==='open-setup-terms'){await shell.openExternal(termUrl!);return{opened:true};}
  if(action==='detect-accounts'){const principal=await owner();detectedAccounts=await detectCustomerAccounts({principal,assertLive:assertOwner,signal:cancellation.signal});modelAccounts=[];for(const provider of customerOAuthProviders){if(!accounts.listExisting(principal.installationId).some(account=>account.provider===provider))continue;recordModelAccount({provider,status:'unavailable',models:[]});try{recordModelAccount(await accounts.oauthAccount(principal,provider,'refresh',cancellation.signal,assertOwner));}catch{await assertOwner(principal);cancellation.signal.throwIfAborted();}}return{success:true};}
  if(action==='save'){const draft=parseCustomerLocalDraft(input),principal=await owner();for(const provider of draft.providers){if(provider==='codex')continue;recordModelAccount({provider,status:'unavailable',models:[]});const view=await accounts.oauthAccount(principal,provider,'refresh',cancellation.signal,assertOwner);recordModelAccount(view);if(view.status!=='connected'||!view.models.length||(draft.primaryProvider===provider&&!view.models.some(model=>model.id===draft.model)))throw Error('Choose an available model from your connected account');}return await configuration.save(input);}
  if(action==='oauth-provider'){const inputValue=parseCustomerOAuthAccountRequest(input);recordModelAccount({provider:inputValue.provider,status:'unavailable',models:[]});const result=await accounts.oauthAccount(await owner(),inputValue.provider,inputValue.mode,cancellation.signal,assertOwner);recordModelAccount(result);return result;}
  if(action==='connect-provider'){
   const decision=await dialog.showMessageBox(deps.window(),{type:'question',message:'Sign in to Codex for this development VM?',detail:'The existing official Codex login flow stores a separate encrypted development copy. Existing guest logins stay unchanged.',buttons:['Cancel','Sign in'],cancelId:0,defaultId:0});
   if(decision.response!==1)throw Error('Sign-in cancelled');await accounts.signInCodex(await owner(),cancellation.signal,assertOwner);detectedAccounts=[{provider:'codex',status:'available',source:'protected-local-login'}];return{success:true};
  }
  if(action==='create-vm'){assertDevelopmentVendorBootstrapSource(resources);return await consumer.create(creation!.resources);}
  if(action==='check-native-setup'){await guestRuntime.validate();return{success:true};}
  if(action==='open-devices'){if(!product?.isLive?.())throw Error('Finish connecting the development mini computer first');await deps.show(false);return{opened:true};}
  const record=await consumer.current();if(!record)throw Error('Create the development VM first');
  if(action==='open-vm-setup')return await consumer.openSetup();
  if(action==='activate-vm'){
   const selection=await configuration.readReady();await saveActivationState(record.vmId,'cleared',null);phase='Starting your mini computer…';
   let complete!:()=>void;
   const attempt:{stage:'prerequisites'|'runtime';settled:Promise<void>}={stage:'prerequisites',settled:new Promise<void>(resolve=>{complete=resolve;})};
   activationWork=attempt;
   try{
    if(!guestRuntime.hasPrerequisites())guestRuntime.setPrerequisites(await prepareDevelopmentGuestPrerequisites({consumer,storage,owner,accounts,selection,signal:cancellation.signal,assertDevelopment,progress:value=>{phase=value;console.log(JSON.stringify({development:true,phase:value}));}}));
    attempt.stage='runtime';const active=await controller.start(consumer.options(record));publish(active);await deps.show(false);return{started:record.vmId};
   }catch(error){await saveActivationState(record.vmId,'failed',attempt.stage);phase='Setup couldn’t finish. Try again.';throw error;}
   finally{if(activationWork===attempt)activationWork=undefined;complete();}
  }
  if(action==='start-vm'||action==='restart-vm'){if(action==='restart-vm'){await controller.stop();await consumer.shutdownOriginal(record)}await consumer.activate(await owner());return{started:record.vmId};}
  if(action==='stop-vm'){await controller.stop();await consumer.shutdownOriginal(record);await saveActivationState(record.vmId,'stopped',null);phase='Your mini computer is stopped.';product=undefined;deps.changed();return{stopped:record.vmId};}
  throw Error('This local development step has not been connected yet');
 }finally{busy=false;}
}
return{storage,consumer,connection:()=>product,sourceUiOrigin:()=>{assertDevelopment();return closed?undefined:guestRuntime.sourceUiOrigin();},assertOwner:async()=>{await owner();},request,assertSelectionIdle:assertCloseReady,assertCloseReady,freeze,
 async describe(){assertDevelopment();const draft=await configuration.read();return{name:draft?.employeeName||customerDefaultEmployeeName,controls:await control()};},
 show:()=>deps.show(!product?.isLive?.()),shutdown,
 async dispose(){if(closed)return;await freeze();await consumer.dispose();accounts.dispose();cancellation.abort();closed=true;},
};
}
