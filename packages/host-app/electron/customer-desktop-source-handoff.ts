import { spawn } from 'node:child_process';
import { randomUUID, createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { inflateRawSync } from 'node:zlib';
import type { NativeCustomerGuestEnrollment } from '../../desktop-app/electron/customer-mac-guest-authority';
import { guestProgram } from './customer-guest-configuration';
const { parseDevelopmentGeneration } = require('../../host-setup-shared/src/contracts/customer-desktop-development.cjs');

type Connection = {
  enrollment: Readonly<NativeCustomerGuestEnrollment>; sourceSessionId: string;
  sshArgs: readonly string[]; destination: string; signal: AbortSignal;
  assertLive(): Promise<void>; assertDevelopment(): Promise<void>;
};
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
function binding(deps: Connection) {
  const e=deps.enrollment;
  if(!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}@(10\.|192\.168\.)[0-9.]+$/.test(deps.destination))throw Error('Original private guest transport required');
  if(!uuid.test(deps.sourceSessionId)||!uuid.test(e.owner.installationId)||!uuid.test(e.revision)||!/^customer-mac:[a-f0-9]{64}$/.test(e.owner.hostBinding)||!/^aglit-[a-f0-9-]{36}$/.test(e.options.vmId))throw Error('Original development enrollment required');
  return {sourceSessionId:deps.sourceSessionId,installationId:e.owner.installationId,hostBinding:e.owner.hostBinding,vmId:e.options.vmId,enrollmentRevision:e.revision};
}
// This program receives only an already verified native enrollment, never renderer paths.
const prelude = String.raw`const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),zlib=require('node:zlib');
const uid=process.getuid?.(),sha=b=>crypto.createHash('sha256').update(b).digest('hex'),home=process.env.HOME;
const stamp=s=>[s.dev,s.ino,s.uid,s.mode,s.nlink,s.size,s.mtimeMs,s.ctimeMs].join(':');
function directory(p,create=false){if(create&&!fs.existsSync(p))fs.mkdirSync(p,{mode:0o700});const s=fs.lstatSync(p);if(!s.isDirectory()||s.isSymbolicLink()||s.uid!==uid||(s.mode&0o077)||fs.realpathSync(p)!==p)throw Error('Private original development workspace required');}
function read(p,max=4096){const s=fs.lstatSync(p),fd=fs.openSync(p,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);try{if(!s.isFile()||s.isSymbolicLink()||s.uid!==uid||s.nlink!==1||(s.mode&0o077)||s.size>max||fs.realpathSync(p)!==p||stamp(s)!==stamp(fs.fstatSync(fd)))throw Error('Private original development receipt required');const b=fs.readFileSync(fd);if(b.length!==s.size||stamp(s)!==stamp(fs.fstatSync(fd))||stamp(s)!==stamp(fs.lstatSync(p)))throw Error('Development receipt changed');return b;}finally{fs.closeSync(fd)}}
function write(p,b){const fd=fs.openSync(p,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_NOFOLLOW,0o600);try{fs.writeFileSync(fd,b);fs.fsyncSync(fd)}finally{fs.closeSync(fd)}}
let handoffPhase='request',input=Buffer.alloc(0);process.stdin.on('data',b=>{if(input.length+b.length>72*1024**2)process.exit(1);input=Buffer.concat([input,b])});process.stdin.on('end',async()=>{try{const data=JSON.parse(input.toString('utf8')),b=data.binding;
handoffPhase='guest-owner';const profile=path.join(home,'Library/Application Support/Aglit Customer Guest/profile');directory(profile);
const owner=JSON.parse(read(path.join(profile,'native-local-owner.json'))),expected={kind:'customer-local-guest-owner-v1',installationId:b.installationId,hostBinding:b.hostBinding,vmId:b.vmId,enrollmentRevision:b.enrollmentRevision,guestUid:uid};
if(Object.keys(owner).sort().join(',')!==Object.keys(expected).sort().join(',')||Object.keys(expected).some(k=>owner[k]!==expected[k]))throw Error('Original guest owner changed');
const base=path.join(home,'Library/Application Support/Aglit Host Development'),runtime=path.join(base,'runtime',b.vmId,b.sourceSessionId),workspace=path.join(base,'sources',b.vmId,'workspace');`;
const end = String.raw`}catch{process.stderr.write(JSON.stringify({kind:'aglit-desktop-source-handoff-failure-v1',phase:handoffPhase})+'\n');process.exitCode=1}});`;
const handoffPhases:Readonly<Record<string,string>>=Object.freeze({
  request:'reading the source request',
  'guest-owner':'verifying the original guest owner',
  workspace:'preparing the private source workspace',
  'shared-mount':'verifying the original shared source mount',
  'shared-files':'verifying the shared source files',
  'generation-receipt':'verifying the guest generation receipt',
  'source-session':'verifying the original source session',
  'control-session':'verifying the runtime source session',
  'control-socket':'verifying the original runtime control socket',
  'control-reply':'waiting for the runtime control reply',
});
function handoffFailure(stderr:Buffer):Error {
  try {
    const value=JSON.parse(stderr.toString('utf8').trim());
    if(value&&Object.keys(value).sort().join(',')==='kind,phase'&&value.kind==='aglit-desktop-source-handoff-failure-v1'&&
       typeof value.phase==='string'&&Object.hasOwn(handoffPhases,value.phase)) {
      return Error('Desktop source handoff failed while '+handoffPhases[value.phase]);
    }
  }catch { /* Unstructured SSH diagnostics never enter product logs. */ }
  return Error('Original Desktop source handoff is unavailable');
}

