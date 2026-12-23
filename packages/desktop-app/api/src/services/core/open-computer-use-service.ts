import { bindChatResourceCleanup, unbindChatResourceCleanup } from './chat-resource-cleanup';
import { trackChatResource } from './chat-resource-registry';
import type { NativeWindowId } from '@aglit-ai/types';
import { promisify } from 'util';
import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'child_process';
import { randomUUID, createHash } from 'crypto';
import fs from 'fs';
import path from 'path';
import { pathToFileURL } from 'url';
import { Worker } from 'worker_threads';
import type { OpenAutomationActionContext, OpenAutomationCapture, OpenAutomationNativeCall } from './open-automation-evidence';
import { OPEN_COMPUTER_WORKER_SOURCE } from './open-computer-use-worker';
import { createOpenComputerPeer } from './open-computer-use-peer';
import openComputerRelease from '../../../../scripts/utils/open-computer-use-release.json';
import {openComputerAgentSocket,closeOpenComputerAgent} from './open-computer-use-native-lifecycle';
import { PathManager } from '../../utils/path-manager';
import { verifyScreenControlExecutable } from './screen-control-native';

type Value = Record<string, any>;
type AppWindowFocusTarget = OpenAutomationCapture['target'] & { windowId: NativeWindowId };
type NativeWindowFocus = {processId?:number;bounds?:{x:number;y:number;width:number;height:number}};
type Peer = { initialize(): Promise<unknown>; request(method:string, params:Value, timeout?:number):Promise<Value>; close():void };
type Invocation = {id:string;employeeId:string;sessionId:string;signal?:AbortSignal;captureOnly:boolean;toolReason:string;
  assertAdmitted():Promise<void>;captures:Map<string,OpenAutomationCapture|null>;previewApps:Set<string>;previews:Map<string,Value>;resolve(result:Value):void;reject(error:Error):void};
type Session = {resourceId:string;agentSocket?:string;executable:string;worker:Worker;child:ChildProcessWithoutNullStreams;peer:Peer;initialized:Promise<unknown>;
  queue:Promise<unknown>;nativeQueue:Promise<unknown>;queued:number;closed:boolean;closing?:Promise<void>;active?:Invocation;idle?:NodeJS.Timeout};
const record=(value:unknown):Value=>value&&typeof value==='object'&&!Array.isArray(value)?value as Value:{};


