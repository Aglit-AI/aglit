import fs from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import {app,shell} from 'electron';
import {customerWindowsCodexRelease} from '../../host-setup-shared/src/contracts/customer-native-public-assets';
import {customerWindowsCodexDependencyProgram} from './customer-windows-codex-dependency-program';
import {customerWindowsPowerShell,customerWindowsPowerShellEnvironment} from '../../desktop-app/electron/customer-windows-native';
import {ensureCustomerWindowsPrivateDirectory} from '../../desktop-app/electron/customer-windows-private-custody';
import {openCustomerWindowsCodexResource} from './customer-windows-codex-resource';

type WindowsCodexLoginOptions={profile:string;assertOwner():Promise<unknown>;signal:AbortSignal};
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
 const packaged=app.isPackaged||sourceResource?await openCustomerWindowsCodexResource(options.signal):undefined;
 let command:string;
 try{
 await packaged?.assertCurrent();
 command=await new Promise<string>((resolve,reject)=>{
  // Windows PowerShell cannot open a -File path longer than MAX_PATH. Execute
  // the same closed, byte-verified worker without resolving its long filename.
  const program=Buffer.from(customerWindowsCodexDependencyProgram,'utf16le').toString('base64');
  const child=spawn(customerWindowsPowerShell(),['-NoLogo','-NoProfile','-NonInteractive','-WindowStyle','Hidden','-EncodedCommand',program],{windowsHide:true,env:customerWindowsPowerShellEnvironment(),stdio:['pipe','pipe','ignore'],signal:options.signal});
  let result='',failed=false;const timeout=setTimeout(()=>{failed=true;child.kill();},300000);
  child.stdout.on('data',bytes=>{result+=bytes.toString();if(result.length>4096){failed=true;child.kill();}});child.stdin.on('error',()=>{});
  child.on('error',()=>{failed=true;});child.once('close',code=>{clearTimeout(timeout);if(failed||code!==0||options.signal.aborted)reject(Error('Official Codex sign-in dependency unavailable'));else resolve(result.trim());});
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
 await options.assertOwner();options.signal.throwIfAborted();
 const command=await resolveCustomerWindowsCodexCommand(options,'dependency');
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
    opening=(async()=>{await options.assertOwner();controller.signal.throwIfAborted();await shell.openExternal(url.toString());})();
    void opening.catch(()=>{failed=true;controller.abort();});output='';
   }catch{failed=true;output='';controller.abort();}
  };
  child.stdout.on('data',observe);child.stderr.on('data',observe);
  child.on('error',()=>{failed=true;});child.once('close',code=>{output='';void Promise.resolve(opening).then(()=>{if(failed||code!==0||controller.signal.aborted)reject(Error('Codex sign-in did not finish'));else resolve();},()=>reject(Error('Codex sign-in did not finish')));});
 });
 let bytes:Buffer|undefined;
 try{
  await run(['login']);await run(['login','status']);await options.assertOwner();options.signal.throwIfAborted();
  const file=path.join(codex,'auth.json'),stat=await fs.promises.lstat(file);
  if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1||stat.size<1||stat.size>65536)throw Error('Codex login unavailable');
  bytes=await fs.promises.readFile(file);return Buffer.from(bytes);
 }finally{bytes?.fill(0);clearTimeout(timeout);options.signal.removeEventListener('abort',abort);
  // Exclusively created, canonical, private test/login directory only.
  if((await fs.promises.realpath(directory)).toLowerCase()===directory.toLowerCase()&&!(await fs.promises.lstat(directory)).isSymbolicLink())await fs.promises.rm(directory,{recursive:true});
 }
}
