import { createHash, randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import type { FileStorageManager } from '../core/file-storage-manager';
import { currentModelOwner } from './user-model-connections';
import { codexMemoryAccountOrigin } from './codex-global-memory-sharing';
import { isNativeMemoryPublisherCurrent,
  type NativeMemoryPublisherEvidence, type NativeMemoryPublisherPrincipal } from '../remote/native-memory-publisher-principal';

type Document={path:string;content:string};
type Head={generation:string|null;source_version:number;digest:string|null};
type Manifest={version:1;generation:string;source_version:number;digest:string;publishedAt:number;
  evidence:NativeMemoryPublisherEvidence;documents:{path:string;physical:string;contentDigest:string;bytes:number}[];tombstones:string[]};
export type CodexMemorySnapshotRoot={prefix:string;path:string;projectPath:(relative:string)=>string|null;
  restorePath:(relative:string)=>string|null;assertCurrent:()=>Promise<void>};
const hash=(value:string)=>createHash('sha256').update(value).digest('hex');
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const hex=/^[a-f0-9]{64}$/;
const fail=()=>Error('Private memory snapshot unavailable');
const conflict=()=>Object.assign(Error('Snapshot head changed'),{status:409,code:'snapshot_conflict'});
const empty:Head={generation:null,source_version:0,digest:null};
const locks=new Map<string,Promise<unknown>>();
const normalized=(value:string)=>process.platform==='win32'?value.toLowerCase():value;
const within=(base:string,target:string)=>{const rel=path.relative(base,target);
  if(!rel||rel==='..'||rel.startsWith('..'+path.sep)||path.isAbsolute(rel))throw fail();};
async function directory(target:string) {
  await fs.mkdir(target,{recursive:true,mode:0o700});
  const stat=await fs.lstat(target);
  if(!stat.isDirectory()||stat.isSymbolicLink()||normalized(await fs.realpath(target))!==normalized(path.resolve(target)))throw fail();
}
async function root(storage:FileStorageManager,owner:string,issuer:string) {
  const base=path.resolve(storage.userDataPath,'native-memory-replicas');
  await directory(base);
  const result=path.join(base,hash(JSON.stringify([owner,issuer])));
  await directory(result);return result;
}
async function children(target:string) {
  try{return await fs.readdir(target,{withFileTypes:true});}
  catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return [];throw error;}
}
async function readManifest(file:string):Promise<Manifest> {
  const stat=await fs.lstat(file);
  if(!stat.isFile()||stat.isSymbolicLink()||stat.size>256*1024)throw fail();
  const value=JSON.parse(await fs.readFile(file,'utf8')) as Manifest;
  if(value.version!==1||!uuid.test(value.generation)||!Number.isSafeInteger(value.source_version)||
    value.source_version<1||!hex.test(value.digest)||!Number.isSafeInteger(value.publishedAt)||
    !Array.isArray(value.documents)||value.documents.length>256||!value.evidence)throw fail();
  for(const doc of value.documents) {
    if(!doc||typeof doc.path!=='string'||typeof doc.physical!=='string'||
      !/^(memories|memories_v2)\/.+\.md$/.test(doc.path)||
      doc.path.split('/').some(part=>!part||part==='.'||part==='..'||/[\\\x00-\x1f\x7f]/.test(part))||
      physical(doc.path)!==doc.physical||!hex.test(doc.contentDigest)||!Number.isSafeInteger(doc.bytes)||doc.bytes<0||doc.bytes>128*1024)throw fail();
  }
  return value;
}
const recordName=(version:number)=>String(version).padStart(16,'0')+'.json';
async function latest(source:string):Promise<Manifest|null> {
  const records=(await children(path.join(source,'versions'))).filter(entry=>entry.isFile()&&/^\d{16}\.json$/.test(entry.name))
    .map(entry=>entry.name).sort();
  return records.length?readManifest(path.join(source,'versions',records[records.length-1])):null;
}
const authorizationIdentity=(evidence:NativeMemoryPublisherEvidence)=>JSON.stringify([
  evidence.version,evidence.ownerId,evidence.issuer,evidence.clientKeyFingerprint,evidence.sessionId,
  evidence.signingPublicKey,evidence.encryptionPublicKey,evidence.nativeDeviceId??null,evidence.enrollment??null,
]);
const head=(value:Manifest|null):Head=>value?{
  generation:value.generation,source_version:value.source_version,digest:value.digest}:{...empty};
