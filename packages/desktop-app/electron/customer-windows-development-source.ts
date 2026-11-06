import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {readCustomerWindowsGuestLocalOwner,type CustomerWindowsGuestLocalOwner} from '../api/src/services/user/customer-windows-guest-local-owner';
const {holdPrivateFiles}=require('../api/src/services/deploy/runtime-release-windows-custody.cjs');

const capabilityKey=Symbol.for('aglit.native-windows-customer-development-v1');
const hash=/^[a-f0-9]{64}$/;
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const digest=(bytes:Buffer)=>createHash('sha256').update(bytes).digest('hex');
const closed=(v:any,keys:string[])=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).sort().join(',')===[...keys].sort().join(',');
const same=(a:any,b:any)=>JSON.stringify(a,Object.keys(a).sort())===JSON.stringify(b,Object.keys(b).sort());
export type WindowsDevelopmentShell=Readonly<{baselineFingerprint:string;electronVersion:string;nodeModuleVersion:string;arch:'x64';executableSha256:string}>;
export type WindowsDevelopmentWorker=Readonly<{root:string;source:string;sourceSha256:string;files:readonly Readonly<Row>[];assertCurrent():void;close():void}>;
export type RetainedWindowsDevelopmentGeneration=Readonly<{root:string;entryPath:string;sourceCommit:string;sourceSha256:string;assertCurrent():void;close():Promise<void>}>;
export type WindowsDevelopmentSource=Readonly<{
  kind:'aglit-native-windows-customer-development-v1';sourceSessionId:string;owner:Readonly<CustomerWindowsGuestLocalOwner>;
  profile:string;sessionDirectory:string;shell:WindowsDevelopmentShell;shellSha256:string;generationSha256:string;entryPath:string;assertCurrent():void;
  prepareGeneration(hash:string):Promise<RetainedWindowsDevelopmentGeneration>;
  takeInitialGeneration():RetainedWindowsDevelopmentGeneration;
  holdWorker(entryPath:string):WindowsDevelopmentWorker;
}>;

/** The admitted native Dev shell installs this immutable capability. An argv or
 * environment selector alone cannot authorize a packaged production process. */
export function admittedWindowsDevelopmentSource():WindowsDevelopmentSource|undefined{
  const descriptor=Object.getOwnPropertyDescriptor(process,capabilityKey);
  if(!descriptor)return;
  const a=descriptor.value as WindowsDevelopmentSource;
  if(process.platform!=='win32'||process.arch!=='x64'||process.env.AGLIT_LOCAL_GUEST!=='1'||process.env.NODE_ENV!=='development'||
    descriptor.writable||descriptor.configurable||!Object.isFrozen(a)||a.kind!=='aglit-native-windows-customer-development-v1'||
    !uuid.test(a.sourceSessionId)||!hash.test(a.generationSha256)||!hash.test(a.shellSha256)||!Object.isFrozen(a.owner)||!Object.isFrozen(a.shell)||
    !['assertCurrent','prepareGeneration','takeInitialGeneration','holdWorker'].every(key=>typeof (a as any)[key]==='function'))
    throw Error('The original native Windows development entry is required');
  const owner=readCustomerWindowsGuestLocalOwner(a.profile);
  if(!owner||!same(owner,a.owner)||!closed(a.shell,['baselineFingerprint','electronVersion','nodeModuleVersion','arch','executableSha256'])||
    !hash.test(a.shell.baselineFingerprint)||!hash.test(a.shell.executableSha256)||a.shell.arch!==process.arch||
    a.shell.electronVersion!==process.versions.electron||a.shell.nodeModuleVersion!==process.versions.modules||
    a.sessionDirectory!==path.join(a.profile,'development',a.sourceSessionId))throw Error('The original Windows development owner and ABI are required');
  // The fixed native entry already hashed the full executable under held kernel
  // custody. Warm reads retain that custody and ABI instead of rehashing Electron.
  a.assertCurrent();return a;
}