async function rpc(deps:Connection,source:string,data:object,timeout=45000):Promise<any>{
  deps.signal.throwIfAborted();await deps.assertDevelopment();await deps.assertLive();
  const body=Buffer.from(JSON.stringify(data));if(body.length>72*1024**2)throw Error('Desktop generation transfer budget exceeded');
  return await new Promise((resolve,reject)=>{
    deps.signal.throwIfAborted();const child=spawn('ssh',[...deps.sshArgs,deps.destination,guestProgram(source)],{stdio:['pipe','pipe','pipe']});let out=Buffer.alloc(0),stderr=Buffer.alloc(0),stderrExceeded=false,failed=false,killTimer:ReturnType<typeof setTimeout>|undefined;
    const abort=()=>{failed=true;child.kill('SIGTERM');if(!killTimer)killTimer=setTimeout(()=>child.kill('SIGKILL'),2000)},timer=setTimeout(abort,timeout);deps.signal.addEventListener('abort',abort,{once:true});
    child.stdout.on('data',chunk=>{if(out.length+chunk.length>16384)abort();else out=Buffer.concat([out,chunk])});child.stderr.on('data',chunk=>{if(stderrExceeded)return;if(stderr.length+chunk.length>1024){stderrExceeded=true;stderr=Buffer.alloc(0)}else stderr=Buffer.concat([stderr,chunk])});
    child.once('error',()=>{failed=true});child.once('close',async(code)=>{clearTimeout(timer);if(killTimer)clearTimeout(killTimer);deps.signal.removeEventListener('abort',abort);try{if(failed||code!==0)throw handoffFailure(stderr);deps.signal.throwIfAborted();await deps.assertLive();resolve(JSON.parse(out.toString('utf8')))}catch(error){reject(error)}});
    child.stdin.on('error',()=>{});child.stdin.end(body);
  });
}

