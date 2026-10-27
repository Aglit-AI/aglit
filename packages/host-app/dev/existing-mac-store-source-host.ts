// Unpackaged development composition only. The signed MAS Host remains the
// original VM lifecycle owner; this window leases its enrolled guest transport.
import {app,BrowserWindow,Menu,net as electronNet} from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import {LocalMacGuestController,type LocalMacGuestOptions} from '../electron/local-mac-guest';
import type {CustomerGuestActivation} from '../electron/customer-mac-guest-provisioning';
import {mountCustomerHostSdk,type CustomerHostProductConnection} from '../electron/customer-host-sdk';
import {CUSTOMER_HOST_CONSOLE_ORIGIN} from '../../host-setup-shared/src/contracts/customer-host-console';

export async function openExistingMacStoreSourceHost(deps:{
 root:string;leaseId:string;options:Readonly<LocalMacGuestOptions>;guestIp:string;signal:AbortSignal;
 assertLive():Promise<void>;sourceUiOrigin():Readonly<{origin:string}>|undefined;requestClose():void;
}){
 if(app.isPackaged||process.env.NODE_ENV!=='development'||process.platform!=='darwin'||
  !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(deps.leaseId))throw Error('Unpackaged original MAS source lease required');
 await deps.assertLive();deps.signal.throwIfAborted();
 const profile=path.join(deps.root,'packages/host-app/.dev/existing-mas-source-host',deps.leaseId);
 fs.mkdirSync(profile,{recursive:true,mode:0o700});
 const stat=fs.lstatSync(profile);
 if(!stat.isDirectory()||stat.isSymbolicLink()||stat.uid!==process.getuid?.()||(stat.mode&0o077)||fs.realpathSync(profile)!==profile)throw Error('Private source Host profile required');
 const preload=path.join(deps.root,'packages/host-app/.dev/existing-mac-store-source-preload.cjs');
 const pre=fs.lstatSync(preload);
 if(!pre.isFile()||pre.isSymbolicLink()||pre.uid!==process.getuid?.()||pre.nlink!==1||(pre.mode&0o022)||fs.realpathSync(preload)!==preload)throw Error('Owned source Host preload required');
 let closed=false,closing:Promise<void>|undefined,product:CustomerHostProductConnection|undefined;
 let sdk:ReturnType<typeof mountCustomerHostSdk>|undefined;
 const window=new BrowserWindow({width:1200,height:850,show:false,title:'Aglit AI — Local Source',
  icon:path.join(deps.root,'assets/icons/icon.png'),webPreferences:{partition:'aglit-existing-mas-source-'+deps.leaseId,
   additionalArguments:['--aglit-host-environment=development'],preload,contextIsolation:true,nodeIntegration:false,sandbox:true}});
 const live=async()=>{if(closed||deps.signal.aborted||window.isDestroyed()||!deps.sourceUiOrigin())throw Error('Original source Host lease closed');await deps.assertLive();};
 const invalidations=new Set<()=>void>();
 const controller=new LocalMacGuestController(()=>{for(const listener of invalidations)listener();sdk?.invalidateChat();},{
  async resolve(options){
   await live();if(JSON.stringify(options)!==JSON.stringify(deps.options))throw Error('Original enrolled source guest required');
   let released=false;
   const assertOriginal=async()=>{if(released)throw Error('Original source viewer released');await live();};
   const activation:CustomerGuestActivation={options:deps.options,assertLive:assertOriginal,sourceDevelopment:{assertOriginal},
    ownedVm:{async privateAddress(signal){signal.throwIfAborted();await assertOriginal();return deps.guestIp;},
     async stopOriginal(){throw Error('VM lifecycle belongs to the original signed Host');}},
    async install(){await assertOriginal();},async close(){released=true;},
    onRevoked(revoke){const abort=()=>revoke();deps.signal.addEventListener('abort',abort,{once:true});return()=>deps.signal.removeEventListener('abort',abort);},
   };
   return activation;
  },
 });
 const close=()=>closing??=(async()=>{
  closed=true;product=undefined;sdk?.dispose();
  try{await controller.stop();}
  finally{await window.webContents.session.protocol.unhandle('https');if(!window.isDestroyed())window.destroy();}
 })();
 const abort=()=>{void close().catch(()=>undefined);};deps.signal.addEventListener('abort',abort,{once:true});
 const stop=async()=>{deps.signal.removeEventListener('abort',abort);await close();};
 window.on('close',event=>{if(!closed){event.preventDefault();deps.requestClose();}});
 window.webContents.setWindowOpenHandler(()=>({action:'deny'}));
 window.webContents.on('will-navigate',(event,target)=>{try{if(new URL(target).origin!==CUSTOMER_HOST_CONSOLE_ORIGIN)event.preventDefault();}catch{event.preventDefault();}});
 try{
  // Use the same controller authorization/proxy and SDK as the shipped Host.
  // SDK credentials stay in the admitted native viewer, never the renderer.
  const active=await controller.start(deps.options);await live();
  product={url:active.url,token:active.token,isLive:()=>!closed&&!deps.signal.aborted&&controller.getStatus().state==='ready'&&Boolean(deps.sourceUiOrigin()),
   onInvalidated:listener=>{invalidations.add(listener);return()=>{invalidations.delete(listener);};}};
  sdk=mountCustomerHostSdk({profile,window:()=>window,assertOwner:live,active:()=>!closed&&!deps.signal.aborted,
   currentConnection:()=>product??null,connection:async()=>{await live();return product?.isLive?.()?product:null;},
   state:()=>product?.isLive?.()?'ready':'unavailable'});
  const session=window.webContents.session;
  session.webRequest.onBeforeSendHeaders((details,callback)=>{
   const headers={...details.requestHeaders};delete headers['x-aglit-local-guest-token'];
   let allowed=false;try{allowed=Boolean(product&&new URL(details.url).origin===new URL(product.url).origin);}catch{}
   callback({requestHeaders:allowed?{...headers,'x-aglit-local-guest-token':product!.token}:headers});
  });
  // Same source-renderer policy as dev/main.ts: only public static documents
  // come from Vite; all runtime operations use the closed native SDK bridge.
  session.protocol.handle('https',async request=>{
   const requested=new URL(request.url);
   if(requested.origin!==CUSTOMER_HOST_CONSOLE_ORIGIN)return electronNet.fetch(request,{bypassCustomProtocolHandlers:true});
   await live();const connection=product,sourceUi=deps.sourceUiOrigin();
   if(!connection?.isLive?.()||!sourceUi||!['GET','HEAD'].includes(request.method))return new Response('Original source guest required',{status:503});
   const document=request.headers.get('accept')?.includes('text/html');
   const staticPrefixes=['/@vite/','/@fs/','/@id/','/src/','/shared/','/api/src/','/node_modules/','/.cache/','/assets/','/images/','/icons/','/fonts/','/locales/'];
   if(!document&&!staticPrefixes.some(prefix=>requested.pathname.startsWith(prefix))&&!['/@react-refresh','/favicon.ico','/favicon.png','/logo-icon.png'].includes(requested.pathname))return new Response('Use the native SDK for runtime operations',{status:403});
   if(requested.pathname==='/assets/read')return new Response('Use the native SDK for private assets',{status:403});
   const route=document?'/index.html'+requested.search:requested.pathname+requested.search;
   const response=await electronNet.fetch(new URL(route,sourceUi.origin).href,{method:request.method,
    headers:{accept:request.headers.get('accept')??'*/*'},credentials:'omit',referrerPolicy:'no-referrer',redirect:'manual'});
   await live();if(product!==connection||deps.sourceUiOrigin()!==sourceUi||!connection.isLive?.())return new Response('Original source guest changed',{status:503});
   if(document&&response.ok){const html=await response.clone().text();await live();if(product!==connection||deps.sourceUiOrigin()!==sourceUi||html.length>1048576||!html.includes('/src/main.tsx'))throw Error('Original source renderer required');}
   return response;
  });
  Menu.setApplicationMenu(Menu.buildFromTemplate([{role:'appMenu'},{role:'editMenu'},{role:'windowMenu'}]));
  await window.loadURL(CUSTOMER_HOST_CONSOLE_ORIGIN+'/?audit=full');await live();window.show();window.focus();
  return{close:stop};
 }catch(error){await stop();throw error;}
}
