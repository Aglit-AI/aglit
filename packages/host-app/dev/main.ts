import {CUSTOMER_HOST_WINDOW_CSS,customerHostWindowOptions} from '../electron/customer-host-window';
import { customerProfilePlatformAdapter } from '../electron/customer-profile-platform-adapter';
// Development-only entry. Runs the production vendor VM engine with its own
// native owner and persistent private profile. Managed attachment is explicit.
import {app,BrowserWindow,ipcMain,dialog,Menu,shell,net as electronNet} from 'electron';
import { hostDevelopmentRoot } from './profile';
import { backgroundDevelopment, boundBackgroundDevelopment, inspectDevelopmentPlatformAdapter } from './background';
import { parseComputerSetupInput, computerSetupTermUrl } from '../../host-setup-shared/src/contracts/customer-computer-setup';
import { recordComputerSetupTerms } from '../electron/customer-computer-setup-terms';
import { customerMiniComputerArgument } from '../../host-setup-shared/src/contracts/customer-mini-computers';
import { customerMiniComputers } from '../electron/customer-mini-computers';
import { customerMiniComputerMenu } from '../electron/customer-mini-computer-menu';

import {assertDevelopmentVendorBootstrapSource} from './vendor-bootstrap-source';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import {execFileSync} from 'node:child_process';
import {CustomerMacVendorConsumer} from '../electron/customer-mac-vendor-consumer';
import {installCustomerTartRuntime,customerVendorTartRelease,customerTartRelease} from '../electron/customer-tart-runtime';
import {createCustomerLocalOsOwner,sameLocalOsSession} from '../electron/customer-local-os-owner';
import {createCustomerControllerStorage} from '../electron/customer-controller-storage';
import {customerLocalSetupStorage,parseCustomerLocalDraft} from '../electron/customer-local-setup-storage';
import {detectCustomerAccounts,type CustomerAccountDetection} from '../electron/customer-account-discovery';
import {mountCustomerControllerAccounts} from '../electron/customer-controller-accounts';
import {inspectCustomerHostPlatform} from '../electron/customer-host-platform';
import {ManagedMacGuestAuthority} from '../electron/customer-managed-mac-adoption';
import {LocalMacGuestController} from '../electron/local-mac-guest';
import {mountCustomerHostSdk,type CustomerHostProductConnection} from '../electron/customer-host-sdk';
import {developmentGuestRuntime} from './guest-runtime';
import {prepareDevelopmentGuestPrerequisites} from './guest-prerequisites';
import {createManagedViewerRecovery} from '../electron/customer-managed-viewer-recovery';
import {parseCustomerOAuthAccountRequest,customerOAuthProviders,type CustomerOAuthAccountView} from '../../host-setup-shared/src/contracts/customer-oauth-account';
import {CUSTOMER_HOST_CONSOLE_ORIGIN,CUSTOMER_HOST_SOURCE_UI_PREFIX} from '../../host-setup-shared/src/contracts/customer-host-console';