function publishSharedGeneration(deps:Connection,g:any){
  const nativeId=deps.enrollment.options.vmId.slice(6),identity=deps.enrollment.options.sshIdentityFile,vmDirectory=path.dirname(identity);
  if(!path.isAbsolute(identity)||path.basename(identity)!=='identity'||path.basename(vmDirectory)!==nativeId||path.basename(path.dirname(vmDirectory))!=='store-native-vms')throw Error('Original native VM storage required');
  const checkDir=(p:string,create=false)=>{if(create&&!fs.existsSync(p))fs.mkdirSync(p,{mode:0o700});const s=fs.lstatSync(p);if(!s.isDirectory()||s.isSymbolicLink()||s.uid!==process.getuid?.()||(s.mode&0o077)||fs.realpathSync(p)!==p)throw Error('Private original shared source required')};
  checkDir(vmDirectory);const bootstrap=path.join(vmDirectory,'bootstrap');checkDir(bootstrap);
  let base=bootstrap;for(const name of ['desktop-development',deps.sourceSessionId,'generations']){base=path.join(base,name);checkDir(base,true)}
  const target=path.join(base,g.generationSha256),manifest=Buffer.from(JSON.stringify(g.manifest)),expected=new Map<string,any>(g.files.map((row:any)=>[row.path,row]));
  const publication=Buffer.from(JSON.stringify({kind:'aglit-host-shared-source-publication-v1',sourceSessionId:deps.sourceSessionId,
    vmId:deps.enrollment.options.vmId,enrollmentRevision:deps.enrollment.revision,generationSha256:g.generationSha256}));
  const publicationName='host-publication.json';
  const writeOnce=(file:string,bytes:Buffer)=>{const fd=fs.openSync(file,'wx',0o600);try{fs.writeFileSync(fd,bytes);fs.fsyncSync(fd)}finally{fs.closeSync(fd)}};
  const verify=(mode:'partial'|'files'|'complete',legacy=false)=>{
    checkDir(target);const missing=new Set(['generation.json',...(legacy?[]:[publicationName]),...expected.keys()]);
    const walk=(dir:string)=>{checkDir(dir);for(const name of fs.readdirSync(dir)){
      const file=path.join(dir,name),relative=path.relative(target,file),st=fs.lstatSync(file);
      if(st.isDirectory()){
        if(![...expected.keys()].some(key=>key.startsWith(relative+path.sep)))throw Error('Unknown shared generation directory preserved');
        walk(file);continue;
      }
      if(!missing.delete(relative)||!st.isFile()||st.isSymbolicLink()||st.uid!==process.getuid?.()||st.nlink!==1||(st.mode&0o077)||fs.realpathSync(file)!==file)throw Error('Immutable shared generation changed');
      const bytes=fs.readFileSync(file),fixed=relative==='generation.json'?manifest:relative===publicationName?publication:undefined;
      if(fixed?!bytes.equals(fixed):bytes.length!==expected.get(relative).bytes||createHash('sha256').update(bytes).digest('hex')!==expected.get(relative).sha256)throw Error('Shared generation hash changed');
    }};
    walk(target);
    // Only this original session's exact intent can resume a partial publish.
    // Unknown partial trees are retained, never adopted or overwritten.
    if(!legacy&&missing.has(publicationName)||mode==='complete'&&missing.size||mode==='files'&&(missing.size!==1||!missing.has('generation.json')))throw Error('Incomplete shared generation');
  };
  if(fs.existsSync(target)){
    // Already-published legacy generations have no intent, and remain immutable.
    // They can be reused only after the same complete inventory/hash proof.
    if(!fs.existsSync(path.join(target,publicationName))){verify('complete',true);return;}
    const complete=fs.existsSync(path.join(target,'generation.json'));
    verify(complete?'complete':'partial');if(complete)return;
  }else{
    // VirtIOFS can retain incomplete directory metadata after a populated-tree
    // rename. Publish monotonically in the final immutable hash directory;
    // the complete manifest is the final visibility/admission marker.
    checkDir(target,true);writeOnce(path.join(target,publicationName),publication);
  }
  for(const row of g.files){
    let dir=target;for(const part of row.path.split('/').slice(0,-1)){dir=path.join(dir,part);checkDir(dir,true)}
    const file=path.join(target,row.path);if(fs.existsSync(file))continue;
    writeOnce(file,inflateRawSync(Buffer.from(row.base64,'base64'),{maxOutputLength:Math.max(1,row.bytes)}));
  }
  // Prove the entire existing partial closure again before its final marker.
  verify('files');writeOnce(path.join(target,'generation.json'),manifest);verify('complete');

}

