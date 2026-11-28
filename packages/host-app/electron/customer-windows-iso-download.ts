import {session,WebContentsView,type BrowserWindow} from 'electron';
import {randomUUID} from 'node:crypto';
import {windowsInstallerMedia as media} from '../../host-setup-shared/src/contracts/customer-computer-setup';
import type {CustomerWindowsIsoDownload} from '../../desktop-app/electron/customer-windows-iso';

const page='https://www.microsoft.com/en-us/software-download/windows11';
const pageAllowed=(value:string)=>{try{const u=new URL(value);return u.protocol==='https:'&&u.hostname==='www.microsoft.com'&&!u.username&&!u.password&&(!u.port||u.port==='443')&&u.pathname.toLowerCase()==='/en-us/software-download/windows11';}catch{return false;}};
function downloadUrl(value:unknown):URL{
 if(typeof value!=='string'||value.length>8192)throw Error('Official Windows download required');
 const u=new URL(value);if(u.protocol!=='https:'||u.username||u.password||u.hash||u.port&&u.port!=='443'||!(media.downloadHosts as readonly string[]).includes(u.hostname)||!u.pathname.toLowerCase().endsWith('.iso'))throw Error('Official Windows download required');return u;
}
const toolbar=(confirmation:boolean)=>'data:text/html;charset=utf-8,'+encodeURIComponent(`<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><style>body{margin:0;padding:12px 16px;font:14px system-ui;background:#f4f4f5;color:#18181b;display:flex;gap:16px;align-items:center}span{flex:1}a{color:#1d4ed8}</style><span>${confirmation?'Complete Microsoft’s confirmation below, or cancel and use your downloaded ISO.':'Preparing your official Windows download with Microsoft…'}</span><a href="https://aglit.invalid/cancel-windows-download">Cancel</a>`);

/** Ordinary Microsoft page UI only. No connector replay, user-agent spoofing,
 * anti-abuse signals, CAPTCHA interaction, app preload or renderer Host bridge. */
