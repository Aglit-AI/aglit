// Development-only composition of the same native computer catalog used by
// packaged Hosts. Every computer keeps its own profile, VM and source runtime.
import {app,BrowserWindow,ipcMain,dialog,Menu,net as electronNet,type IpcMainInvokeEvent} from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import {ManagedMacGuestAuthority} from '../electron/customer-managed-mac-adoption';
import {LocalMacGuestController} from '../electron/local-mac-guest';
import {mountCustomerHostSdk,type CustomerHostProductConnection} from '../electron/customer-host-sdk';
import {createCustomerHostComputers} from '../electron/customer-host-computers';
import {parseCustomerHostComputersRequest} from '../../host-setup-shared/src/contracts/customer-host-computers';
import {createManagedViewerRecovery} from '../electron/customer-managed-viewer-recovery';
import {CUSTOMER_HOST_CONSOLE_ORIGIN} from '../../host-setup-shared/src/contracts/customer-host-console';
import {openDevelopmentComputerContext,type DevelopmentComputerContext} from './computer-context';

if(app.isPackaged||process.env.NODE_ENV!=='development'||process.platform!=='darwin')throw Error('Unpackaged local development only');
const fresh=!process.argv.includes('--managed');
const profileAt=process.argv.indexOf('--profile-id'),profileId=profileAt<0?undefined:process.argv[profileAt+1];
if(profileAt>=0&&(!fresh||!profileId||! /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(profileId)))throw Error('Separate development profile required');
const accountsOnly=process.argv.includes('--accounts-only');
const profile=path.join(app.getPath('appData'),fresh?'Aglit Host Development'+(profileId?' '+profileId:''):'Aglit Host Development Managed');
fs.mkdirSync(profile,{recursive:true,mode:0o700});
app.setPath('userData',profile);
const assertDevelopment=()=>{
 const s=fs.lstatSync(profile);
 if(app.isPackaged||app.getPath('userData')!==profile||!s.isDirectory()||s.isSymbolicLink()||s.uid!==process.getuid?.()||(s.mode&0o077)||fs.realpathSync(profile)!==profile)throw Error('Original private development profile required');
};
assertDevelopment();
if(!app.requestSingleInstanceLock())app.exit(1);
const at=process.argv.indexOf('--resources'),resources=process.argv[at+1];
if(at<0||!resources||!path.isAbsolute(resources))throw Error('Native bootstrap resources required');
const managed=fresh?undefined:ManagedMacGuestAuthority.open(assertDevelopment);
let window:BrowserWindow|undefined,quitting=false,closing=false,catalogPending=false;
let nativeSdk:ReturnType<typeof mountCustomerHostSdk>|undefined;
let managedProduct:CustomerHostProductConnection|undefined;
const invalidations=new Set<()=>void>();
let managedRecovery:ReturnType<typeof createManagedViewerRecovery<Awaited<ReturnType<LocalMacGuestController['start']>>>>|undefined;
const managedController=managed?new LocalMacGuestController(status=>{
 for(const listener of invalidations)listener();
 if(status.state==='error'||status.state==='recovering')managedRecovery?.invalidate();
},managed):undefined;
const publishManaged=(active:Awaited<ReturnType<LocalMacGuestController['start']>>)=>{
 managedProduct={url:active.url,token:active.token,isLive:()=>managedController!.getStatus().state==='ready',onInvalidated:listener=>{invalidations.add(listener);return()=>{invalidations.delete(listener);};}};
};
const ownedContexts=new Set<DevelopmentComputerContext>();
let computers:ReturnType<typeof createCustomerHostComputers<DevelopmentComputerContext>>|undefined;
const selectedProduct=()=>computers?computers.current().connection():managedProduct;
const openComputer=(computerProfile:string)=>{
 let context:DevelopmentComputerContext;
 context=openDevelopmentComputerContext({profile:computerProfile,resources,accountsOnly,
  oauthLibraryPath:path.join(__dirname,'oauth-proxy/cli-proxy-api'),assertDevelopment,
  window:()=>{if(!window||window.isDestroyed()||closing||quitting)throw Error('Original development window unavailable');return window;},
  show:async setup=>{if(computers&&computers.current()!==context)return;if(!window||window.isDestroyed()||closing||quitting)throw Error('Original development window unavailable');await window.loadURL(setup?url:CUSTOMER_HOST_CONSOLE_ORIGIN+'/');},
  changed:()=>{if(!computers||computers.current()===context)nativeSdk?.invalidateChat();},
 });
 ownedContexts.add(context);return context;
};
const original=fresh?openComputer(profile):undefined;
if(original)computers=createCustomerHostComputers({profile,storage:original.storage,original,
 assertOwner:()=>original.assertOwner(),open:async computerProfile=>openComputer(computerProfile),
 selected:()=>nativeSdk?.revoke(),
});
const page='<!doctype html><html><head><meta charset="utf-8"><title>Aglit Mini Computer Development</title><link rel="stylesheet" href="/setup.css"><script defer src="/setup.js"></script></head><body><div style="position:fixed;left:16px;top:12px;font:12px system-ui;color:#737373">Local Dev</div><div id="root"'+(accountsOnly?' data-account-settings="true"':'')+(process.argv.includes('--paused')?' data-vm-start-paused="true"':'')+'></div></body></html>';
let url='';
const server=http.createServer((request,response)=>{
 const asset=request.method==='GET'&&new Map([['/setup.js',['setup.js','application/javascript']],['/setup.css',['setup.css','text/css']]]).get(request.url??'');
 if(request.url==='/setup/local-employee'){response.writeHead(200,{'content-type':'text/html','cache-control':'no-store'});response.end(page);return;}
 if(!asset){response.writeHead(404);response.end();return;}
 response.writeHead(200,{'content-type':asset[1],'cache-control':'no-store'});fs.createReadStream(path.join(__dirname,asset[0])).pipe(response);
});
const ownedFrame=(event:IpcMainInvokeEvent)=>Boolean(window&&!window.isDestroyed()&&event.sender===window.webContents&&event.senderFrame===window.webContents.mainFrame&&
 (event.senderFrame?.url===url||event.senderFrame?.url.startsWith(CUSTOMER_HOST_CONSOLE_ORIGIN+'/')));