export async function stageCustomerDesktopDevelopmentGeneration(deps:Connection & {generation:unknown;initial:boolean}):Promise<{generationSha256:string;guestUid:number;entryPath:string;initialGenerationSha256:string}>{
  const generation=parseDevelopmentGeneration(deps.generation),owner=binding(deps);deps.signal.throwIfAborted();await deps.assertDevelopment();await deps.assertLive();publishSharedGeneration(deps,generation);
  const result=await rpc(deps,prelude+String.raw`
const g=data.generation,hash=g.generationSha256;if(sha(JSON.stringify(g.manifest))!==hash)throw Error('Original shared source manifest changed');
handoffPhase='workspace';for(const p of [base,path.join(base,'sources'),path.join(base,'sources',b.vmId),workspace,path.join(workspace,'packages'),path.join(workspace,'packages/desktop-app'),path.join(workspace,'packages/desktop-app/dist-dev-electron'),path.join(workspace,'packages/desktop-app/dist-dev-electron/host-builds'),path.join(base,'runtime'),path.join(base,'runtime',b.vmId),runtime])directory(p,true);
const target=path.join(workspace,'packages/desktop-app/dist-dev-electron/host-builds',hash),admission={kind:'aglit-desktop-source-admission-v1',...b,guestUid:uid,generationSha256:hash,sourceCommit:g.manifest.sourceCommit,sourceSha256:g.manifest.sourceSha256};
const admissionBytes=Buffer.from(JSON.stringify(admission)),manifestBytes=Buffer.from(JSON.stringify(g.manifest));
handoffPhase='shared-mount';const mount=require('node:child_process').execFileSync('/sbin/mount',[],{encoding:'utf8',timeout:5000,maxBuffer:65536});
if(!mount.split('\n').some(line=>/^\/dev\/disk[0-9]+ on \/Volumes\/My Shared Files \(AppleVirtIOFS,/.test(line)))throw Error('Original readonly VM share is unavailable');
const sharedBase=path.join('/Volumes/My Shared Files/aglit-bootstrap/desktop-development',b.sourceSessionId,'generations',hash);
if(fs.realpathSync(sharedBase)!==sharedBase)throw Error('Original shared source alias changed');
const sharedRead=(relative,max)=>{const p=path.join(sharedBase,relative),st=fs.lstatSync(p),fd=fs.openSync(p,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);try{if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1||(st.mode&0o022)||st.size>max||fs.realpathSync(p)!==p||stamp(st)!==stamp(fs.fstatSync(fd)))throw Error('Original shared source changed');const bytes=fs.readFileSync(fd);if(bytes.length!==st.size||stamp(st)!==stamp(fs.fstatSync(fd))||stamp(st)!==stamp(fs.lstatSync(p)))throw Error('Shared source changed during admission');return bytes}finally{fs.closeSync(fd)}};
handoffPhase='shared-files';if(!sharedRead('generation.json',1024*1024).equals(manifestBytes))throw Error('Shared generation manifest changed');for(const row of g.files){const bytes=sharedRead(row.path,64*1024**2);if(bytes.length!==row.bytes||sha(bytes)!==row.sha256)throw Error('Shared generation bytes changed')}
const linkNames=['desktop-app',...(g.files.some(row=>row.path.startsWith('types/schema/'))?['types']:[])];
function verify(){directory(target);const expected=['admission.json','generation.json',...linkNames].sort();if(fs.readdirSync(target).sort().join('\0')!==expected.join('\0')||!read(path.join(target,'admission.json')).equals(admissionBytes)||!read(path.join(target,'generation.json'),1024*1024).equals(manifestBytes))throw Error('Original linked generation changed');for(const name of linkNames){const p=path.join(target,name),st=fs.lstatSync(p);if(!st.isSymbolicLink()||st.uid!==uid||fs.readlinkSync(p)!==path.join(sharedBase,name)||fs.realpathSync(p)!==path.join(sharedBase,name))throw Error('Original mounted source link changed')}}
handoffPhase='generation-receipt';if(fs.existsSync(target))verify();else{const incoming=target+'.incoming-'+crypto.randomUUID();directory(incoming,true);try{for(const name of linkNames)fs.symlinkSync(path.join(sharedBase,name),path.join(incoming,name));write(path.join(incoming,'generation.json'),manifestBytes);write(path.join(incoming,'admission.json'),admissionBytes);fs.renameSync(incoming,target);verify()}catch(error){fs.rmSync(incoming,{recursive:true,force:true});throw error}}
handoffPhase='source-session';const sessionFile=path.join(runtime,'session.json'),session={kind:'aglit-desktop-development-session-v1',...b,guestUid:uid,initialGenerationSha256:hash};
if(fs.existsSync(sessionFile)){const saved=JSON.parse(read(sessionFile));if(Object.keys(saved).sort().join(',')!==Object.keys(session).sort().join(',')||Object.keys(session).some(k=>k!=='initialGenerationSha256'&&saved[k]!==session[k])||!/^[a-f0-9]{64}$/.test(saved.initialGenerationSha256))throw Error('Original development session changed')}else{if(!data.initial)throw Error('Initial development session required');write(sessionFile,Buffer.from(JSON.stringify(session)))}
process.stdout.write(JSON.stringify({generationSha256:hash,guestUid:uid,entryPath:path.join(target,'desktop-app/electron/main.js'),initialGenerationSha256:JSON.parse(read(sessionFile)).initialGenerationSha256}));`+end,{binding:owner,generation:{generationSha256:generation.generationSha256,manifest:generation.manifest,files:generation.manifest.files},initial:deps.initial});
  if(result?.generationSha256!==generation.generationSha256||!Number.isSafeInteger(result.guestUid)||result.guestUid<1||typeof result.entryPath!=='string'||!/^[a-f0-9]{64}$/.test(result.initialGenerationSha256))throw Error('Original Desktop staging receipt is unavailable');return result;
}

