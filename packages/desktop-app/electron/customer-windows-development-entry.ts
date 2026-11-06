// Bundle this fixed entry once into the native Dev shell. Source generations
// never supply their own admission code and public packaged entrypoints stay sealed.
import path from 'node:path';
import {createHash} from 'node:crypto';
import {readCustomerWindowsGuestLocalOwner} from '../api/src/services/user/customer-windows-guest-local-owner';
import {createWindowsDevelopmentGenerationRegistry,type RetainedWindowsDevelopmentGeneration,type WindowsDevelopmentShell,type WindowsDevelopmentSource} from './customer-windows-development-source';
const {holdPrivateFiles}=require('../api/src/services/deploy/runtime-release-windows-custody.cjs');
const originalFs=require('original-fs') as typeof import('node:fs');
const hash=/^[a-f0-9]{64}$/;
const sha=(b:Buffer)=>createHash('sha256').update(b).digest('hex');
const closed=(v:any,keys:string[])=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).sort().join(',')===[...keys].sort().join(',');
const equal=(a:any,b:any)=>JSON.stringify(a,Object.keys(a).sort())===JSON.stringify(b,Object.keys(b).sort());
const bytes=(p:string,max:number)=>{const s=originalFs.lstatSync(p);if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||s.size<1||s.size>max||originalFs.realpathSync(p).toLowerCase()!==p.toLowerCase())throw Error('Canonical native development bytes required');return originalFs.readFileSync(p);};

type StartupPhase='native-admission'|'native-shell-descriptor'|'native-shell-custody'|'native-shell-files'|'source-session'|'original-dependencies'|'source-generation'|'source-services'|'runtime-start';
let startupPhase:StartupPhase='native-admission',startupFailureReported=false;
function reportStartupFailure(error:unknown,directory?:string){
  if(startupFailureReported)return;startupFailureReported=true;
  const errorClass=error instanceof Error&&['Error','TypeError','SyntaxError','RangeError','ReferenceError','EvalError','URIError','AggregateError','AbortError','TimeoutError','SystemError'].includes(error.name)?error.name:'Error';
  const rawCode=error&&typeof error==='object'?(error as {code?:unknown}).code:undefined;
  const code=typeof rawCode==='string'&&['ENOENT','EACCES','EPERM','ENOTDIR','EISDIR','EINVAL','MODULE_NOT_FOUND','ERR_MODULE_NOT_FOUND','ETIMEDOUT'].includes(rawCode)?rawCode:'UNAVAILABLE';
  const value=JSON.stringify({kind:'aglit-windows-source-startup-failure-v1',phase:startupPhase,errorClass,code})+'\n';
  process.stderr.write(value);
  // Only a matched native owner/session with its custody still held may persist
  // this bounded record. An older failure is never overwritten.
  if(directory)try{originalFs.writeFileSync(path.join(directory,'startup-failure.json'),value,{flag:'wx',mode:0o600});}catch{}
}

