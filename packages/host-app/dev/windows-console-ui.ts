import fs from 'node:fs';
import path from 'node:path';
import {app,net,type WebContents} from 'electron';
import {hostDevelopmentRoot} from './profile';
import {isPrivateCustomerProfile} from '../../desktop-app/electron/customer-host-package';
import {CUSTOMER_HOST_CONSOLE_ORIGIN,CUSTOMER_HOST_SETUP_PATH} from '../../host-setup-shared/src/contracts/customer-host-console';
import {matchRemoteBrowserRoute} from '../../types/src/generated/runtime-api-types';

/** Serve this checkout's compiled product UI inside its original development
 * window. Native sender, SDK and guest authorization remain unchanged. */
export async function mountWindowsDevelopmentConsole(contents:WebContents,assertOwner:()=>void):Promise<void>{
 const profile=hostDevelopmentRoot(),root=path.join(path.dirname(profile),'console-ui');
 if(!fs.existsSync(path.join(root,'index.html')))throw Error('Compiled development console required');
 const live=()=>{assertOwner();if(app.isPackaged||process.env.NODE_ENV!=='development'||!isPrivateCustomerProfile(profile)||fs.lstatSync(root).isSymbolicLink()||fs.realpathSync.native(root)!==root)throw Error('Original development console required');};
 live();
 const types:Record<string,string>={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.json':'application/json','.svg':'image/svg+xml','.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.webp':'image/webp','.woff':'font/woff','.woff2':'font/woff2','.ico':'image/x-icon','.wasm':'application/wasm'};
 await contents.session.protocol.handle('https',async request=>{
  const url=new URL(request.url);
  if(url.origin!==CUSTOMER_HOST_CONSOLE_ORIGIN||request.method!=='GET')return net.fetch(request,{bypassCustomProtocolHandlers:true});
  // Canonical product routes are client-side navigation. Keep their initial
  // document in this checkout instead of falling through to the public site.
  live();const name=url.pathname==='/'||url.pathname===CUSTOMER_HOST_SETUP_PATH||matchRemoteBrowserRoute(url.pathname)?'index.html':decodeURIComponent(url.pathname).slice(1);
  if(!name||name.includes('\\')||name.split('/').some(part=>!part||part==='.'||part==='..')||name.includes('\0'))return new Response(null,{status:404});
  const file=path.join(root,name),relative=path.relative(root,file);
  if(relative.startsWith('..')||path.isAbsolute(relative))return new Response(null,{status:404});
  if(!fs.existsSync(file))return net.fetch(request,{bypassCustomProtocolHandlers:true});
  const stat=fs.lstatSync(file);if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1||stat.size>64*1024*1024||fs.realpathSync.native(file)!==file)return new Response(null,{status:404});
  const body=await fs.promises.readFile(file);live();
  return new Response(body,{status:200,headers:{'content-type':types[path.extname(file)]??'application/octet-stream','cache-control':'no-store','x-aglit-development-console':'1'}});
 });
}