ipcMain.handle('customer-first-party-setup',async(event,request)=>{
 if(!ownedFrame(event)||closing||quitting)throw Error('Owned development window required');
 if(managed||!computers)throw Error('The original managed VM is already enrolled; its existing work is preserved');
 if(catalogPending&&!['state','read-resources','read-vm-control'].includes(request?.action))throw Error('Finish the current computer selection first');
 assertDevelopment();return computers.current().request(request);
});
if(computers)ipcMain.handle('customer-host-computers-v1',async(event,input)=>{
 if(!ownedFrame(event)||closing||quitting)throw Error('Owned development window required');
 const request=parseCustomerHostComputersRequest(input);
 await original!.assertOwner();if(!ownedFrame(event)||closing||quitting)throw Error('Original development window changed');
 if(catalogPending)throw Error('Finish the current computer selection first');
 if(request.action==='list')return computers!.list();
 if(accountsOnly)throw Error('This development run is limited to model accounts');
 catalogPending=true;
 try{if(request.action==='create')return await computers!.create();if(request.action==='select')return await computers!.select(request.computerId);if(request.action==='shutdown')return await computers!.shutdown(request.computerId);throw Error('Closed computer action required');}
 finally{catalogPending=false;}
});
app.on('before-quit',event=>{
 if(quitting)return;event.preventDefault();if(closing)return;closing=true;
 void(async()=>{try{
  if(catalogPending)throw Error('Finish the current computer selection before closing');
  if(managed)await managedRecovery?.stop();
  else{
   // Startup opens every persisted context without launching its VM. Check
   // every owner before saving any; incomplete setup keeps the app open.
   for(const context of ownedContexts)await context.assertCloseReady();
   for(const context of ownedContexts)await context.dispose();
  }
  nativeSdk?.dispose();ipcMain.removeHandler('customer-first-party-setup');ipcMain.removeHandler('customer-host-computers-v1');
  if(server.listening)await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));
  quitting=true;app.quit();
 }catch(error){closing=false;console.error('Development shutdown could not finish:',error instanceof Error?error.message:'Cleanup unavailable');dialog.showErrorBox('Mini computer could not save','The mini computer has been preserved. Keep Aglit open and finish setup or retry closing.');}})();
});
void app.whenReady().then(async()=>{
 const cpuAt=process.argv.indexOf('--existing-vm-cpus');
 if(cpuAt>=0){if(!fresh||!/^\d{1,2}$/.test(process.argv[cpuAt+1]??''))throw Error('Isolated development CPU count required');await original!.consumer.setCpuCount(Number(process.argv[cpuAt+1]));}
 await computers?.restore();
 await computers?.list();
 assertDevelopment();await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));const address=server.address();if(!address||typeof address==='string')throw Error('Development UI unavailable');url=`http://127.0.0.1:${address.port}/setup/local-employee`;
 window=new BrowserWindow({width:1000,height:800,show:true,title:fresh?'Aglit Mini Computer Development':'Aglit Mini Computer Development — existing mini computer',webPreferences:{additionalArguments:['--aglit-host-environment=development'],preload:path.join(__dirname,'setup-preload.cjs'),contextIsolation:true,nodeIntegration:false,sandbox:true}});
 if(!managed)Menu.setApplicationMenu(Menu.buildFromTemplate([{role:'appMenu'},{role:'fileMenu'},{role:'editMenu'},
  {label:'View',submenu:[{label:'Open mini computer',click:()=>{if(closing||quitting||catalogPending)return;void computers!.current().request({action:'open-vm-setup'}).catch(()=>dialog.showErrorBox('Mini computer unavailable','The original mini computer could not be opened.'));}},{type:'separator'},{role:'reload'},{role:'toggleDevTools'},{role:'togglefullscreen'}]},{role:'windowMenu'}]));
 if(fresh && !accountsOnly && CUSTOMER_HOST_CONSOLE_ORIGIN==='https://console.aglit.app'){
  window.webContents.session.protocol.handle('https',async request=>{
   const requested=new URL(request.url);
   if(requested.origin!==CUSTOMER_HOST_CONSOLE_ORIGIN)return electronNet.fetch(request,{bypassCustomProtocolHandlers:true});
   assertDevelopment();const context=computers?.current(),connection=selectedProduct(),sourceUi=context?.sourceUiOrigin();
   if(closing||quitting||!context||!sourceUi||!connection?.isLive?.()||!['GET','HEAD'].includes(request.method))return new Response('Original source guest required',{status:503});
   const document=request.headers.get('accept')?.includes('text/html');
   const staticPrefixes=['/@vite/','/@fs/','/@id/','/src/','/shared/','/api/src/','/node_modules/','/.cache/','/assets/','/images/','/icons/','/fonts/','/locales/'];
   if(!document&&!staticPrefixes.some(prefix=>requested.pathname.startsWith(prefix))&&!['/@react-refresh','/favicon.ico','/favicon.png','/logo-icon.png'].includes(requested.pathname))
    return new Response('Use the native SDK for runtime operations',{status:403});
   if(requested.pathname==='/assets/read')return new Response('Use the native SDK for private assets',{status:403});
   const route=document?'/index.html'+requested.search:requested.pathname+requested.search;
   const response=await electronNet.fetch(new URL(route,sourceUi.origin).href,
    {method:request.method,headers:{accept:request.headers.get('accept')??'*/*'},credentials:'omit',referrerPolicy:'no-referrer',redirect:'manual'});
   assertDevelopment();
   if(closing||quitting||computers?.current()!==context||selectedProduct()!==connection||context.sourceUiOrigin()!==sourceUi||!connection.isLive?.())return new Response('Original source guest changed',{status:503});
   if(document&&response.ok){const html=await response.clone().text();assertDevelopment();if(closing||quitting||computers?.current()!==context||selectedProduct()!==connection||context.sourceUiOrigin()!==sourceUi||!connection.isLive?.())return new Response('Original source guest changed',{status:503});if(html.length>1048576||!html.includes('/src/main.tsx'))throw Error('Source renderer entry required');console.log(JSON.stringify({kind:'aglit-source-host-ui-v1',origin:CUSTOMER_HOST_CONSOLE_ORIGIN,entry:'/src/main.tsx'}));}
   return response;
  });
 }
 window.webContents.setWindowOpenHandler(()=>({action:'deny'}));window.webContents.on('will-navigate',(event,target)=>{if(target!==url&&new URL(target).origin!==CUSTOMER_HOST_CONSOLE_ORIGIN)event.preventDefault();});
 if(managed){
  managedRecovery=createManagedViewerRecovery({blocked:()=>closing||quitting,assertOwner:async()=>assertDevelopment(),detach:async()=>{managedProduct=undefined;await managedController!.detachManagedForUpdate();},
   connect:()=>managedController!.start(managed.options),publish:publishManaged,failed:error=>console.error('Original managed development connection failed:',error instanceof Error?error.message:'Connection unavailable')});
 }
  nativeSdk=mountCustomerHostSdk({profile,window:()=>window!,assertOwner:async()=>assertDevelopment(),active:()=>!closing&&!quitting&&!catalogPending,
   currentConnection:()=>selectedProduct()??null,connection:async()=>{const connection=selectedProduct();return connection?.isLive?.()?connection:null;},
   state:()=>selectedProduct()?.isLive?.()?'ready':selectedProduct()||managed?'unavailable':'setup',recover:async()=>{managedRecovery?.retry();},
   ...(managed?{identity:async(connection:object)=>{assertDevelopment();if(connection!==managedProduct||!managedProduct.isLive?.())throw Error('Original managed connection required');return managed.auditBinding();}}:{})});
  window.webContents.session.webRequest.onBeforeSendHeaders((details,callback)=>{
   const headers={...details.requestHeaders};delete headers['x-aglit-local-guest-token'];
   const connection=selectedProduct();let allowed=false;try{allowed=Boolean(connection&&new URL(details.url).origin===new URL(connection.url).origin);}catch{}
   callback({requestHeaders:allowed?{...headers,'x-aglit-local-guest-token':connection!.token}:headers});
  });
 if(managed){await window.loadURL(CUSTOMER_HOST_CONSOLE_ORIGIN+'/');void managedRecovery!.connect();}else await window.loadURL(url);
});
const showDevelopmentWindow=()=>{if(window&&!window.isDestroyed()){if(window.isMinimized())window.restore();window.show();window.focus();}};
app.on('activate',showDevelopmentWindow);
app.on('second-instance',showDevelopmentWindow);
app.on('window-all-closed',()=>app.quit());