export async function startWindowsCustomerDevelopmentEntry(){
  if(process.platform!=='win32'||process.arch!=='x64'||!process.versions.electron||!process.versions.modules)throw Error('The genuine native Windows development shell is required');
  const selector=(prefix:string,pattern:RegExp)=>{const values=process.argv.filter(v=>v.startsWith(prefix));if(values.length!==1||!pattern.test(values[0].slice(prefix.length)))throw Error('A closed development selection is required');return values[0].slice(prefix.length);};
  const sessionId=selector('--aglit-windows-source-session=',/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
  const generation=selector('--aglit-development-generation=',hash);
  // The flag selects the original OS-owner proof; it cannot manufacture one.
  process.env.AGLIT_LOCAL_GUEST='1';
  const profile=path.join(process.env.LOCALAPPDATA??'','Aglit Customer Guest','profile');
  const owner=readCustomerWindowsGuestLocalOwner(profile);if(!owner)throw Error('The original Windows guest is required');
  const shellRoot=path.dirname(process.execPath),fingerprint=path.basename(shellRoot);
  if(!hash.test(fingerprint)||shellRoot.toLowerCase()!==path.join(profile,'development','native-shell',fingerprint).toLowerCase())throw Error('The original native development shell root is required');
  startupPhase='native-shell-descriptor';
  const shellFile=path.join(shellRoot,'shell.json'),shellBytes=bytes(shellFile,2*1024**2),native=JSON.parse(shellBytes.toString('utf8'));
  if(!closed(native,['kind','baselineFingerprint','electronVersion','nodeModuleVersion','arch','executableSha256','files'])||native.kind!=='aglit-windows-desktop-source-shell-v1'||native.baselineFingerprint!==fingerprint||native.arch!=='x64'||native.electronVersion!==process.versions.electron||native.nodeModuleVersion!==process.versions.modules||!hash.test(native.executableSha256)||!Array.isArray(native.files)||native.files.length<1||native.files.length>4000)throw Error('An admitted original Windows native shell is required');
  const nativeNames=new Set<string>();let total=0;
  for(const row of native.files){if(!closed(row,['path','bytes','sha256'])||typeof row.path!=='string'||row.path.length>240||row.path.split('/').some((p:string)=>!p||p==='.'||p==='..'||/[\\:\x00-\x1f<>"|?*]/.test(p)||/[. ]$/.test(p))||!Number.isSafeInteger(row.bytes)||row.bytes<1||row.bytes>512*1024**2||!hash.test(row.sha256)||nativeNames.has(row.path.toLowerCase()))throw Error('A bounded native shell closure is required');nativeNames.add(row.path.toLowerCase());total+=row.bytes;}
  if(total>2*1024**3||!nativeNames.has(path.basename(process.execPath).toLowerCase())||!nativeNames.has('resources/app/index.cjs')||!nativeNames.has('resources/original-dependencies.json')||nativeNames.has('resources/app.asar')||
    __filename.toLowerCase()!==path.join(shellRoot,'resources','app','index.cjs').toLowerCase())throw Error('The pinned native executable and fixed source entry are required');
  startupPhase='native-shell-custody';
  const nativeHeld=await holdPrivateFiles(shellRoot,[shellFile,...native.files.map((r:any)=>path.join(shellRoot,...r.path.split('/')))],profile);
  let reportDirectory:string|undefined;
  let sessionHeld:any,originalHeld:any,source:RetainedWindowsDevelopmentGeneration|undefined;
  try{
    startupPhase='native-shell-files';
    nativeHeld.assertCurrent();if(!bytes(shellFile,2*1024**2).equals(shellBytes))throw Error('The native shell descriptor changed');
    for(const row of native.files){const b=bytes(path.join(shellRoot,...row.path.split('/')),512*1024**2);if(b.length!==row.bytes||sha(b)!==row.sha256)throw Error('The admitted native shell changed');}
    if(sha(bytes(process.execPath,256*1024**2))!==native.executableSha256)throw Error('The native executable differs');
    const shell:WindowsDevelopmentShell=Object.freeze({baselineFingerprint:fingerprint,electronVersion:native.electronVersion,nodeModuleVersion:native.nodeModuleVersion,arch:'x64',executableSha256:native.executableSha256});
    startupPhase='source-session';
    const directory=path.join(profile,'development',sessionId),sessionFile=path.join(directory,'session.json');
    sessionHeld=await holdPrivateFiles(directory,[sessionFile],profile);
    const session=JSON.parse(bytes(sessionFile,8192).toString('utf8'));
    if(!closed(session,['kind','sourceSessionId','owner','shell'])||session.kind!=='aglit-windows-desktop-source-session-v1'||session.sourceSessionId!==sessionId||!equal(session.owner,owner)||!equal(session.shell,shell))throw Error('The native Host source session is required');
    reportDirectory=directory;
    startupPhase='original-dependencies';
    // The original installed archive supplies JS dependencies absent from the
    // unpacked native tree. Its pin is part of this Host-admitted fixed shell,
    // and native read-only handles retain it across every warm source generation.
    const dependencies=JSON.parse(bytes(path.join(shellRoot,'resources','original-dependencies.json'),8192).toString('utf8'));
    if(!closed(dependencies,['kind','path','bytes','sha256'])||dependencies.kind!=='aglit-windows-original-dependencies-v1'||dependencies.path!=='resources/app.asar'||!Number.isSafeInteger(dependencies.bytes)||dependencies.bytes<1||dependencies.bytes>8*1024**3||!hash.test(dependencies.sha256))throw Error('The admitted original dependency archive pin is required');
    const originalRoot=path.dirname(profile),originalApplication=path.join(originalRoot,'application'),originalArchive=path.join(originalApplication,'resources','app.asar');
    const originalResources=path.join(originalApplication,'resources','app.asar.unpacked');
    originalHeld=await holdPrivateFiles(originalApplication,[originalArchive],originalRoot);
    originalHeld.assertCurrent();
    const archiveStat=originalFs.lstatSync(originalArchive);
    if(!archiveStat.isFile()||archiveStat.isSymbolicLink()||archiveStat.nlink!==1||archiveStat.size!==dependencies.bytes||originalFs.realpathSync(originalArchive).toLowerCase()!==originalArchive.toLowerCase())throw Error('The original installed dependency archive changed');
    const archiveHash=createHash('sha256');let archiveBytes=0;
    for await(const chunk of originalFs.createReadStream(originalArchive)){archiveBytes+=chunk.length;if(archiveBytes>dependencies.bytes)throw Error('The original dependency archive exceeds its admitted size');archiveHash.update(chunk);}
    originalHeld.assertCurrent();
    if(archiveBytes!==dependencies.bytes||archiveHash.digest('hex')!==dependencies.sha256)throw Error('The original installed dependency archive differs from its admitted baseline');
    process.env.NODE_ENV='development';process.env.AGLIT_RUNTIME_MODE='development';
    const electronProfile=process.env.AGLIT_SUPERVISED_GENERATION==='1'?process.env.AGLIT_ELECTRON_USER_DATA_PATH:profile;
    if(!electronProfile||process.env.AGLIT_SUPERVISED_GENERATION==='1'&&(path.dirname(electronProfile).toLowerCase()!==path.join(profile,'deploy','electron-profiles').toLowerCase()||!/^[A-Za-z0-9_-][A-Za-z0-9._-]{0,127}$/.test(path.basename(electronProfile))||path.basename(electronProfile).includes('..')))throw Error('The original supervised Windows Electron profile is required');
    process.env.AGLIT_USER_DATA_PATH=profile;process.env.AGLIT_ELECTRON_USER_DATA_PATH=electronProfile;
    process.env.AGLIT_DEV_USER_DATA_PATH=profile;process.env.AGLIT_DEV_ELECTRON_USER_DATA_PATH=electronProfile;
    process.env.AGLIT_REMOTE_ACCESS_ENABLED='0';process.env.AGLIT_REMOTE_TUNNELS_ENABLED='0';process.env.AGLIT_TUNNEL_PROVIDER='disabled';
    const registry=createWindowsDevelopmentGenerationRegistry();
    const admission:WindowsDevelopmentSource=Object.freeze({kind:'aglit-native-windows-customer-development-v1',sourceSessionId:sessionId,owner,profile,sessionDirectory:directory,shell,shellSha256:sha(shellBytes),generationSha256:generation,...registry.methods,
      entryPath:path.join(directory,'generations',generation,'desktop-app','electron','main.js'),
      assertCurrent(){nativeHeld.assertCurrent();sessionHeld.assertCurrent();originalHeld.assertCurrent();const current=readCustomerWindowsGuestLocalOwner(profile);if(!current||!equal(current,owner))throw Error('The original Windows development owner changed');}});
    Object.defineProperty(process,Symbol.for('aglit.native-windows-customer-development-v1'),{value:admission,writable:false,configurable:false});
    startupPhase='source-generation';
    source=await admission.prepareGeneration(generation);registry.setInitialGeneration(source);
    // Source origin settings are installed only after the original guest can
    // actually reach both physical-host development services through its relay.
    startupPhase='source-services';
    for(const port of [8787,5174]){
      const response=await fetch('http://127.0.0.1:'+port+(port===8787?'/health':'/@vite/client'),{redirect:'error',signal:AbortSignal.timeout(20000)});
      if(!response.ok)throw Error('The original development source forward is unavailable');
      const reader=response.body?.getReader();if(!reader)throw Error('The development service returned no body');
      const chunks:Buffer[]=[];let total=0;
      try{while(true){const result=await reader.read();if(result.done)break;if((total+=result.value.length)>2*1024**2)throw Error('The development service response exceeds its bound');chunks.push(Buffer.from(result.value));}}
      finally{await reader.cancel();}
      const text=Buffer.concat(chunks).toString('utf8');
      if(port===8787?JSON.parse(text).status!=='healthy':!text.includes('createHotContext'))throw Error('The original source development service was not verified');
    }
    process.env.AGLIT_PUBLIC_API_URL='http://127.0.0.1:8787';process.env.AGLIT_PUBLIC_API_BASE_URL='http://127.0.0.1:8787';
    process.env.VITE_DEV_SERVER_URL='http://127.0.0.1:5174';
    if(process.env.AGLIT_SUPERVISED_GENERATION!=='1')Object.assign(process.env,{SERVER_HOST:'127.0.0.1',SERVER_PORT:'49117',REMOTE_ACCESS_SERVER_PORT:'49118',REMOTE_CHAT_PORT:'49119',REMOTE_WEBHOOK_PORT:'49120'});
    // Keep both original native resources and source handles for the process's
    // lifetime. The controller owns later generation handles through drain.
    if(originalFs.realpathSync(originalResources).toLowerCase()!==originalResources.toLowerCase())throw Error('The original installed Windows resources are required');
    process.env.AGLIT_BUNDLED_PACKAGE_RESOURCES_ROOT=path.dirname(originalResources);
    process.env.AGLIT_RUNTIME_ROOT=originalResources;
    process.env.AGLIT_AI_PATH=path.dirname(originalResources);
    process.env.AGLIT_API_SDK_USE_XPC='0';process.env.AGLIT_DISABLE_AUTO_UPDATER='1';process.env.AGLIT_AUTO_INSTALL_UPDATES='0';
    process.env.AGLIT_ELECTRON_DIST_DIR=path.join(source.root,'desktop-app','..');
    const Module=require('node:module'),originalPaths=Module._nodeModulePaths;
    Module._nodeModulePaths=function(from:string){return [...new Set([...originalPaths.call(this,from),path.join(originalResources,'node_modules'),path.join(originalResources,'dist-electron','runtime','node_modules'),path.join(originalArchive,'node_modules')])];};
    process.env.NODE_PATH=[path.join(originalResources,'node_modules'),path.join(originalResources,'dist-electron','runtime','node_modules'),path.join(originalArchive,'node_modules')].join(path.delimiter);
    Module._initPaths();
    source.assertCurrent();
    startupPhase='runtime-start';
    require(path.join(source.root,'desktop-app','electron',process.env.AGLIT_SUPERVISED_GENERATION==='1'?'main.js':'runtime-supervisor.js'));
  }catch(error){
    let admittedReportDirectory:string|undefined;
    if(reportDirectory)try{nativeHeld.assertCurrent();sessionHeld?.assertCurrent();admittedReportDirectory=reportDirectory;}catch{}
    reportStartupFailure(error,admittedReportDirectory);
    // Join each acquired custody child even if another close reports failure.
    try{await source?.close();}finally{
      try{await originalHeld?.close();}finally{
        try{await sessionHeld?.close();}finally{await nativeHeld.close();}
      }
    }
    throw error;
  }
}

if(require.main===module)void startWindowsCustomerDevelopmentEntry().catch(error=>{reportStartupFailure(error);process.exitCode=1;});