// Windows runs Aglit's fork of the helper (native/open-computer-use-windows),
// built reproducibly and pinned as windowsBuild in the release file.
// Windows release signing changes the executable after the build's hash check.
// Match the same PE image as the builder and verify the packaged app's signer.
// The signer check starts PowerShell, which took over 20 s on a demo VM (Joe) and
// made every Computer Use action fail there. The helper's bytes are hashed on each
// call, so one accepted image is remembered for this app process and only a new
// image pays the check again.
const verifiedWindowsHelpers = new Map<string, string>();
async function signedWindowsHelper(file: string, bytes: Buffer, pin: string): Promise<boolean> {
  const pe = require('../../../../scripts/utils/pe-authenticode.cjs') as {
    signatureSize(bytes: Buffer): number;
    unsignedImageSha256(bytes: Buffer): string;
  };
  if (!pe.signatureSize(bytes) || pe.unsignedImageSha256(bytes) !== pin) return false;
  const digest = createHash('sha256').update(bytes).digest('hex');
  const key = JSON.stringify([process.execPath, file]);
  if (verifiedWindowsHelpers.get(key) === digest) return true;
  const powershell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const command = `$ErrorActionPreference='Stop'
$app=Get-AuthenticodeSignature -LiteralPath $env:AGLIT_VERIFY_DESKTOP
$helper=Get-AuthenticodeSignature -LiteralPath $env:AGLIT_VERIFY_HELPER
$same=[bool]($app.SignerCertificate -and $helper.SignerCertificate -and
    $app.SignerCertificate.Thumbprint -ceq $helper.SignerCertificate.Thumbprint)
if ($app.Status -ne 'Valid' -or $helper.Status -ne 'Valid' -or !$same) {
  [Console]::Error.Write("app=$($app.Status) helper=$($helper.Status) sameSigner=$same"); exit 1 }
(Get-FileHash -Algorithm SHA256 -LiteralPath $env:AGLIT_VERIFY_HELPER).Hash`;
  const started = Date.now();
  let stdout: string;
  try {
    ({ stdout } = await promisify(execFile)(powershell, ['-NoProfile', '-NonInteractive', '-Command', command], {
      windowsHide: true, timeout: 120_000, maxBuffer: 4096, encoding: 'utf8',
      env: { SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR, AGLIT_VERIFY_DESKTOP: process.execPath, AGLIT_VERIFY_HELPER: file },
    }));
  } catch (error) {
    const failure = error as { killed?: boolean; code?: unknown; stderr?: unknown };
    // Closed values only: Windows' own status names, never paths or the command.
    const detail = /^app=\w+ helper=\w+ sameSigner=\w+$/.exec(String(failure.stderr ?? '').trim())?.[0];
    console.error('[OpenComputerUse] Windows helper signature check failed', {
      timedOut: failure.killed === true, exitCode: typeof failure.code === 'number' ? failure.code : undefined,
      elapsedMs: Date.now() - started, detail });
    throw Error(failure.killed === true
      ? 'Windows took longer than two minutes to check the Computer Use helper signature. Try again.'
      : 'Windows did not accept the Computer Use helper signature' + (detail ? ' (' + detail + ').' : '.'));
  }
  if (stdout.trim().toLowerCase() !== digest) return false;
  if (Date.now() - started > 10_000)
    console.warn('[OpenComputerUse] Windows helper signature check was slow', { elapsedMs: Date.now() - started });
  verifiedWindowsHelpers.set(key, digest);
  return true;
}

/** The pinned fork build: the packaged resource, or in a source checkout the
 * output of `pnpm run build:open-computer-use-windows` when it exists. */
async function resolveWindowsForkHelper(resources: string | undefined): Promise<string | undefined> {
  const pin = openComputerRelease.windowsBuild.files[process.arch === 'x64' ? 'amd64' : 'arm64'];
  const built = path.join('.build', 'open-computer-use-windows', process.arch, 'open-computer-use.exe');
  const candidates = resources ? [path.join(resources, 'bin', 'open-computer-use.exe')] : [
    path.resolve(__dirname, '../../../..', built),
    path.resolve(process.cwd(), 'packages/desktop-app', built),
    path.resolve(process.cwd(), built),
  ];
  for (const file of candidates) {
    let stat: fs.Stats;
    try { stat = fs.lstatSync(file); } catch { continue; }
    if (!stat.isFile() || stat.isSymbolicLink()) throw Error('Invalid Open Computer Use Windows helper.');
    const bytes = fs.readFileSync(file);
    const accepted = createHash('sha256').update(bytes).digest('hex') === pin ||
      (resources !== undefined && await signedWindowsHelper(file, bytes, pin));
    if (!accepted || !bytes.equals(fs.readFileSync(file))) throw Error('Open Computer Use Windows helper differs from the pinned build.');
    return file;
  }
  if (resources) throw Error('Open Computer Use Windows helper is missing from this install.');
  return undefined;
}

/** Resolve the exact published dependency or explicit packaged resource. No
 * proprietary plugin cache, PATH search, helper installation or automatic repair. */