export async function openCustomerWindowsIsoDownload(deps:{window():BrowserWindow;signal:AbortSignal}):Promise<CustomerWindowsIsoDownload>{
 deps.signal.throwIfAborted();const owner=deps.window(),main=owner.webContents,mainUrl=main.getURL();
 if(owner.isDestroyed()||main.isDestroyed())throw Error('Original Windows setup window required');
 const isolated=session.fromPartition('windows-iso-'+randomUUID(),{cache:false});
 isolated.setPermissionRequestHandler((_contents,_permission,callback)=>callback(false));
 isolated.setPermissionCheckHandler(()=>false);
 const preferences={session:isolated,nodeIntegration:false,nodeIntegrationInSubFrames:false,contextIsolation:true,sandbox:true,webSecurity:true,allowRunningInsecureContent:false,webviewTag:false};
 const remote=new WebContentsView({webPreferences:preferences}),header=new WebContentsView({webPreferences:{...preferences,javascript:false}});
 const localAbort=new AbortController();let disposed=false,viewsDetached=false,settled=false,polling=false,human=false,phase:'edition'|'language'|'waiting'='edition';
 let interval:NodeJS.Timeout|undefined,timeout:NodeJS.Timeout|undefined;
 let accept!:(url:URL)=>void,reject!:(error:Error)=>void;
 const selected=new Promise<URL>((resolve,fail)=>{accept=resolve;reject=fail;});
 void selected.catch(()=>{});
 const assertOwner=()=>{if(disposed||owner.isDestroyed()||main.isDestroyed()||main.isCrashed()||main.getURL()!==mainUrl)throw Error('Original Windows setup window changed');};
 const fail=(error:Error)=>{if(!settled){settled=true;reject(error);}localAbort.abort(error);};
 const cancel=()=>fail(Error('Setup cancelled'));
 const resize=()=>{if(owner.isDestroyed()||disposed||viewsDetached)return;const [width,height]=owner.getContentSize();header.setBounds({x:0,y:0,width,height:48});remote.setBounds({x:0,y:48,width,height:Math.max(1,height-48)});};
 const detachViews=()=>{if(viewsDetached)return;viewsDetached=true;owner.removeListener('resize',resize);main.removeListener('before-input-event',ownerInput);for(const view of [header,remote]){if(!owner.isDestroyed())owner.contentView.removeChildView(view);if(!view.webContents.isDestroyed())view.webContents.close({waitForBeforeUnload:false});}if(!main.isDestroyed())main.focus();};
 const close=async()=>{
  if(disposed)return;disposed=true;localAbort.abort();clearInterval(interval);clearTimeout(timeout);
  deps.signal.removeEventListener('abort',cancel);owner.removeListener('closed',cancel);owner.removeListener('resize',resize);main.removeListener('did-start-navigation',ownerNavigation);
  isolated.removeListener('will-download',willDownload);
  detachViews();
  await isolated.closeAllConnections().catch(()=>{});await isolated.clearStorageData().catch(()=>{});
 };
 const handoff=(value:unknown)=>{assertOwner();const url=downloadUrl(value);if(!settled){settled=true;clearInterval(interval);clearTimeout(timeout);detachViews();accept(url);}};
 const ownerNavigation=(_event:unknown,_url:string,_inPlace:boolean,isMainFrame:boolean)=>{if(isMainFrame)cancel();};
 const ownerInput=(event:Electron.Event,input:Electron.Input)=>{if(!viewsDetached&&input.type==='keyDown'&&input.key==='Escape'){event.preventDefault();cancel();}};
 const willDownload=(event:Electron.Event,item:Electron.DownloadItem,contents:Electron.WebContents)=>{
  event.preventDefault();if(contents!==remote.webContents)return;
  try{const chain=item.getURLChain();if(!chain.length||chain.length>4)throw Error('Bounded official Windows download required');for(const url of chain)downloadUrl(url);if(item.getTotalBytes()!==media.bytes)throw Error('Pinned Windows installer size required');handoff(item.getURL());}catch(error){fail(error instanceof Error?error:Error('Official Windows download unavailable'));}
 };
 remote.webContents.setWindowOpenHandler(()=>({action:'deny'}));header.webContents.setWindowOpenHandler(()=>({action:'deny'}));
 header.webContents.on('will-navigate',event=>{event.preventDefault();cancel();});
 remote.webContents.on('will-navigate',(event,url)=>{if(pageAllowed(url))return;event.preventDefault();try{handoff(url);}catch{human=true;void header.webContents.loadURL(toolbar(true));}});
 remote.webContents.on('will-redirect',(event,url)=>{if(!pageAllowed(url)){event.preventDefault();human=true;void header.webContents.loadURL(toolbar(true));}});
 for(const view of [remote,header])view.webContents.on('before-input-event',(event,input)=>{if(input.type==='keyDown'&&input.key==='Escape'){event.preventDefault();cancel();}});
 isolated.on('will-download',willDownload);deps.signal.addEventListener('abort',cancel,{once:true});owner.once('closed',cancel);owner.on('resize',resize);main.on('did-start-navigation',ownerNavigation);main.on('before-input-event',ownerInput);
 owner.contentView.addChildView(remote);owner.contentView.addChildView(header);resize();
 const poll=async()=>{
  if(disposed||settled||polling)return;if(remote.webContents.isDestroyed()){fail(Error('Microsoft download page closed'));return;}if(remote.webContents.isLoadingMainFrame())return;polling=true;
  try{
   assertOwner();if(!pageAllowed(remote.webContents.getURL()))return;
   const state:unknown=await remote.webContents.executeJavaScript(`(()=>{
    const links=[...document.querySelectorAll('#download-links a[href]')].filter(a=>/64[- ]?bit/i.test(a.textContent||''));
    if(links.length===1)return {state:'ready',url:links[0].href};
    if([...document.querySelectorAll('iframe')].some(f=>/captcha|challenge|verification/i.test((f.title||'')+' '+(f.src||''))&&f.getClientRects().length)||/715-123130|encountered a problem processing|users, entities and locations/i.test((document.body?.innerText||'').slice(0,30000)))return {state:'human'};
    if(${JSON.stringify(human)})return {state:'waiting'};
    if(${JSON.stringify(phase)}==='edition'){const s=document.querySelector('#product-edition'),b=document.querySelector('#submit-product-edition');if(s&&b&&!b.disabled&&[...s.options].some(o=>o.value===${JSON.stringify(media.edition)})){s.value=${JSON.stringify(media.edition)};s.dispatchEvent(new Event('change',{bubbles:true}));b.click();return {state:'edition'};}}
    if(${JSON.stringify(phase)}==='language'){const s=document.querySelector('#product-languages'),b=document.querySelector('#submit-sku');if(s&&b&&!b.disabled){const options=[...s.options].filter(o=>{try{return JSON.parse(o.value).language===${JSON.stringify(media.language)};}catch{return false;}});if(options.length===1){s.value=options[0].value;s.dispatchEvent(new Event('change',{bubbles:true}));b.click();return {state:'language'};}}}
    return {state:'waiting'};
   })()`,false);
   if(!state||typeof state!=='object'||Array.isArray(state))throw Error('Closed Microsoft download observation required');
   const value=state as Record<string,unknown>;if(Object.keys(value).sort().join(',')!==(value.state==='ready'?'state,url':'state')||!['ready','human','waiting','edition','language'].includes(value.state as string))throw Error('Closed Microsoft download observation required');
   if(value.state==='ready')handoff(value.url);
   else if(value.state==='human'&&!human){human=true;await header.webContents.loadURL(toolbar(true));}
   else if(value.state==='edition')phase='language';else if(value.state==='language')phase='waiting';
  }catch(error){fail(error instanceof Error?error:Error('Official Windows download unavailable'));}finally{polling=false;}
 };
 try{
  await header.webContents.loadURL(toolbar(false));
  interval=setInterval(()=>void poll(),500);interval.unref();timeout=setTimeout(cancel,10*60*1000);timeout.unref();
  void remote.webContents.loadURL(page).then(()=>{if(!disposed&&!settled)remote.webContents.focus();return poll();}).catch(error=>fail(error));
  const url=await selected;assertOwner();deps.window();
  // Return the same normal Chromium session for the allowlisted native stream.
  return {url,fetch:async(target,init)=>{assertOwner();downloadUrl(target.href);return isolated.fetch(target.href,{...init,signal:AbortSignal.any([init.signal,localAbort.signal])});},close};
 }catch(error){await close();throw error;}
}