function documents(value:unknown):Document[] {
  if(!Array.isArray(value)||value.length>256)throw fail();
  const seen=new Set<string>();let bytes=0;
  const docs=value.map(item=>{
    if(!item||typeof item!=='object'||Array.isArray(item)||Object.keys(item).sort().join(',')!=='content,path'||
      typeof item.path!=='string'||typeof item.content!=='string'||item.path.length>1024||
      !/^(memories|memories_v2)\/.+\.md$/.test(item.path)||item.path.includes('\\')||
      item.path.split('/').some((part:string)=>!part||part==='.'||part==='..'||/[\x00-\x1f\x7f]/.test(part))||
      seen.has(item.path))throw fail();
    const size=Buffer.byteLength(item.content,'utf8');bytes+=size;
    if(size>128*1024||bytes>2*1024*1024)throw fail();
    seen.add(item.path);return {path:item.path,content:item.content};
  });
  return docs.sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0);
}
const physical=(logical:string)=>logical.split('/').map((part,index,parts)=>
  hash(part)+(index===parts.length-1?'.md':'')).join('/');
async function verifyGeneration(source:string,manifest:Manifest) {
  const generation=path.join(source,'generations',manifest.generation);
  const stat=await fs.lstat(generation);
  if(!stat.isDirectory()||stat.isSymbolicLink()||
    normalized(await fs.realpath(generation))!==normalized(path.resolve(generation)))throw fail();
  for(const doc of manifest.documents) {
    const file=path.join(generation,doc.physical);within(generation,file);
    const stat=await fs.lstat(file);
    if(!stat.isFile()||stat.isSymbolicLink()||stat.size!==doc.bytes||
      normalized(await fs.realpath(file))!==normalized(path.resolve(file))||
      hash(await fs.readFile(file,'utf8'))!==doc.contentDigest)throw fail();
  }
}
async function durableWrite(file:string,text:string) {
  const handle=await fs.open(file,'wx',0o600);
  try{await handle.writeFile(text);await handle.sync();}finally{await handle.close();}
}
async function removeOwned(base:string,target:string) {
  within(base,target);
  const stat=await fs.lstat(target).catch(()=>null);
  if(!stat)return;
  if(stat.isSymbolicLink()||normalized(await fs.realpath(target))!==normalized(path.resolve(target)))throw fail();
  await fs.rm(target,{recursive:true});
}
async function prune(source:string,current:Manifest) {
  const records=(await children(path.join(source,'versions'))).filter(entry=>entry.isFile()&&/^\d{16}\.json$/.test(entry.name))
    .map(entry=>entry.name).sort().reverse();
  for(const name of records.slice(2)) {
    const file=path.join(source,'versions',name),manifest=await readManifest(file);
    if(Date.now()-manifest.publishedAt<60_000||manifest.generation===current.generation)continue;
    const leases=path.join(source,'leases',manifest.generation);let busy=false;
    for(const entry of await children(leases)) {
      if(!/^[a-f0-9-]+\.json$/.test(entry.name)||!entry.isFile()){busy=true;continue;}
      const lease=path.join(leases,entry.name),stat=await fs.lstat(lease);
      if(Date.now()-stat.mtimeMs<30_000)busy=true;
      else await fs.unlink(lease);
    }
    if(busy)continue;
    await removeOwned(source,path.join(source,'generations',manifest.generation));
    await fs.unlink(file);
  }
}

/** A complete immutable generation commits through an exclusive version record.
 * The body never chooses an owner, issuer, client key or filesystem root. */