export async function resolveOpenComputerUseAssets():Promise<{root:string;repl:string;executable:string}>{
  const resources=(process as NodeJS.Process&{resourcesPath?:string}).resourcesPath;
  const packaged=resources&&path.join(resources,'open-computer-use');
  const root=packaged&&fs.existsSync(packaged)?packaged:path.dirname(require.resolve('open-computer-use/package.json'));
  const manifest=JSON.parse(fs.readFileSync(path.join(root,'package.json'),'utf8'));
  if(manifest.name!=='open-computer-use'||manifest.version!=='1.1.3')throw Error('Pinned open-computer-use@1.1.3 runtime required.');
  const repl=path.join(root,'scripts/node-repl/open-computer-use-repl.mjs');
  if(createHash('sha256').update(fs.readFileSync(repl)).digest('hex')!=='c81c5a3c3cadc706b55f8b2501be9b9f7d6ddfda28f4ab8fa161406b80d9e196')
    throw Error('Open Computer Use REPL differs from the pinned published archive.');
  if(!['arm64','x64'].includes(process.arch)||!['darwin','win32','linux'].includes(process.platform))throw Error('Unsupported native Computer Use platform.');
  let executable=process.platform==='darwin'?path.join(root,'dist/Open Computer Use.app/Contents/MacOS/OpenComputerUse'):
    path.join(root,'dist',process.platform==='win32'?'windows':'linux',process.arch==='x64'?'amd64':'arm64',process.platform==='win32'?'open-computer-use.exe':'open-computer-use');
  const nativePrefix=process.platform==='darwin'?'dist/Open Computer Use.app/':`dist/${process.platform==='win32'?'windows':'linux'}/${process.arch==='x64'?'amd64':'arm64'}/`;
  // A source checkout without the fork build falls back to the published helper.
  const windowsFork=process.platform==='win32'?await resolveWindowsForkHelper(root===packaged?resources:undefined):undefined;
  if(windowsFork)executable=windowsFork;
  for(const [file,sha256] of Object.entries(openComputerRelease.files)){
    if(!file.startsWith(nativePrefix)&&!file.startsWith('scripts/node-repl/'))continue;
    if(windowsFork&&file.startsWith(nativePrefix))continue;
    const target=path.join(root,file);
    const stat = fs.lstatSync(target);
    if (!stat.isFile() || stat.isSymbolicLink()) throw Error('Invalid Open Computer Use file: '+file);
    const bytes = fs.readFileSync(target);
    if (createHash('sha256').update(bytes).digest('hex') === sha256) continue;
    throw Error('Open Computer Use runtime differs from pinned published file: '+file);
  }
  if(process.platform==='darwin'){
    executable=await verifyScreenControlExecutable(PathManager.getScreenCaptureHelperPath());
  }
  fs.accessSync(executable,process.platform==='win32'?fs.constants.R_OK:fs.constants.X_OK);
  return {root,repl,executable};
}

/** Unrestricted Node code runs in an owned worker. The host brokers native
 * actions, revalidates authority and records original receipts before returning. */