export async function requestCustomerDesktopDevelopmentGeneration(deps:Connection & {action:'status'|'replace';generationSha256?:string}):Promise<{generationSha256:string}>{
  if(!['status','replace'].includes(deps.action)||(deps.action==='replace'?!/^[a-f0-9]{64}$/.test(deps.generationSha256||''):deps.generationSha256!==undefined))throw Error('A bounded Desktop generation request is required');
  const request={kind:'aglit-development-generation-control-v1',id:randomUUID(),action:deps.action,...(deps.generationSha256?{generationSha256:deps.generationSha256}:{})};
  const result=await rpc(deps,prelude+String.raw`
handoffPhase='control-session';const session=JSON.parse(read(path.join(runtime,'session.json')));if(Object.keys(b).some(k=>session[k]!==b[k])||session.guestUid!==uid)throw Error('Original development session changed');
handoffPhase='control-socket';const dir='/private/tmp/aglit-desktop-'+uid+'-'+sha(b.vmId+'\0'+b.sourceSessionId).slice(0,24);directory(dir);const socket=path.join(dir,'control.sock'),s=fs.lstatSync(socket);if(!s.isSocket()||s.uid!==uid||(s.mode&0o077)||fs.realpathSync(socket)!==socket)throw Error('Original Desktop runtime unavailable');
handoffPhase='control-reply';const reply=await new Promise((resolve,reject)=>{const c=require('node:net').createConnection(socket);let text='';c.setTimeout(data.request.action==='replace'?150000:30000,()=>c.destroy(Error()));c.on('connect',()=>c.write(JSON.stringify(data.request)+'\n'));c.on('data',chunk=>{text+=chunk;if(text.length>4096)c.destroy(Error());else if(text.includes('\n')){c.end();try{resolve(JSON.parse(text.trim()))}catch(error){reject(error)}}});c.on('error',reject);c.on('end',()=>{if(!text.includes('\n'))reject(Error())})});process.stdout.write(JSON.stringify(reply));`+end,{binding:binding(deps),request},deps.action==='replace'?180000:45000);
  if(!result||result.kind!=='aglit-development-generation-result-v1'||result.id!==request.id||!['ready','failed'].includes(result.state)||!/^[a-f0-9]{64}$/.test(result.generationSha256)||Object.keys(result).some(k=>!['kind','id','state','generationSha256','error'].includes(k)))throw Error('Desktop runtime acknowledgement is unavailable');
  if(result.state!=='ready')throw Error([
    'Two runtime generations remain live; wait for draining work',
    'Free at least 512 MiB in your mini computer before reloading Desktop. The current runtime was preserved.',
    'Mini computer disk space could not be checked. The current runtime was preserved.',
  ].includes(result.error)?result.error:'Desktop development generation could not become ready');
  if(deps.generationSha256&&result.generationSha256!==deps.generationSha256)throw Error('Desktop selected a different source generation');return{generationSha256:result.generationSha256};
}
