import fs from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import {app,shell} from 'electron';
import {customerWindowsCodexRelease} from '../../host-setup-shared/src/contracts/customer-native-public-assets';
import {customerWindowsCodexDependencyProgram} from './customer-windows-codex-dependency-program';
import {customerWindowsPowerShell,customerWindowsPowerShellEnvironment} from '../electron/customer-windows-native';
import {ensureCustomerWindowsPrivateDirectory} from '../electron/customer-windows-private-custody';
import {openCustomerWindowsCodexResource} from './customer-windows-codex-resource';

type WindowsCodexLoginOptions={profile:string;assertOwner():Promise<unknown>;signal:AbortSignal};
/** Stage log for ChatGPT sign-in diagnosis. Records only stage names, timings and
 * error classes: never the OAuth URL, codes, tokens or CLI output. */
const logStage=(profile:string,stage:string,detail?:Record<string,string|number|boolean|null>)=>{
 const line=JSON.stringify({kind:'aglit-windows-codex-sign-in-v1',at:new Date().toISOString(),stage,...detail});
 console.warn(line);
 try{fs.appendFileSync(path.win32.join(profile,'codex-sign-in.log'),line+'\n',{mode:0o600});}catch{}
};
const errorName=(error:unknown)=>error instanceof Error?`${error.name}: ${error.message}`.slice(0,200):'unknown';
/** Resolve the pinned signed dependency into
 * this private app profile. Does not register an app or open a browser. */
export async function resolveCustomerWindowsCodexCommand(options:WindowsCodexLoginOptions,mode:'automatic'|'dependency'='dependency'):Promise<string>{
 await options.assertOwner();options.signal.throwIfAborted();
 if(!['automatic','dependency'].includes(mode))throw Error('Closed native Codex dependency operation required');
 const root=path.win32.join(options.profile,'codex-sign-in-'+customerWindowsCodexRelease.version);
 await ensureCustomerWindowsPrivateDirectory(root);
 const bytes=Buffer.concat([Buffer.from([239,187,191]),Buffer.from(customerWindowsCodexDependencyProgram)]),hash=createHash('sha256').update(bytes).digest('hex');
 const helper=path.win32.join(root,'dependency-'+hash+'.ps1');
 try{await fs.promises.writeFile(helper,bytes,{flag:'wx'});}catch(error){if((error as NodeJS.ErrnoException).code!=='EEXIST')throw error;}
 const stat=await fs.promises.lstat(helper);
 if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1||!(await fs.promises.readFile(helper)).equals(bytes))throw Error('Original native Codex dependency worker required');
 const sourceResource=!app.isPackaged&&process.env.NODE_ENV==='development'&&(openCustomerWindowsCodexResource as typeof openCustomerWindowsCodexResource&{readonly sourceDevelopment?:true}).sourceDevelopment===true;
 logStage(options.profile,'resource-open-start',{packaged:app.isPackaged,sourceResource});
 const packaged=app.isPackaged||sourceResource?await openCustomerWindowsCodexResource(options.signal):undefined;
 logStage(options.profile,'resource-open-done',{hasPackage:Boolean(packaged)});
 let command:string;
 try{
 await packaged?.assertCurrent();
 logStage(options.profile,'dependency-worker-start',{mode});
 command=await new Promise<string>((resolve,reject)=>{
  // Windows PowerShell cannot open a -File path longer than MAX_PATH. Execute
  // the same closed, byte-verified worker without resolving its long filename.
  const program=Buffer.from(customerWindowsCodexDependencyProgram,'utf16le').toString('base64');
  const child=spawn(customerWindowsPowerShell(),['-NoLogo','-NoProfile','-NonInteractive','-WindowStyle','Hidden','-EncodedCommand',program],{windowsHide:true,env:customerWindowsPowerShellEnvironment(),stdio:['pipe','pipe','ignore'],signal:options.signal});
  let result='',failed=false;const timeout=setTimeout(()=>{failed=true;child.kill();},300000);
  child.stdout.on('data',bytes=>{result+=bytes.toString();if(result.length>4096){failed=true;child.kill();}});child.stdin.on('error',()=>{});
  child.on('error',error=>{failed=true;logStage(options.profile,'dependency-worker-spawn-error',{error:errorName(error)});});child.once('close',code=>{clearTimeout(timeout);logStage(options.profile,'dependency-worker-closed',{code:code??null,failed,aborted:options.signal.aborted});if(failed||code!==0||options.signal.aborted)reject(Error('Official Codex sign-in dependency unavailable'));else resolve(result.trim());});
  child.stdin.end(JSON.stringify({root,mode,packagePath:packaged?.path??null}));
 });
 await packaged?.assertCurrent();
 }finally{await packaged?.close();}
 await options.assertOwner();options.signal.throwIfAborted();
 if(!path.win32.isAbsolute(command)||command.includes(String.fromCharCode(10))||command.includes(String.fromCharCode(13)))throw Error('Official Codex CLI required');return command;
}

/** Host login uses only its scoped verified official CLI dependency. No shell,
 * inherited Codex profile, token output or renderer-provided executable. */
