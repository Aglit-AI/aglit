import {BrowserWindow,nativeImage,app} from 'electron';
import net from 'node:net';
import path from 'node:path';
import {execFile} from 'node:child_process';
import { openCustomerVendorConsole } from '../controller-support/customer-mac-vendor-console';
import type {CustomerWindowsInstallerConsoleContext} from '../controller-support/customer-windows-guest-custody';

// Both viewers check the original OpenVMM process and console socket. The
// development installer snapshot only sends framebuffer requests.
const peerProgram="$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue'\n$r=[Console]::In.ReadToEnd()|ConvertFrom-Json\nif((@($r.PSObject.Properties.Name|Sort-Object)-join ',') -cne 'clientPort,engine,enginePath,parent,parentPath,port,profile,sid'){throw 'Closed original console request required'}\nforeach($name in @('engine','parent','port','clientPort')){if($r.$name -isnot [int]){throw 'Native console bounds required'}}\nif($r.engine -lt 2 -or $r.parent -lt 2 -or $r.port -lt 1025 -or $r.port -gt 65535 -or $r.clientPort -lt 0 -or $r.clientPort -gt 65535 -or $r.sid -cnotmatch '^S-1-5-21-(\\d+-){3}\\d+$'){throw 'Native original console identity required'}\nforeach($name in @('enginePath','parentPath','profile')){if($r.$name -isnot [string] -or $r.$name.Length -gt 4096 -or [IO.Path]::GetFullPath($r.$name) -ine $r.$name){throw 'Canonical original native path required'}}\nif([Security.Principal.WindowsIdentity]::GetCurrent().User.Value -cne $r.sid){throw 'Original console user required'}\n$self=Get-CimInstance Win32_Process -Filter ('ProcessId='+$PID);if(!$self -or $self.ParentProcessId -ne $r.parent){throw 'Original native console caller required'}\n$engine=Get-CimInstance Win32_Process -Filter ('ProcessId='+$r.engine);$parent=Get-CimInstance Win32_Process -Filter ('ProcessId='+$r.parent)\nif(!$engine -or !$parent -or $engine.ParentProcessId -ne $r.parent -or $engine.ExecutablePath -ine $r.enginePath -or $parent.ExecutablePath -ine $r.parentPath){throw 'Original live console process required'}\nforeach($p in @($engine,$parent)){if((Invoke-CimMethod -InputObject $p -MethodName GetOwnerSid).Sid -cne $r.sid){throw 'Original console process user required'}}\n$profile=Get-Item -LiteralPath $r.profile -Force;$acl=Get-Acl -LiteralPath $r.profile\nif(!$profile.PSIsContainer -or ($profile.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -cne $r.sid -or !$acl.AreAccessRulesProtected){throw 'Original private console profile required'}\nforeach($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($rule.AccessControlType -ne 'Allow' -or $rule.IdentityReference.Value -notin @($r.sid,'S-1-5-18')){throw 'Original private console access required'}}\n$security=[Convert]::ToBase64String($acl.GetSecurityDescriptorBinaryForm())\n$listener=@(Get-NetTCPConnection -LocalAddress 127.0.0.1 -LocalPort $r.port -State Listen -ErrorAction Stop);if($listener.Count -ne 1 -or $listener[0].OwningProcess -ne $r.engine){throw 'Original kernel console listener required'}\nif($r.clientPort -ne 0){$peer=@(Get-NetTCPConnection -LocalAddress 127.0.0.1 -LocalPort $r.port -RemoteAddress 127.0.0.1 -RemotePort $r.clientPort -State Established -ErrorAction Stop);if($peer.Count -ne 1 -or $peer[0].OwningProcess -ne $r.engine){throw 'Original connected kernel peer required'}}\n[ordered]@{engine=$engine.ProcessId;parent=$parent.ProcessId;engineBorn=$engine.CreationDate.ToString('o');parentBorn=$parent.CreationDate.ToString('o');security=$security}|ConvertTo-Json -Compress";
const MAX_PIXELS=4194304,MAX_BYTES=MAX_PIXELS*4;
const unavailable=()=>Error('Original Windows setup view unavailable');
class Reader {
 private chunks:Buffer[]=[];private length=0;private failed=false;
 private pending?:{size:number;resolve:(b:Buffer)=>void;reject:(e:Error)=>void;timer:ReturnType<typeof setTimeout>};
 constructor(private socket:net.Socket){socket.on('data',(b:Buffer)=>{if(this.failed){b.fill(0);return;}if(this.length+b.length>MAX_BYTES+65536){b.fill(0);this.close();return;}this.chunks.push(b);this.length+=b.length;this.pump();});socket.on('close',()=>this.close());socket.on('error',()=>this.close());}
 private take(size:number){const out=Buffer.allocUnsafe(size);let at=0;while(at<size){const b=this.chunks[0],n=Math.min(size-at,b.length);b.copy(out,at,0,n);b.fill(0,0,n);at+=n;this.length-=n;if(n===b.length)this.chunks.shift();else this.chunks[0]=b.subarray(n);}return out;}
 private pump(){const p=this.pending;if(p&&this.length>=p.size){this.pending=undefined;clearTimeout(p.timer);p.resolve(this.take(p.size));}}
 read(size:number):Promise<Buffer>{if(this.failed||this.pending||!Number.isSafeInteger(size)||size<0||size>MAX_BYTES)return Promise.reject(unavailable());if(this.length>=size)return Promise.resolve(this.take(size));return new Promise((resolve,reject)=>{this.pending={size,resolve,reject,timer:setTimeout(()=>this.close(),10000)};});}
 close(){if(this.failed)return;this.failed=true;if(this.pending){clearTimeout(this.pending.timer);this.pending.reject(unavailable());this.pending=undefined;}for(const b of this.chunks)b.fill(0);this.chunks=[];this.length=0;this.socket.destroy();}
}
async function nativeProof(context:CustomerWindowsInstallerConsoleContext,clientPort:number){
 context.assertCurrent();if(context.parentPid!==process.pid||context.signal.aborted)throw unavailable();
 const packet={clientPort,engine:context.enginePid,parent:process.pid,enginePath:context.enginePath,parentPath:context.parentPath,port:context.port,profile:context.profile,sid:context.sid};
 const env={...process.env};for(const key of Object.keys(env))if(key.toLowerCase()==='psmodulepath')delete env[key];
 const raw=await new Promise<string>((resolve,reject)=>{const child=execFile(path.join(process.env.SystemRoot!,'System32/WindowsPowerShell/v1.0/powershell.exe'),['-NoLogo','-NoProfile','-NonInteractive','-WindowStyle','Hidden','-EncodedCommand',Buffer.from(peerProgram,'utf16le').toString('base64')],{env,windowsHide:true,timeout:15000,maxBuffer:16384,signal:context.signal},(error,out)=>error?reject(unavailable()):resolve(out));child.stdin!.on('error',()=>{});child.stdin!.end(JSON.stringify(packet));});
 context.assertCurrent();const v=JSON.parse(raw);if(!v||Object.keys(v).sort().join(',')!=='engine,engineBorn,parent,parentBorn,security'||v.engine!==context.enginePid||v.parent!==process.pid||typeof v.engineBorn!=='string'||typeof v.parentBorn!=='string'||typeof v.security!=='string'||v.security.length<16||v.security.length>8192)throw unavailable();return JSON.stringify([v.engine,v.parent,v.engineBorn,v.parentBorn,v.security]);
}
async function frame(context:CustomerWindowsInstallerConsoleContext){
 const proof=await nativeProof(context,0),socket=net.createConnection({host:'127.0.0.1',port:context.port,family:4});socket.setNoDelay(true);
 const reader=new Reader(socket),abort=()=>reader.close(),budget=setTimeout(abort,35000);context.signal.addEventListener('abort',abort,{once:true});
 let pixels=Buffer.alloc(0);
 try{
  await new Promise<void>((resolve,reject)=>{const timer=setTimeout(()=>reject(unavailable()),5000);socket.once('connect',()=>{clearTimeout(timer);resolve();});socket.once('error',()=>{clearTimeout(timer);reject(unavailable());});});
  if(socket.remoteAddress!=='127.0.0.1'||socket.localAddress!=='127.0.0.1'||socket.remotePort!==context.port||!socket.localPort||await nativeProof(context,socket.localPort)!==proof)throw unavailable();
  // No client byte precedes the connected kernel-peer proof. Only protocol
  // negotiation and framebuffer requests exist here: no key/pointer/clipboard.
  const write=async(bytes:Buffer)=>{context.assertCurrent();if(context.signal.aborted||socket.writableLength>65536)throw unavailable();await new Promise<void>((resolve,reject)=>socket.write(bytes,e=>e?reject(unavailable()):resolve()));};
  if((await reader.read(12)).toString('ascii')!=='RFB 003.008\n')throw unavailable();await write(Buffer.from('RFB 003.008\n','ascii'));
  const count=(await reader.read(1))[0];if(count<1||count>16||!(await reader.read(count)).includes(1))throw unavailable();await write(Buffer.from([1]));if((await reader.read(4)).readUInt32BE()!==0)throw unavailable();await write(Buffer.from([1]));
  const init=await reader.read(24);let width=init.readUInt16BE(),height=init.readUInt16BE(2);const nameBytes=init.readUInt32BE(20);if(nameBytes>4096)throw unavailable();(await reader.read(nameBytes)).fill(0);
  const dimensions=()=>{if(width<1||height<1||width>4096||height>4096||width*height>MAX_PIXELS)throw unavailable();pixels.fill(0);pixels=Buffer.alloc(width*height*4);};dimensions();
  await write(Buffer.from([0,0,0,0,32,24,0,1,0,255,0,255,0,255,16,8,0,0,0,0]));
  const encodings=Buffer.alloc(12);encodings[0]=2;encodings.writeUInt16BE(2,2);encodings.writeInt32BE(0,4);encodings.writeInt32BE(-223,8);await write(encodings);
  let coverage=new Uint8Array(width*height),covered=0,consumed=0;
  const request=async()=>{const b=Buffer.alloc(10);b[0]=3;b.writeUInt16BE(width,6);b.writeUInt16BE(height,8);await write(b);};await request();
  for(let message=0;message<64;message++){
   const kind=(await reader.read(1))[0];if(kind===2)continue;if(kind!==0)throw unavailable();
   const header=await reader.read(3),rectangles=header.readUInt16BE(1);if(rectangles>512)throw unavailable();
   for(let i=0;i<rectangles;i++){
    const h=await reader.read(12),x=h.readUInt16BE(),y=h.readUInt16BE(2),w=h.readUInt16BE(4),heightRect=h.readUInt16BE(6),encoding=h.readInt32BE(8);
    if(encoding===-223){if(x||y)throw unavailable();width=w;height=heightRect;dimensions();coverage=new Uint8Array(width*height);covered=0;continue;}
    if(encoding!==0||w<1||heightRect<1||x+w>width||y+heightRect>height)throw unavailable();const size=w*heightRect*4;consumed+=size;if(consumed>MAX_BYTES*2)throw unavailable();const data=await reader.read(size);
    for(let row=0;row<heightRect;row++){data.copy(pixels,((y+row)*width+x)*4,row*w*4,(row+1)*w*4);for(let col=0;col<w;col++){const at=(y+row)*width+x+col;pixels[at*4+3]=255;if(!coverage[at]){coverage[at]=1;covered++;}}}data.fill(0);
   }
   if(covered===width*height){context.assertCurrent();if(await nativeProof(context,socket.localPort!)!==proof)throw unavailable();const png=nativeImage.createFromBitmap(pixels,{width,height,scaleFactor:1}).toPNG();if(!png.length||png.length>MAX_BYTES)throw unavailable();return {png,width,height};}
   await request();
  }
  throw unavailable();
 }finally{clearTimeout(budget);context.signal.removeEventListener('abort',abort);reader.close();pixels.fill(0);}
}
const views=new Map<number,BrowserWindow>();
/** Fixed source-menu action. Endpoint/owner fields come only from live custody. */
export async function showWindowsInstallerConsole(parent:BrowserWindow,context:CustomerWindowsInstallerConsoleContext){
 if(app.isPackaged||process.env.NODE_ENV!=='development'||parent.isDestroyed()){context.dispose();throw unavailable();}
 return showWindowsConsole(context, 'Windows setup (view only)', parent);
}