export async function dispatchCodexMemorySnapshot(storage:FileStorageManager,body:unknown,
  principal:NativeMemoryPublisherPrincipal,signal?:AbortSignal):Promise<Head> {
  signal?.throwIfAborted();await principal.assertCurrent();
  if(!body||typeof body!=='object'||Array.isArray(body))throw fail();
  const input=body as Record<string,unknown>;
  if(input.version!==1||!['head','publish'].includes(String(input.operation))||
    typeof input.mini_source!=='string'||!hex.test(input.mini_source))throw fail();
  const base=await root(storage,principal.ownerId,principal.issuer);
  const client=path.join(base,principal.clientKeyFingerprint);
  if(!hex.test(principal.clientKeyFingerprint))throw fail();
  await directory(client);
  const source=path.join(client,input.mini_source);
  if(!(await children(client)).some(entry=>entry.name===input.mini_source)&&
    (await children(client)).length>=16)throw fail();
  await directory(source);await directory(path.join(source,'versions'));
  await directory(path.join(source,'generations'));
  const previous=locks.get(source)??Promise.resolve();
  const work=previous.catch(()=>{}).then(async()=>{
    signal?.throwIfAborted();await principal.assertCurrent();
    const before=await latest(source);
    if(input.operation==='head') {
      if(Object.keys(input).sort().join(',')!=='mini_source,operation,version')throw fail();
      await principal.assertCurrent();
      // A restored client can keep its key/session while receiving a renewed
      // issuer certificate. Force one complete generation with the current
      // authenticated evidence, even when the native Markdown is unchanged.
      if(before&&authorizationIdentity(before.evidence)!==authorizationIdentity(principal))
        return {...head(before),digest:null};
      if(before)try{await verifyGeneration(source,before);}catch{return {...head(before),digest:null};}
      return head(before);
    }
    if(Object.keys(input).sort().join(',')!==
      'base_generation,complete,digest,documents,generation,mini_source,operation,source_version,version'||
      typeof input.generation!=='string'||!uuid.test(input.generation)||input.complete!==true||
      !Number.isSafeInteger(input.source_version)||typeof input.digest!=='string'||!hex.test(input.digest))throw fail();
    const docs=documents(input.documents);
    const digest=hash(JSON.stringify(docs.map(doc=>[doc.path,doc.content])));
    if(digest!==input.digest)throw fail();
    if(before?.generation===input.generation&&before.digest===digest&&before.source_version===input.source_version)
      {await verifyGeneration(source,before);return head(before);}
    if(input.base_generation!==(before?.generation??null)||input.source_version!==(before?.source_version??0)+1)throw conflict();
    // Bounds remain strict even if a publisher races many generations in one minute.
    if((await children(path.join(source,'generations'))).length>=8) {
      if(before)await prune(source,before);
      if((await children(path.join(source,'generations'))).length>=8)throw fail();
    }
    const generation=path.join(source,'generations',input.generation);
    try {await fs.mkdir(generation,{mode:0o700});}
    catch(error){if((error as NodeJS.ErrnoException).code==='EEXIST')throw conflict();throw error;}
    let committed=false;
    try {
      for(const doc of docs) {
        signal?.throwIfAborted();
        const destination=path.join(generation,physical(doc.path));within(generation,destination);
        await directory(path.dirname(destination));
        await durableWrite(destination,doc.content);
      }
      const {assertCurrent:_,...evidence}=principal;
      const manifest:Manifest={version:1,generation:input.generation,source_version:input.source_version as number,
        digest,publishedAt:Date.now(),evidence,documents:docs.map(doc=>({path:doc.path,physical:physical(doc.path),contentDigest:hash(doc.content),bytes:Buffer.byteLength(doc.content,'utf8')})),
        tombstones:(before?.documents??[]).map(doc=>doc.path).filter(old=>!docs.some(doc=>doc.path===old))};
      await principal.assertCurrent();signal?.throwIfAborted();
      const temporary=path.join(source,'versions',randomUUID()+'.pending');
      try {
        await durableWrite(temporary,JSON.stringify(manifest));
        try {await fs.link(temporary,path.join(source,'versions',recordName(manifest.source_version)));}
        catch(error){if((error as NodeJS.ErrnoException).code==='EEXIST')throw conflict();throw error;}
        committed=true;
      } finally {await fs.unlink(temporary).catch(()=>{});}
      await principal.assertCurrent();
      await prune(source,manifest);
      return head(manifest);
    } finally {if(!committed)await removeOwned(source,generation);}
  });
  locks.set(source,work);
  try{return await work;}finally{if(locks.get(source)===work)locks.delete(source);}
}