export async function loginCustomerWindowsCodex(options:{profile:string;assertOwner():Promise<unknown>;signal:AbortSignal}):Promise<Buffer>{
 logStage(options.profile,'login-start');
 await options.assertOwner();options.signal.throwIfAborted();
 let command:string;
 try{command=await resolveCustomerWindowsCodexCommand(options,'dependency');}
 catch(error){logStage(options.profile,'dependency-failed',{error:errorName(error)});throw error;}
 logStage(options.profile,'dependency-ready');
 await options.assertOwner();options.signal.throwIfAborted();
 const directory=path.join(options.profile,'codex-login-'+randomUUID());
 await ensureCustomerWindowsPrivateDirectory(directory,true);
 const home=path.join(directory,'home'),codex=path.join(home,'.codex');
 await ensureCustomerWindowsPrivateDirectory(home);await ensureCustomerWindowsPrivateDirectory(codex);
 const controller=new AbortController();const abort=()=>controller.abort();options.signal.addEventListener('abort',abort,{once:true});
 if(options.signal.aborted)abort();
 const timeout=setTimeout(abort,10*60*1000);
 const env:NodeJS.ProcessEnv={SystemRoot:process.env.SystemRoot,WINDIR:process.env.WINDIR,COMSPEC:path.win32.join(process.env.SystemRoot!,'System32','cmd.exe'),
  USERPROFILE:home,HOME:home,CODEX_HOME:codex,APPDATA:home,LOCALAPPDATA:home,TEMP:directory,TMP:directory,
  PATH:path.win32.join(process.env.SystemRoot!,'System32')};
 const run=(args:string[])=>new Promise<void>((resolve,reject)=>{
  logStage(options.profile,'cli-start',{step:args.join(' ')});
  const child=spawn(command,['--config','cli_auth_credentials_store="file"','--config','forced_login_method="chatgpt"',...args],{cwd:home,env,windowsHide:true,shell:false,stdio:['ignore','pipe','pipe'],signal:controller.signal});
  let failed=false,output='',opening:Promise<void>|undefined;
  const observe=(bytes:Buffer)=>{
   if(args.length!==1||args[0]!=='login'||opening){bytes.fill(0);return;}
   if(output.length+bytes.length>16384){bytes.fill(0);failed=true;controller.abort();return;}
   output+=bytes.toString();bytes.fill(0);
   const match=output.match(/(?:^|\s)(https:\/\/auth\.openai\.com\/oauth\/authorize\?[^\s]+)(?=\s)/);
   if(!match)return;
   try{
    const url=new URL(match[1]);
    if(url.protocol!=='https:'||url.hostname!=='auth.openai.com'||url.port||url.username||url.password||url.hash||url.pathname!=='/oauth/authorize'||
      url.searchParams.get('response_type')!=='code'||url.searchParams.get('redirect_uri')!=='http://127.0.0.1:1455/auth/callback'||
      url.searchParams.get('code_challenge_method')!=='S256'||! /^[A-Za-z0-9_-]{43}$/.test(url.searchParams.get('code_challenge')??'')||
      !/^[A-Za-z0-9_-]{1,256}$/.test(url.searchParams.get('state')??''))throw Error('Closed native OAuth URL required');
    // The isolated CLI HOME must not choose the user's browser. Let the native
    // Host open only the signed CLI's validated OAuth URL; never log that URL.
    opening=(async()=>{await options.assertOwner();controller.signal.throwIfAborted();await shell.openExternal(url.toString());logStage(options.profile,'browser-opened');})();
    void opening.catch(error=>{logStage(options.profile,'browser-open-failed',{error:errorName(error)});failed=true;controller.abort();});output='';
   }catch{logStage(options.profile,'oauth-url-rejected');failed=true;output='';controller.abort();}
  };
  child.stdout.on('data',observe);child.stderr.on('data',observe);
  child.on('error',error=>{failed=true;logStage(options.profile,'cli-spawn-error',{error:errorName(error)});});child.once('exit',code=>{
   // A browser launched for OAuth can inherit the CLI's stdout/stderr pipes and
   // keep them open after the CLI exits, so 'close' may never fire. Settle on
   // process exit and release the pipes explicitly.
   output='';child.stdout.destroy();child.stderr.destroy();logStage(options.profile,'cli-closed',{step:args.join(' '),code:code??null,failed,aborted:controller.signal.aborted});void Promise.resolve(opening).then(()=>{if(failed||code!==0||controller.signal.aborted)reject(Error('Codex sign-in did not finish'));else resolve();},()=>reject(Error('Codex sign-in did not finish')));});
 });
 let bytes:Buffer|undefined;
 try{
  await run(['login']);await run(['login','status']);await options.assertOwner();options.signal.throwIfAborted();
  const file=path.join(codex,'auth.json'),stat=await fs.promises.lstat(file);
  if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1||stat.size<1||stat.size>65536)throw Error('Codex login unavailable');
  bytes=await fs.promises.readFile(file);logStage(options.profile,'login-saved');return Buffer.from(bytes);
 }catch(error){logStage(options.profile,'login-failed',{error:errorName(error)});throw error;
 }finally{bytes?.fill(0);clearTimeout(timeout);options.signal.removeEventListener('abort',abort);
  // Exclusively created, canonical, private test/login directory only.
  // The CLI's OAuth browser keeps its profile (under home) locked after the
  // CLI exits. The token file must go; the browser profile is removed when
  // possible and a failure there is logged rather than discarding the login.
  if((await fs.promises.realpath(directory)).toLowerCase()===directory.toLowerCase()&&!(await fs.promises.lstat(directory)).isSymbolicLink()){
   await fs.promises.rm(path.join(codex,'auth.json'),{force:true});
   // Removing a still-locked browser profile retries file by file and can block
   // for minutes, holding the saved login back. Remove it in the background.
   logStage(options.profile,'cleanup-start');
   void fs.promises.rm(directory,{recursive:true,maxRetries:5,retryDelay:400}).then(
    ()=>logStage(options.profile,'cleanup-done'),
    error=>logStage(options.profile,'cleanup-deferred',{error:errorName(error)}));
  }
 }
}