if(app.isPackaged||process.env.NODE_ENV!=='development'||process.platform!=='darwin')throw Error('Unpackaged local development only');
const fresh=!process.argv.includes('--managed');
const miniComputer=customerMiniComputerArgument(process.argv);
if(!fresh&&miniComputer)throw Error('Managed development preserves its original mini computer');
const root=fresh?hostDevelopmentRoot():path.join(app.getPath('appData'),'Aglit Host Development Managed');
fs.mkdirSync(root,{recursive:true,mode:0o700});
let profile=miniComputer?customerMiniComputers(root,()=>{if(app.isPackaged)throw Error('Development only');}).read(miniComputer).profile:root;
const profileAt=process.argv.indexOf('--profile-id'),profileId=profileAt<0?undefined:process.argv[profileAt+1];
if(profileAt>=0&&(!fresh||miniComputer||!profileId||! /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(profileId)))throw Error('Separate development profile required');
const accountsOnly=process.argv.includes('--accounts-only');
if(profileId){profile=path.join(app.getPath('appData'),'Aglit Host Development '+profileId);fs.mkdirSync(profile,{recursive:true,mode:0o700});}
app.setPath('userData',profile);
const assertDevelopment=()=>{
 const s=fs.lstatSync(profile);
 if(app.isPackaged||app.getPath('userData')!==profile||!s.isDirectory()||s.isSymbolicLink()||s.uid!==process.getuid?.()||(s.mode&0o077)||fs.realpathSync(profile)!==profile)throw Error('Original private development profile required');
};
assertDevelopment();
if(!app.requestSingleInstanceLock())app.exit(1);
const at=process.argv.indexOf('--resources'),resources=process.argv[at+1];
if(at<0||!resources||!path.isAbsolute(resources))throw Error('Native bootstrap resources required');
const cancellation=new AbortController(),owner=createCustomerLocalOsOwner(profile,assertDevelopment);
const storage=createCustomerControllerStorage(profile,assertDevelopment),configuration=customerLocalSetupStorage(storage,owner);
const accounts=mountCustomerControllerAccounts(assertDevelopment,{oauthLibraryPath:path.join(__dirname,'oauth-proxy/cli-proxy-api')});
const assertOwner=async(expected:Awaited<ReturnType<typeof owner>>)=>{assertDevelopment();if(!sameLocalOsSession(expected,await owner()))throw Error('Development owner changed');};
let detectedAccounts:CustomerAccountDetection[]=[],phase:string|undefined;
let modelAccounts:CustomerOAuthAccountView[]=[];
const recordModelAccount=(view:CustomerOAuthAccountView)=>{modelAccounts=[...modelAccounts.filter(account=>account.provider!==view.provider),view];detectedAccounts=[...detectedAccounts.filter(account=>account.provider!==view.provider),{provider:view.provider,status:view.status==='connected'&&view.models.length?'available':view.status==='sign-in-required'?'missing':'unavailable',source:'protected-local-login'}];};
const managed=fresh?undefined:ManagedMacGuestAuthority.open(assertDevelopment);
let product:CustomerHostProductConnection|undefined,nativeSdk:ReturnType<typeof mountCustomerHostSdk>|undefined;
const invalidations=new Set<()=>void>();
let managedRecovery:ReturnType<typeof createManagedViewerRecovery<Awaited<ReturnType<LocalMacGuestController['start']>>>>|undefined;
const consumer=new CustomerMacVendorConsumer({profile,resources,signal:cancellation.signal,developmentCpuChanges:fresh,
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
let window:BrowserWindow|undefined,busy=false,quitting=false;
const guestRuntime=managed?undefined:developmentGuestRuntime({profile,resources,consumer,owner,configuration,signal:cancellation.signal,assertDevelopment});
const controller=new LocalMacGuestController(status=>{
 for(const listener of invalidations)listener();
 if(managed&&(status.state==='error'||status.state==='recovering'))managedRecovery?.invalidate();
},managed??guestRuntime!.authority);
const publish=(active:Awaited<ReturnType<LocalMacGuestController['start']>>)=>{
 product={url:active.url,token:active.token,isLive:()=>controller.getStatus().state==='ready',onInvalidated:listener=>{invalidations.add(listener);return()=>{invalidations.delete(listener);};}};
};
const page='<!doctype html><html><head><meta charset="utf-8"><title>Aglit Host Development</title><link rel="stylesheet" href="/setup.css"><script defer src="/setup.js"></script></head><body><div style="position:fixed;left:16px;top:12px;font:12px system-ui;color:#737373">Local Dev</div><div id="root"'+(accountsOnly?' data-account-settings="true"':'')+(process.argv.includes('--paused')?' data-vm-start-paused="true"':'')+'></div></body></html>';
let url='';
const server=http.createServer((request,response)=>{
 const asset=request.method==='GET'&&new Map([['/setup.js',['setup.js','application/javascript']],['/setup.css',['setup.css','text/css']]]).get(request.url??'');
 if(request.url==='/setup/local-employee'){response.writeHead(200,{'content-type':'text/html','cache-control':'no-store'});response.end(page);return;}
 if(!asset){response.writeHead(404);response.end();return;}
 response.writeHead(200,{'content-type':asset[1],'cache-control':'no-store'});fs.createReadStream(path.join(__dirname,asset[0])).pipe(response);
});
async function control(){const record=await consumer.current();if(!record||record.state!=='enrolled')return{state:'unavailable',canStart:false,canStop:false,canRestart:false};const state=await consumer.readResources();return{state:state.stopped?'stopped':'running',canStart:state.stopped,canStop:!state.stopped,canRestart:!state.stopped};}
let creationInput:unknown,creationResult:unknown,creationController:AbortController|undefined,continuation:AbortController|undefined;
const invokeNative=async(action:string,input?:any):Promise<any>=>{
 assertDevelopment();if(!window||window.isDestroyed()||managed)throw Error('Original development setup required');
 if(accountsOnly&&!['state','detect-accounts','save','connect-provider','oauth-provider'].includes(action))throw Error('This development run is limited to model accounts');
 if(action==='oauth-provider')parseCustomerOAuthAccountRequest(input);
 if(action==='open-setup-terms'){await shell.openExternal(computerSetupTermUrl(input,'mac'));return{opened:true};}
 if(action==='state'){const record=await consumer.current(),native=await guestRuntime!.state();return{localSetupAvailable:true,configurationAvailable:true,platform:await inspectCustomerHostPlatform(),detectedAccounts,modelAccounts,draft:await configuration.read(),vm:{state:busy&&record?.state!=='enrolled'?'creating':!record?'new':record.state==='enrolled'?'enrolled':'setup',setupMethod:'vendor',...(record?{vmId:record.vmId}:{}),...(record?.state==='interrupted'&&!busy?{phase:'Setup was interrupted. Your mini computer is preserved.'}:phase?{phase}:{}),...native,runtime:controller.getStatus()}};}
 if(action==='read-vm-control')return await control();
 if(action==='create-vm'){if(creationInput!==undefined)throw Error('Creation is already active');creationController=new AbortController();creationInput=input;try{await platformSetup.adapter.createComputer(AbortSignal.any([cancellation.signal,creationController.signal]));return creationResult;}finally{creationController=undefined;creationInput=undefined;creationResult=undefined;}}
 if(action==='activate-vm'){if(continuation)throw Error('Setup is already active');continuation=new AbortController();try{return await platformSetup.finish(AbortSignal.any([continuation.signal,cancellation.signal]));}finally{continuation=undefined;}}
 if(action==='stop-vm'){creationController?.abort();continuation?.abort();return platformSetup.adapter.cancelSetup(platformSetup.currentId());}
 if(action==='stop-native'&&busy){let stopped=await consumer.cancelOwnedSetup();await controller.stop(undefined,'user-stop');if(!stopped){const record=await consumer.current();if(record?.state==='enrolled'){await consumer.stopOriginal(record);stopped=true;}}if(stopped)phase='Setup stopped. Your mini computer is preserved.';return{stopped};}

 if(busy)throw Error('Finish the current setup operation first');busy=true;
 try{
  if(action==='detect-accounts'){const principal=await owner();detectedAccounts=await detectCustomerAccounts({principal,assertLive:assertOwner,signal:cancellation.signal});modelAccounts=[];for(const provider of customerOAuthProviders){if(!accounts.listExisting(principal.installationId).some(account=>account.provider===provider))continue;recordModelAccount({provider,status:'unavailable',models:[]});try{recordModelAccount(await accounts.oauthAccount(principal,provider,'refresh',cancellation.signal,assertOwner));}catch{await assertOwner(principal);cancellation.signal.throwIfAborted();}}return{success:true};}
  if(action==='save'){const draft=parseCustomerLocalDraft(input),principal=await owner();for(const provider of draft.providers){if(provider==='codex')continue;recordModelAccount({provider,status:'unavailable',models:[]});const view=await accounts.oauthAccount(principal,provider,'refresh',cancellation.signal,assertOwner);recordModelAccount(view);if(view.status!=='connected'||!view.models.length||(draft.primaryProvider===provider&&!view.models.some(model=>model.id===draft.model)))throw Error('Choose an available model from your connected account');}return await configuration.save(input);}
  if(action==='oauth-provider'){const inputValue=parseCustomerOAuthAccountRequest(input);recordModelAccount({provider:inputValue.provider,status:'unavailable',models:[]});const result=await accounts.oauthAccount(await owner(),inputValue.provider,inputValue.mode,cancellation.signal,assertOwner);recordModelAccount(result);return result;}
  if(action==='connect-provider'){
   if(input?.provider!=='codex'||input?.source!=='new-login')throw Error('Codex login required');
   const decision=await dialog.showMessageBox(window,{type:'question',message:'Sign in to Codex for this development VM?',detail:'The existing official Codex login flow stores a separate encrypted development copy. Existing guest logins stay unchanged.',buttons:['Cancel','Sign in'],cancelId:0,defaultId:0});
   if(decision.response!==1)throw Error('Sign-in cancelled');await accounts.signInCodex(await owner(),cancellation.signal,assertOwner);detectedAccounts=[{provider:'codex',status:'available',source:'protected-local-login'}];return{success:true};
  }
  if(action==='create-vm-native'){recordComputerSetupTerms(profile,input,'mac',assertDevelopment);assertDevelopmentVendorBootstrapSource(resources);return await consumer.create();}
  if(action==='check-native-setup'){await guestRuntime!.validate();return{success:true};}
  if(action==='open-devices'){if(!product?.isLive?.())throw Error('Finish connecting the development mini computer first');await window.loadURL(CUSTOMER_HOST_CONSOLE_ORIGIN+'/');return{opened:true};}
  const record=await consumer.current();
  if(!record)throw Error('Create the development VM first');
  if(action==='open-vm-setup')return await consumer.openSetup();
  if(action==='activate-native'){phase='Starting your mini computer…';const selection=await configuration.readReady();if(!guestRuntime!.hasPrerequisites())guestRuntime!.setPrerequisites(await prepareDevelopmentGuestPrerequisites({consumer,storage,owner,accounts,selection,signal:cancellation.signal,assertDevelopment,progress:value=>{phase=value;console.log(JSON.stringify({development:true,phase:value}));}}));const active=await controller.start(consumer.options(record));publish(active);return{started:record.vmId};}
  if(action==='start-vm'||action==='restart-vm'){if(action==='restart-vm')await consumer.stopOriginal(record);await consumer.activate(await owner());return{started:record.vmId};}
  if(action==='stop-native'){await controller.stop();await consumer.stopOriginal(record);return{stopped:record.vmId};}
  if(action==='read-resources')return await consumer.readResources();
  throw Error('This local development step has not been connected yet');
 }finally{busy=false;}
};
const platformSetup=customerProfilePlatformAdapter({profile,platform:'mac',assertOwner:assertDevelopment,
 controls:{state:async()=>await control() as import('../../host-setup-shared/src/contracts/customer-host-vm-control').CustomerHostVmControlState,execute:async operation=>{await invokeNative(operation==='stop'?'stop-vm':'start-vm');}},
 invoke:invokeNative,create:async()=>{if(creationInput===undefined)throw Error('Accept the installer terms first');creationResult=await invokeNative('create-vm-native',creationInput);return creationResult;},
 hasCodexLogin:async()=>{const native=await guestRuntime!.state();return Boolean(native.configuration?.agentId&&['installed','ready'].includes(native.configuration.state));},
 signInCodex:async signal=>{
  const principal=await owner();
  if(!accounts.listExisting(principal.installationId).some(account=>account.provider==='codex')){
   const detected=await detectCustomerAccounts({principal,assertLive:assertOwner,signal});
   if(!detected.some(account=>account.provider==='codex'&&account.status==='available'))await invokeNative('connect-provider',{provider:'codex',source:'new-login'});
   else await accounts.enrollLocalProvider(principal,'codex',signal,assertOwner);
  }
  signal.throwIfAborted();await invokeNative('activate-native');
 },
 select:async()=>{if(!window||!product?.isLive?.())throw Error('Original development product connection required');await window.loadURL(CUSTOMER_HOST_CONSOLE_ORIGIN+'/');},
 cancel:async()=>{await invokeNative('stop-native');},
});
ipcMain.handle('customer-first-party-setup',async(event,request)=>{
 if(!window||event.sender!==window.webContents||event.senderFrame!==window.webContents.mainFrame||event.senderFrame.url!==url||!request||typeof request!=='object'||Object.keys(request).some(key=>!['action','input'].includes(key)))throw Error('Owned development window required');
 const {action,input}=request;
 if(managed)throw Error('The original managed VM is already enrolled; its existing work is preserved');
 if(!['open-setup-terms','state','detect-accounts','save','connect-provider','oauth-provider','create-vm','open-vm-setup','vm-instructions','enroll-vm','activate-vm','stop-vm','open-devices','check-native-setup','read-vm-control','start-vm','restart-vm','read-resources','save-resources'].includes(action))throw Error('Unknown development action');
 assertDevelopment();
 if(!['save','connect-provider','oauth-provider','save-resources','create-vm','open-setup-terms'].includes(action)&&input!==undefined)throw Error('Unknown development input');
 if(action==='create-vm')parseComputerSetupInput(input,'mac');
 const result=await invokeNative(action,input);
 if(action==='check-native-setup')await platformSetup.finish(cancellation.signal);
 return result;
});
app.on('before-quit',event=>{
 if(quitting)return;event.preventDefault();quitting=true;creationController?.abort();continuation?.abort();platformSetup.adapter.dispose();
 void(async()=>{try{nativeSdk?.dispose();if(managed)await managedRecovery?.stop();else{await controller.stop();await guestRuntime?.dispose();const record=await consumer.current();if(record?.plistSha256){await consumer.readResources();await consumer.stopOriginal(record);}}await consumer.dispose();}catch(error){console.error('Development shutdown could not finish:',error instanceof Error?error.message:'Cleanup unavailable');}finally{accounts.dispose();server.close();cancellation.abort();app.quit();}})();
});
void app.whenReady().then(async()=>{
 const cpuAt=process.argv.indexOf('--existing-vm-cpus');
 if(cpuAt>=0){if(!fresh||!/^\d{1,2}$/.test(process.argv[cpuAt+1]??''))throw Error('Isolated development CPU count required');await consumer.setCpuCount(Number(process.argv[cpuAt+1]));}
 assertDevelopment();await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));const address=server.address();if(!address||typeof address==='string')throw Error('Development UI unavailable');url=`http://127.0.0.1:${address.port}/setup/local-employee`;
 window=new BrowserWindow({...customerHostWindowOptions(process.platform),show:!backgroundDevelopment,title:fresh?'Aglit Host Development':'Aglit Host Development — existing mini computer',webPreferences:{additionalArguments:['--aglit-host-environment=development'],preload:path.join(__dirname,'setup-preload.cjs'),contextIsolation:true,nodeIntegration:false,sandbox:true}});
 window.webContents.on('dom-ready',()=>{void window.webContents.insertCSS(CUSTOMER_HOST_WINDOW_CSS).catch(()=>console.warn('Native window header unavailable'));});
 if(fresh)Menu.setApplicationMenu(Menu.buildFromTemplate([{label:'Mini computers',submenu:customerMiniComputerMenu({root,current:miniComputer,assertOwner:assertDevelopment,developmentArgs:[path.join(__dirname,'main.cjs'),'--resources',resources]})},{role:'editMenu'},{role:'windowMenu'}]));

 if(fresh && !accountsOnly && CUSTOMER_HOST_CONSOLE_ORIGIN==='https://console.aglit.app'){
  window.webContents.session.protocol.handle('https',async request=>{
   const requested=new URL(request.url);
   if(requested.origin!==CUSTOMER_HOST_CONSOLE_ORIGIN)return electronNet.fetch(request,{bypassCustomProtocolHandlers:true});
   assertDevelopment();const connection=product;
   if(!connection?.isLive?.()||!['GET','HEAD'].includes(request.method))return new Response('Original source guest required',{status:503});
   const document=request.headers.get('accept')?.includes('text/html');
   const staticPrefixes=['/@vite/','/@fs/','/@id/','/src/','/shared/','/api/src/','/node_modules/','/.cache/','/assets/','/images/','/icons/','/fonts/','/locales/'];
   if(!document&&!staticPrefixes.some(prefix=>requested.pathname.startsWith(prefix))&&!['/@react-refresh','/favicon.ico','/favicon.png','/logo-icon.png'].includes(requested.pathname))
    return new Response('Use the native SDK for runtime operations',{status:403});
   if(requested.pathname==='/assets/read')return new Response('Use the native SDK for private assets',{status:403});
   const route=document?'/index.html'+requested.search:requested.pathname+requested.search;
   const response=await electronNet.fetch(new URL(CUSTOMER_HOST_SOURCE_UI_PREFIX+route,connection.url).href,
    {method:request.method,headers:{'x-aglit-local-guest-token':connection.token,accept:request.headers.get('accept')??'*/*'},redirect:'manual'});
   assertDevelopment();
   if(product!==connection||!connection.isLive?.())return new Response('Original source guest changed',{status:503});
   if(document&&response.ok){const html=await response.clone().text();if(html.length>1048576||!html.includes('/src/main.tsx'))throw Error('Source renderer entry required');console.log(JSON.stringify({kind:'aglit-source-host-ui-v1',origin:CUSTOMER_HOST_CONSOLE_ORIGIN,entry:'/src/main.tsx'}));}
   return response;
  });
 }
 window.webContents.setWindowOpenHandler(()=>({action:'deny'}));window.webContents.on('will-navigate',(event,target)=>{if(target!==url&&new URL(target).origin!==CUSTOMER_HOST_CONSOLE_ORIGIN)event.preventDefault();});
 if(managed){
  managedRecovery=createManagedViewerRecovery({blocked:()=>quitting,assertOwner:async()=>assertDevelopment(),detach:async()=>{product=undefined;await controller.detachManagedForUpdate();},
   connect:()=>controller.start(managed.options),publish,failed:error=>console.error('Original managed development connection failed:',error instanceof Error?error.message:'Connection unavailable')});
 }
  nativeSdk=mountCustomerHostSdk({profile,window:()=>window!,assertOwner:async()=>assertDevelopment(),
   currentConnection:()=>product??null,connection:async()=>product?.isLive?.()?product:null,
   state:()=>product?.isLive?.()?'ready':managed?'unavailable':'setup',recover:async()=>{managedRecovery?.retry();},
   ...(managed?{identity:async(connection:object)=>{assertDevelopment();if(connection!==product||!product.isLive?.())throw Error('Original managed connection required');return managed.auditBinding();}}:{})});
  window.webContents.session.webRequest.onBeforeSendHeaders((details,callback)=>{
   const headers={...details.requestHeaders};delete headers['x-aglit-local-guest-token'];
   let allowed=false;try{allowed=Boolean(product&&new URL(details.url).origin===new URL(product.url).origin);}catch{}
   callback({requestHeaders:allowed?{...headers,'x-aglit-local-guest-token':product!.token}:headers});
  });
 if(managed){await window.loadURL(CUSTOMER_HOST_CONSOLE_ORIGIN+'/');void managedRecovery!.connect();}else await window.loadURL(url);
 boundBackgroundDevelopment(window, profile, url);
 if(!managed)void inspectDevelopmentPlatformAdapter(platformSetup.adapter,window,profile);
});
const showDevelopmentWindow=()=>{if(window&&!window.isDestroyed()){if(window.isMinimized())window.restore();window.show();window.focus();}};
app.on('activate',showDevelopmentWindow);
app.on('second-instance',showDevelopmentWindow);
app.on('window-all-closed',()=>app.quit());