export async function showDesktopWindowsVmConsole(context: CustomerWindowsInstallerConsoleContext) {
  try {
    const ownerProof = await nativeProof(context, 0);
    const console = await openCustomerVendorConsole({
      title: 'Windows Mini Computer',
      waitForFirstFrame: true,
      preload: path.join(__dirname, 'customer-vm-console-preload.js'),
      signal: context.signal,
      async endpoint() { return { kind: 'openvmm', host: '127.0.0.1', port: context.port }; },
      async assertLive() { context.assertCurrent(); },
      async assertConnected(localPort) {
        if (await nativeProof(context, localPort) !== ownerProof) throw unavailable();
      },
    });
    void console.closed.then(() => context.dispose());
  } catch (error) {
    context.dispose();
    throw error;
  }
}

async function showWindowsConsole(context:CustomerWindowsInstallerConsoleContext,title:string,parent?:BrowserWindow){
 const key = context.enginePid;
 let view:BrowserWindow|undefined;
 try{
  const captured=await frame(context);context.assertCurrent();if(parent?.isDestroyed())throw unavailable();views.get(key)?.close();
  view=new BrowserWindow({parent,title,width:Math.min(captured.width+28,1280),height:Math.min(captured.height+94,900),show:false,webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false,devTools:false}});views.set(key,view);
  view.webContents.setWindowOpenHandler(()=>({action:'deny'}));view.webContents.on('will-navigate',e=>e.preventDefault());
  const close=()=>{if(view&&!view.isDestroyed())view.close();};context.signal.addEventListener('abort',close,{once:true});parent?.once('closed',close);const timer=setTimeout(close,180000);
  view.once('closed',()=>{clearTimeout(timer);context.signal.removeEventListener('abort',close);parent?.off('closed',close);if(views.get(key)===view)views.delete(key);context.dispose();});
  const html='<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src data:; style-src \'unsafe-inline\'"><style>body{margin:0;background:#161616;color:#fff;font:13px system-ui}p{margin:12px}img{display:block;max-width:100%;height:auto;margin:auto}</style><p>View only · Snapshot '+new Date().toISOString()+'. Close and reopen this view to refresh.</p><img alt="Windows VM snapshot" src="data:image/png;base64,'+captured.png.toString('base64')+'">';captured.png.fill(0);
  await view.loadURL('data:text/html;charset=utf-8,'+encodeURIComponent(html));context.assertCurrent();view.show();
 }catch{const cancelled=context.signal.aborted;if(view&&!view.isDestroyed())view.close();else context.dispose();const error=unavailable() as Error&{code?:string};if(cancelled)error.code='AGLIT_INSTALLER_VIEW_CANCELLED';throw error;}
}