/** Only native helpers see these hidden derived roots. Physical filenames are
 * hashes so case-sensitive phone paths and Windows reserved names remain exact. */
export async function acquireCodexMemorySnapshotRoots(storage:FileStorageManager,signal?:AbortSignal):
  Promise<{roots:CodexMemorySnapshotRoot[];truncated:boolean;release:()=>Promise<void>}> {
  const owner=await currentModelOwner(storage),issuer=codexMemoryAccountOrigin();
  const base=await root(storage,owner.ownerId,issuer),roots:CodexMemorySnapshotRoot[]=[],leases:string[]=[];
  let truncated=false;
  const release=async()=>{await Promise.all(leases.map(file=>fs.unlink(file).catch(()=>{})));};
  try {
    for(const client of await children(base)) {
      if(!client.isDirectory()||!hex.test(client.name))continue;
      for(const mini of await children(path.join(base,client.name))) {
        signal?.throwIfAborted();
        if(!mini.isDirectory()||!hex.test(mini.name))continue;
        if(roots.length>=32){truncated=true;break;}
        const source=path.join(base,client.name,mini.name),manifest=await latest(source);
        if(!manifest||manifest.evidence.clientKeyFingerprint!==client.name||
          !await isNativeMemoryPublisherCurrent(storage,manifest.evidence,signal))continue;
        try{await verifyGeneration(source,manifest);}catch{truncated=true;continue;}
        const leaseDir=path.join(source,'leases',manifest.generation);await directory(leaseDir);
        const lease=path.join(leaseDir,randomUUID()+'.json');
        await fs.writeFile(lease,'{}',{flag:'wx',mode:0o600});leases.push(lease);
        const assertCurrent=async()=>{
          signal?.throwIfAborted();
          const current=await currentModelOwner(storage);
          if(current.ownerId!==owner.ownerId||current.sessionId!==owner.sessionId||
            codexMemoryAccountOrigin()!==issuer||!await isNativeMemoryPublisherCurrent(storage,manifest.evidence,signal))throw fail();
          await verifyGeneration(source,manifest);
          // Renew a bounded reader lease only while the original owner remains admitted.
          await fs.utimes(lease,new Date(),new Date());
        };
        for(const version of ['memories','memories_v2']) {
          const selected=manifest.documents.filter(doc=>doc.path.startsWith(version+'/'));
          if(!selected.length)continue;
          const nativeRoot=path.join(source,'generations',manifest.generation,hash(version));
          const stat=await fs.lstat(nativeRoot);
          if(!stat.isDirectory()||stat.isSymbolicLink()||normalized(await fs.realpath(nativeRoot))!==normalized(path.resolve(nativeRoot)))throw fail();
          const forward=new Map(selected.map(doc=>[doc.path.slice(version.length+1),doc.physical.slice(65)]));
          const reverse=new Map([...forward].map(([logical,encoded])=>[encoded,logical]));
          roots.push({prefix:'replicas/'+client.name+'/'+mini.name+'/'+version,path:nativeRoot,
            projectPath:relative=>{
              if(!relative)return '';
              if(forward.has(relative))return forward.get(relative)!;
              if([...forward.keys()].some(logical=>logical.startsWith(relative.replace(/\/$/,'')+'/')))
                return relative.replace(/\/$/,'').split('/').map(part=>hash(part)).join('/');
              return null;
            },restorePath:relative=>reverse.get(relative)??null,assertCurrent});
        }
      }
    }
    return {roots,truncated,release};
  } catch(error){await release();throw error;}
}