export class OpenComputerUseService {
  private readonly sessions=new Map<string,Session>();
  private readonly opening=new Map<string,Promise<Session>>();
  constructor(private readonly options:{onNativeCall?:(call:OpenAutomationNativeCall)=>Promise<void>;
    focusWindow?:(target:AppWindowFocusTarget,assertCurrent:()=>Promise<void>)=>Promise<NativeWindowFocus>;
    captureWindowPreview?:(target:OpenAutomationCapture['target'],processId:number,assertCurrent:()=>Promise<void>)=>Promise<Value|undefined>}={}){}
  private key(employeeId:string,sessionId:string):string{
    if(!employeeId||!sessionId)throw Error('Computer employee and session are required.');
    return JSON.stringify([employeeId,sessionId]);
  }
  private async create(key:string):Promise<Session>{
    if(this.sessions.size+this.opening.size>=8)throw Error('Computer runtime capacity reached; close an idle session.');
    const assets=await resolveOpenComputerUseAssets();
    const namespace=randomUUID();
    const child=spawn(assets.executable,process.platform==='darwin'?['--capture-connect','computer-use']:['mcp'],{cwd:assets.root,windowsHide:true,stdio:['pipe','pipe','pipe'],env:{...process.env,
      OPEN_COMPUTER_USE_IMAGE_FORMAT:'png',OPEN_COMPUTER_USE_ACTION_READ_BACK:'0',
      OPEN_COMPUTER_USE_AGENT_SOCKET_NAMESPACE:namespace,OPEN_COMPUTER_USE_ALLOW_GLOBAL_POINTER_FALLBACKS:'0',OPEN_COMPUTER_USE_VIRTUAL_DISPLAY_ENABLED:'false',
      // Mac starts a named app that is not running; Windows only does so with this flag.
      OPEN_COMPUTER_USE_WINDOWS_ALLOW_APP_LAUNCH:'1'}});
    const peer:Peer=createOpenComputerPeer(pathToFileURL(assets.repl).href,child);
    const worker=new Worker(OPEN_COMPUTER_WORKER_SOURCE,{eval:true,workerData:{replUrl:pathToFileURL(assets.repl).href}});
    const session:Session={resourceId:`open-computer:${namespace}`,agentSocket:process.platform==='darwin'?undefined:openComputerAgentSocket(namespace),executable:assets.executable,worker,child,peer,initialized:peer.initialize(),queue:Promise.resolve(),nativeQueue:Promise.resolve(),queued:0,closed:false};
    session.initialized.catch(()=>{});this.sessions.set(key,session);
    worker.on('message',message=>{
      const active = session.active;
      if (message?.type === 'result' && active && active.id === message.invocationId) active.resolve(record(message.result));
      else if(message?.type==='native'){
        const dispatch=async()=>{
          try{
            const active=session.active;
            if(!active||active.id!==message.invocationId)throw Error('Original computer invocation is no longer active.');
            const result=await this.dispatch(session,active,message.method,record(message.params));
            if(!session.closed)worker.postMessage({type:'response',id:message.id,result});
          }catch(error){if(!session.closed)worker.postMessage({type:'response',id:message.id,error:error instanceof Error?error.message:String(error)});}
        };
        session.nativeQueue=session.nativeQueue.catch(()=>{}).then(dispatch);
      }
    });
    const failed=(error:Error)=>{session.active?.reject(error);this.retireInBackground(key,session);};
    worker.on('error',failed);worker.on('exit',code=>{if(!session.closed)failed(Error('Computer JavaScript worker exited (code '+code+').'));});
    child.on('error',failed);child.on('exit',()=>{if(!session.closed)failed(Error('Native Computer Use process exited.'));});
    try{await session.initialized;if(session.closed)throw Error('Computer runtime closed during initialization.');}
    catch(error){await this.retire(key,session);throw error;}
    const [employeeId,sessionId]=JSON.parse(key) as [string,string];
    trackChatResource('automation-session',session.resourceId,{employeeId,sessionId});
    bindChatResourceCleanup('automation-session',session.resourceId,{employeeId,sessionId},async()=>{
      if(this.sessions.get(key)!==session||session.closed||session.active||session.queued||this.opening.has(key))return false;
      await this.retire(key,session);return true;
    });
    trackChatResource('capture-helper',`${session.resourceId}:native`,{employeeId,sessionId});
    trackChatResource('background-process',`${session.resourceId}:worker`,{employeeId,sessionId});
    return session;
  }
  private async admitted(session:Session,invocation:Invocation):Promise<void>{
    if(session.closed||session.active!==invocation||invocation.signal?.aborted)throw Error('Computer execution cancelled.');
    await invocation.assertAdmitted();
    if(session.closed||session.active!==invocation||invocation.signal?.aborted)throw Error('Computer execution cancelled.');
  }
  private observeWindow(result:Value){
    if(result.isError||!Array.isArray(result.content))return;
    const text=result.content.filter((item:any)=>item?.type==='text').map((item:any)=>String(item.text)).join('\n');
    const app=/^App=(.+?) \(pid (\d+)\)/m.exec(text);
    const window=/^Window: ("(?:[^"\\]|\\.)*"), App: (.+)\.$/m.exec(text);
    if(!app||!window)return;
    return {
      target:{appId:app[1],appName:window[2],windowName:JSON.parse(window[1])},
      processId:Number(app[2]),
    };
  }
  private capture(result:Value,target:OpenAutomationCapture['target']):OpenAutomationCapture|undefined{
    const images=result.content.filter((item:any)=>item?.type==='image');
    if(images.length!==1||!['image/png','image/jpeg'].includes(images[0].mimeType))return;
    const image=images[0];if(typeof image.data!=='string'||image.data.length>14*1024*1024)return;
    const bytes=Buffer.from(image.data,'base64');if(bytes.toString('base64')!==image.data)return;
    // No OS window ID is attested in the published native snapshot. Preserve
    // snapshot-only identity; never guess a frontmost/same-title window.
    return {version:1,backend:'open-computer-use',target,
      mimeType:image.mimeType,sha256:createHash('sha256').update(bytes).digest('hex')};
  }
  private async dispatch(session:Session,invocation:Invocation,method:string,params:Value):Promise<Value>{
    if(method!=='tools/call'||typeof params.name!=='string')throw Error('Only native Computer Use tool calls are admitted.');
    const args={...record(params.arguments)};
    if(invocation.captureOnly&&!['get_app_state','list_apps','query'].includes(params.name))throw Error('Capture invocation cannot perform native input.');
    // Upstream getScreenshot truncates text to one character. Retain identity in
    // the SAME genuine native response as the original frame.
    if(params.name==='get_app_state'&&(typeof args.text_limit!=='number'||args.text_limit<2048))args.text_limit=2048;
    await this.admitted(session,invocation);await session.initialized;await this.admitted(session,invocation);
    const result=record(await session.peer.request(method,{name:params.name,arguments:args},25_000));
    delete result._meta;
    const observedWindow=this.observeWindow(result);
    const capture=observedWindow && this.capture(result,observedWindow.target);
    if(capture){
      result._meta={'aglit/openAutomationCapture':capture};
      const prior=invocation.captures.get(capture.sha256);
      invocation.captures.set(capture.sha256,prior===null||prior&&JSON.stringify(prior.target)!==JSON.stringify(capture.target)?null:capture);
      invocation.previews.set(JSON.stringify(capture.target),{
        content:result.content.filter((item:any)=>item.type==='image'),_meta:result._meta,isError:false,
      });
    }
    if(typeof args.app==='string'&&args.app.trim()){
      // An explicit observation owns the returned AX indexes, including queries
      // and text-only snapshots. A hidden preview must not replace that state.
      if(capture||params.name==='get_app_state'||params.name==='query')invocation.previewApps.delete(args.app);
      else invocation.previewApps.add(args.app);
    }
    await this.options.onNativeCall?.({backend:'open-computer-use',employeeId:invocation.employeeId,sessionId:invocation.sessionId,
      invocationId:invocation.id,toolReason:invocation.toolReason,callId:randomUUID(),tool:params.name,arguments:args,result,...(capture?{target:capture.target}:{})});
    // An explicit snapshot capture opt-out also applies to the hidden verified preview.
    if(observedWindow&&args.include_screenshot!==false&&this.options.captureWindowPreview){
      // Text-only observations can also identify the app and window. Capture a
      // separate verified window frame without replacing the caller's AX state.
      const {target,processId}=observedWindow;
      if(Number.isSafeInteger(processId)&&processId>0){
        let preview:Value|undefined;
        try{preview=await this.options.captureWindowPreview(target,processId,()=>this.admitted(session,invocation));}
        catch{await this.admitted(session,invocation);}
        if(preview){
            const exact=preview._meta?.['aglit/openAutomationCapture'] as OpenAutomationCapture;
            invocation.previews.set(JSON.stringify(target),preview);
            await this.options.onNativeCall?.({backend:'open-computer-use',employeeId:invocation.employeeId,sessionId:invocation.sessionId,
              invocationId:invocation.id,toolReason:invocation.toolReason,callId:randomUUID(),tool:'capture_window',
              arguments:{appId:exact.target.appId,windowId:exact.target.windowId},target:exact.target,result:preview});
        }
      }
    }
    await this.admitted(session,invocation);return result;
  }
  async execute(employeeId:string,sessionId:string,code:string,toolReason:string,signal?:AbortSignal,captureOnly=false,
    assertAdmitted:()=>Promise<void>=async()=>{}):Promise<{result:Value;invocationId:string;preview?:Value}>{
    const key=this.key(employeeId,sessionId);if(signal?.aborted)throw Error('Computer execution cancelled.');await assertAdmitted();
    let session=this.sessions.get(key);
    // An idle expiry or Desktop restart discards JavaScript bindings. Never run
    // a deferred script against a newly created, empty REPL as if its app handles
    // survived. This is a recovery hint, not an authorization/code sandbox.
    if(!session&&!this.opening.has(key)&&!/\bcua\s*\.\s*get(?:App|State)\s*\(/.test(code)){
      return {invocationId:randomUUID(),result:{isError:true,
        content:[{type:'text',text:'Computer runtime state is unavailable after startup, idle expiry, or restart. The supplied script was not executed. Initialize with await cua.getState() or bind the original app with await cua.getApp(...), inspect its current state, and then issue a new action. Do not replay a stale approval or use old element indexes.'}],
        structuredContent:{success:false,errorCode:'computer_runtime_state_unavailable',scriptExecuted:false}}};
    }
    if(!session){let pending=this.opening.get(key);if(!pending){pending=this.create(key);this.opening.set(key,pending);}
      try{session=await pending;}finally{this.opening.delete(key);}}
    const current=session;
    for(const [kind,id] of [['automation-session',current.resourceId],['capture-helper',`${current.resourceId}:native`],['background-process',`${current.resourceId}:worker`]] as const)
      trackChatResource(kind,id,{employeeId,sessionId});
    if(current.queued>=8)throw Error('Computer execution queue is full.');current.queued++;
    const run=current.queue.catch(()=>{}).then(async()=>{
      if(current.closed)throw Error('Computer execution cancelled.');
      if(signal?.aborted){await this.retire(key,current);throw Error('Computer execution cancelled.');}if(current.idle)clearTimeout(current.idle);
      const invocationId=randomUUID();let timer:NodeJS.Timeout|undefined;
      const abort=()=>{current.active?.reject(Error('Computer execution cancelled.'));this.retireInBackground(key,current);};
      const resultPromise=new Promise<Value>((resolve,reject)=>{
        current.active={id:invocationId,employeeId,sessionId,signal,captureOnly,toolReason,assertAdmitted,captures:new Map(),previewApps:new Set(),previews:new Map(),resolve,reject};
      });resultPromise.catch(()=>{});signal?.addEventListener('abort',abort,{once:true});
      try{
        await this.admitted(current,current.active!);
        timer=setTimeout(()=>{current.active?.reject(Error('Computer execution timed out; runtime closed.'));this.retireInBackground(key,current);},30_000);
        current.worker.postMessage({type:'execute',invocationId,code});
        const result=await resultPromise;await current.nativeQueue;
        // Reuse only app selectors actually used by this invocation. A list of
        // running apps is never permission to capture an arbitrary frontmost app.
        for(const app of [...current.active!.previewApps]){
          try{
            await this.dispatch(current,current.active!,'tools/call',{
              name:'get_app_state',arguments:{app,text_limit:2048,include_screenshot:true},
            });
          }catch{
            // Keep a successful action's result when visual readback is unavailable,
            // but never continue past cancellation or revoked admission.
            await this.admitted(current,current.active!);
          }
        }
        const captures=current.active!.captures;delete result._meta;
        const images=Array.isArray(result.content)?result.content.filter((item:any)=>item?.type==='image'):[];
        if(images.length===1&&typeof images[0].data==='string'){
          const sha=createHash('sha256').update(Buffer.from(images[0].data,'base64')).digest('hex');const capture=captures.get(sha);
          if(capture&&capture.mimeType===images[0].mimeType)result._meta={'aglit/openAutomationCapture':capture};
        }
        const previews=current.active!.previews;
        return {result,invocationId,preview:previews.size===1?previews.values().next().value:undefined};
      }catch(error){await this.retire(key,current);throw error;}
      finally{
        if(timer)clearTimeout(timer);signal?.removeEventListener('abort',abort);current.active=undefined;
        if(!current.closed){current.idle=setTimeout(()=>this.retireInBackground(key,current),15*60_000);current.idle.unref();}
      }
    });current.queue=run;try{return await run;}finally{current.queued--;}
  }
  /** Called only with the scoped registry's verified native target. Snapshot-only
   * captures cannot be promoted to focusable windows by title or frontmost state. */
  async focusWindow(employeeId:string,sessionId:string,target:AppWindowFocusTarget,signal?:AbortSignal,
    assertAdmitted:()=>Promise<void>=async()=>{},toolReason='Focus the window',actionContext?:OpenAutomationActionContext):Promise<AppWindowFocusTarget & NativeWindowFocus>{
    this.key(employeeId,sessionId);
    if (!this.options.focusWindow)
      throw Error('This capture has no verified native window focus target.');
    const assertCurrent=async()=>{if(signal?.aborted)throw Error('Native focus cancelled.');await assertAdmitted();if(signal?.aborted)throw Error('Native focus cancelled.');};
    await assertCurrent();
    const native = await this.options.focusWindow(target,assertCurrent);
    await this.options.onNativeCall?.({backend:'open-computer-use',employeeId,sessionId,invocationId:randomUUID(),callId:randomUUID(),
      tool:'focus_window',toolReason,actionContext,arguments:{appId:target.appId,windowId:target.windowId},target,
      result:{content:[{type:'text',text:'Focused the verified native window.'}],structuredContent:{...target,...native},isError:false}});
    await assertCurrent();
    return {...target,...native};
  }
  private retireInBackground(key:string,session:Session):void{
    void this.retire(key,session).catch(()=>console.warn('[OpenComputerUse] Owned native runtime closure could not be confirmed.'));
  }
  private async retire(key:string,session:Session):Promise<void>{
    if(session.closing)return session.closing;
    session.closed=true;
    if(session.idle)clearTimeout(session.idle);session.active?.reject(Error('Computer runtime closed.'));
    session.closing=(async()=>{
      const exited=new Promise<void>(resolve=>{
        if(session.child.exitCode!==null||session.child.signalCode!==null){resolve();return;}
        session.child.once('close',()=>resolve());
      });
      session.peer.close();
      await Promise.all([session.worker.terminate(),exited]);
      await closeOpenComputerAgent(session.agentSocket,session.executable);
      const [employeeId,sessionId]=JSON.parse(key) as [string,string];
      unbindChatResourceCleanup('automation-session',session.resourceId,{employeeId,sessionId});
      for(const [kind,id] of [['automation-session',session.resourceId],['capture-helper',`${session.resourceId}:native`],['background-process',`${session.resourceId}:worker`]] as const)
        trackChatResource(kind,id,{employeeId,sessionId},true);
      if(this.sessions.get(key)===session)this.sessions.delete(key);
    })();
    return session.closing;
  }
  async close(employeeId:string,sessionId:string):Promise<void>{
    const key=this.key(employeeId,sessionId);await this.opening.get(key)?.catch(()=>{});
    const session=this.sessions.get(key);if(session)await this.retire(key,session);
  }
  async revoke(employeeId:string,sessionId:string):Promise<void>{await this.close(employeeId,sessionId);}
}