type Row={path:string;bytes:number;sha256:string};
function read(file:string,maximum:number){
  const st=fs.lstatSync(file);
  if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1||st.size<1||st.size>maximum||fs.realpathSync(file).toLowerCase()!==file.toLowerCase())throw Error('A canonical Windows source record is required');
  return fs.readFileSync(file);
}
function manifestPath(relative:string){
  if(typeof relative!=='string'||relative.length>240||!(relative.startsWith('desktop-app/')||relative.startsWith('types/schema/'))||relative.split('/').some(part=>
    !part||part==='.'||part==='..'||part.startsWith('.env')||/[\\:\x00-\x1f<>"|?*]/.test(part)||/[. ]$/.test(part)||/^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(part))||
    !(relative.startsWith('types/schema/')?/\.(?:json|yaml|yml|md)$/.test(relative):
      /\.(?:js|cjs|mjs|json|map|html|css|svg|png|webp|jpe?g|gif|ico|woff2?|ttf|txt|wasm)$/i.test(relative)||
      /^desktop-app\/(?:scripts|electron)\/.+\.(?:py|sh|ps1|cs)$/.test(relative)||
      /^desktop-app\/electron\/skills\/.+\.md$/.test(relative)||
      relative==='desktop-app/scripts/history-import/import-provider-codex.d.cts'||
      relative==='desktop-app/scripts/history-import/upstream/LICENSE'))throw Error('A source-only Windows generation is required');
  return relative;
}

/** Holds the original native file objects before reading any executable source.
 * This is a private development protocol, never a public runtime release. */
export async function holdWindowsDevelopmentGeneration(generationSha256:string){
  const admission=admittedWindowsDevelopmentSource();
  if(!admission||!hash.test(generationSha256))throw Error('An admitted Windows development generation is required');
  const root=path.join(admission.sessionDirectory,'generations',generationSha256);
  const manifestFile=path.join(root,'generation.json'),receiptFile=path.join(root,'admission.json'),sessionFile=path.join(admission.sessionDirectory,'session.json');
  // Preliminary reads only select the bounded file set. Trust begins after the
  // native handles are held and the exact same manifest is read again.
  const selected=read(manifestFile,2*1024**2),manifest=JSON.parse(selected.toString('utf8'));
  if(digest(selected)!==generationSha256||!closed(manifest,['kind','sourceCommit','sourceSha256','files'])||
    manifest.kind!=='aglit-desktop-source-generation-manifest-v1'||!/^[a-f0-9]{40}$/.test(manifest.sourceCommit)||!hash.test(manifest.sourceSha256)||
    !Array.isArray(manifest.files)||manifest.files.length<1||manifest.files.length>4000)throw Error('The original Windows source manifest is required');
  const names=new Set<string>();let total=0;
  for(const row of manifest.files as Row[]){
    if(!closed(row,['path','bytes','sha256'])||!Number.isSafeInteger(row.bytes)||row.bytes<1||row.bytes>64*1024**2||!hash.test(row.sha256))throw Error('A bounded source-only file closure is required');
    manifestPath(row.path);const key=row.path.toLowerCase();if(names.has(key))throw Error('Duplicate Windows source paths are refused');names.add(key);total+=row.bytes;
  }
  if(total>512*1024**2||!names.has('desktop-app/electron/main.js'))throw Error('The Windows development entry is required');
  // The session record belongs to the enclosing session, so hold that exact
  // session root together with every candidate file and all ancestor handles.
  const files=[manifestFile,receiptFile,sessionFile,...manifest.files.map((row:Row)=>path.join(root,...row.path.split('/')))];
  const held=await holdPrivateFiles(admission.sessionDirectory,files,admission.profile);
  try{
    admission.assertCurrent();held.assertCurrent();
    if(!read(manifestFile,2*1024**2).equals(selected))throw Error('The Windows source selection changed');
    const session=JSON.parse(read(sessionFile,8192).toString('utf8')),receipt=JSON.parse(read(receiptFile,8192).toString('utf8'));
    if(!closed(session,['kind','sourceSessionId','owner','shell'])||session.kind!=='aglit-windows-desktop-source-session-v1'||session.sourceSessionId!==admission.sourceSessionId||!same(session.owner,admission.owner)||!same(session.shell,admission.shell)||
      !closed(receipt,['kind','sourceSessionId','owner','generationSha256','sourceCommit','sourceSha256','shellSha256'])||receipt.kind!=='aglit-windows-desktop-source-admission-v1'||receipt.sourceSessionId!==admission.sourceSessionId||
      !same(receipt.owner,admission.owner)||receipt.generationSha256!==generationSha256||receipt.sourceCommit!==manifest.sourceCommit||receipt.sourceSha256!==manifest.sourceSha256||
      receipt.shellSha256!==admission.shellSha256)throw Error('The original owner-bound Windows source receipt is required');
    for(const row of manifest.files as Row[]){const bytes=read(path.join(root,...row.path.split('/')),64*1024**2);if(bytes.length!==row.bytes||digest(bytes)!==row.sha256)throw Error('The admitted Windows source bytes changed');}
    const expected=new Set(['generation.json','admission.json',...manifest.files.map((row:Row)=>row.path.toLowerCase())]);
    const directories=[''];let entries=0;
    while(directories.length){const relative=directories.pop()!;for(const entry of fs.readdirSync(path.join(root,relative),{withFileTypes:true})){
      if(++entries>16000)throw Error('The Windows development tree exceeds its bound');
      const name=relative?relative+'/'+entry.name:entry.name;
      if(entry.isDirectory()){if(!manifest.files.some((row:Row)=>row.path.toLowerCase().startsWith(name.toLowerCase()+'/')))throw Error('Unexpected Windows source directory');directories.push(name);}
      else if(!entry.isFile()||!expected.delete(name.toLowerCase()))throw Error('Unexpected Windows source file');
    }}
    if(expected.size)throw Error('The admitted Windows source closure is incomplete');
    held.assertCurrent();admission.assertCurrent();
    const worker=manifest.files.find((row:Row)=>row.path==='desktop-app/electron/customer-windows-guest-worker.js') as Row|undefined;
    if(!worker)throw Error('The admitted Windows customer worker is required');
    return {root,entryPath:path.join(root,'desktop-app','electron','main.js'),sourceCommit:manifest.sourceCommit as string,sourceSha256:manifest.sourceSha256 as string,
      worker:Object.freeze({path:'electron/customer-windows-guest-worker.js',bytes:worker.bytes,sha256:worker.sha256}),
      assertCurrent(){held.assertCurrent();admission.assertCurrent();},close:()=>held.close()};
  }catch(error){await held.close();throw error;}
}

/** Created only by the fixed native entry. Its Map stays in that entry's closure;
 * separately bundled controllers reach it through immutable capability methods. */
export function createWindowsDevelopmentGenerationRegistry(){
  type Held=Awaited<ReturnType<typeof holdWindowsDevelopmentGeneration>>;
  type Record={held:Held;controllers:number;workers:number;closing:boolean;closure?:Promise<void>};
  const records=new Map<string,Record>();
  const preparing=new Map<string,Promise<RetainedWindowsDevelopmentGeneration>>();
  let initial:RetainedWindowsDevelopmentGeneration|undefined,initialTaken=false;
  const assert=(record:Record)=>{if(record.closing||records.get(record.held.entryPath.toLowerCase())!==record)throw Error('The original Windows source custody ended');record.held.assertCurrent();};
  const retire=async(record:Record)=>{
    if(record.controllers||record.workers)return;
    if(record.closure){await record.closure;return;}
    record.closing=true;
    record.closure=(async()=>{await record.held.close();if(records.get(record.held.entryPath.toLowerCase())!==record)throw Error('Windows source registry changed during closure');records.delete(record.held.entryPath.toLowerCase());})();
    await record.closure;
  };
  const lease=(record:Record):RetainedWindowsDevelopmentGeneration=>{
    assert(record);record.controllers++;let released=false;
    return Object.freeze({root:record.held.root,entryPath:record.held.entryPath,sourceCommit:record.held.sourceCommit,sourceSha256:record.held.sourceSha256,
      assertCurrent(){if(released)throw Error('The Windows source lease ended');assert(record);},
      async close(){if(released){await record.closure;return;}released=true;record.controllers--;await retire(record);}});
  };
  const methods=Object.freeze({
    async prepareGeneration(generation:string):Promise<RetainedWindowsDevelopmentGeneration>{
      if(!hash.test(generation))throw Error('A closed Windows source selection is required');
      const admission=admittedWindowsDevelopmentSource();if(!admission)throw Error('The native source owner is required');
      const entry=path.join(admission.sessionDirectory,'generations',generation,'desktop-app','electron','main.js').toLowerCase();
      const existing=records.get(entry);if(existing)return lease(existing);
      // Serial native staging is intentional: one active/draining/candidate set,
      // no eviction of a live controller or model worker to make room.
      if(preparing.size||records.size>=3)throw Error('The Windows source generations must finish draining');
      const operation=(async()=>{const held=await holdWindowsDevelopmentGeneration(generation);try{
        if(records.has(entry))throw Error('The Windows source selection changed');
        const record:Record={held,controllers:0,workers:0,closing:false};records.set(entry,record);return lease(record);
      }catch(error){await held.close();throw error;}})();
      preparing.set(entry,operation);try{return await operation;}finally{preparing.delete(entry);}
    },
    takeInitialGeneration(){if(initialTaken||!initial)throw Error('The initial Windows source lease was already adopted');initialTaken=true;return initial;},
    holdWorker(entryPath:string):WindowsDevelopmentWorker{
      const admission=admittedWindowsDevelopmentSource();if(!admission||typeof entryPath!=='string'||!path.isAbsolute(entryPath))throw Error('The original Windows source worker is required');
      const record=records.get(entryPath.toLowerCase());if(!record)throw Error('The Windows source generation has no native custody');assert(record);
      record.workers++;let released=false;
      return Object.freeze({root:path.join(record.held.root,'desktop-app'),source:record.held.sourceCommit,sourceSha256:record.held.sourceSha256,files:Object.freeze([record.held.worker]),
        assertCurrent(){if(released)throw Error('The Windows worker lease ended');assert(record);},
        close(){if(released)return;released=true;record.workers--;void retire(record).catch(()=>console.warn('[WindowsDevelopment] Native source custody closure was not confirmed.'));}});
    },
  });
  return Object.freeze({methods,setInitialGeneration(value:RetainedWindowsDevelopmentGeneration){if(initial||initialTaken)throw Error('The initial Windows source lease is already retained');initial=value;}});
}

export function holdWindowsDevelopmentCustomerWorker(entryPath:string):WindowsDevelopmentWorker{
  const admission=admittedWindowsDevelopmentSource();if(!admission)throw Error('The native Windows development entry is required');
  return admission.holdWorker(entryPath);
}

/** Fixed native selectors retain the lexical, original Windows generation. */
export function windowsDevelopmentGenerationForEntry(entryPath:string){
  const admission=admittedWindowsDevelopmentSource();
  if(!admission||typeof entryPath!=='string'||!path.isAbsolute(entryPath))throw Error('The admitted Windows source entry is required');
  const generation=path.basename(path.dirname(path.dirname(path.dirname(entryPath))));
  if(!hash.test(generation)||entryPath.toLowerCase()!==path.join(admission.sessionDirectory,'generations',generation,'desktop-app','electron','main.js').toLowerCase())throw Error('The original Windows source generation is required');
  return {admission,generation};
}
