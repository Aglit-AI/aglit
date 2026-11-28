import {spawn} from 'node:child_process';
import {guestProgram,guestPrelude,guestEnd} from './customer-guest-configuration';
import type {NativeCustomerGuestEnrollment} from '../../desktop-app/electron/customer-mac-guest-authority';
import {canonicalDesktopJson,desktopPublicDigest} from './customer-mac-desktop-credential-store';
import {shellQuote} from './customer-mac-guest-provisioning';

export interface FactoryHostGuestState {bootSessionUuid:string;guestStateSha256:string;employeeId:string;generation:{id:string;pid:number;sourceCommit:string;fingerprint:string}}
/** Fixed read-only observation. The existing private guest SDK token stays in
 * its original guest; no command/profile/route/authority is caller-selectable. */
export const factoryHostGuestStateProgram=String.raw`
const crypto=require('crypto'),cp=require('child_process');const need=x=>{if(!x)throw Error('Original current guest unavailable')};
const canonical=x=>JSON.stringify(x,(_k,v)=>v&&typeof v==='object'&&!Array.isArray(v)?Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v);
const hash=x=>crypto.createHash('sha256').update(canonical(x)).digest('hex');
const stamp=s=>[s.dev,s.ino,s.nlink,s.uid,s.mode,s.size,s.mtimeMs,s.ctimeMs].join(':');
need(Object.keys(data).sort().join(',')==='employeeId,owner,provider'&&['legacy','codex'].includes(data.provider)&&(/^[a-f0-9-]{36}$/.test(data.employeeId)||data.provider==='codex'&&data.employeeId===null));
need(process.platform==='darwin'&&process.getuid()>0&&/^VirtualMac[0-9,]+$/.test(cp.execFileSync('/usr/sbin/sysctl',['-n','hw.model'],{encoding:'utf8',timeout:5000,maxBuffer:256}).trim()));
for(const p of [path.dirname(root),root,path.join(root,'ipc')]){const s=fs.lstatSync(p);need(s.isDirectory()&&!s.isSymbolicLink()&&s.uid===process.getuid()&&!(s.mode&63)&&fs.realpathSync(p)===p)}
const read=(relative,max=16384)=>{need(['native-local-owner.json','mac-model-selection.json','ipc/sdk-ipc.json'].includes(relative));const file=path.join(root,relative),fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);try{const s=fs.fstatSync(fd);need(s.isFile()&&s.nlink===1&&s.uid===process.getuid()&&!(s.mode&63)&&s.size>0&&s.size<=max&&fs.realpathSync(file)===file);const b=fs.readFileSync(fd);need(stamp(s)===stamp(fs.fstatSync(fd))&&stamp(s)===stamp(fs.lstatSync(file)));return b}finally{fs.closeSync(fd)}};
const json=relative=>{const b=read(relative);try{return JSON.parse(b)}finally{b.fill(0)}};
const owner=json('native-local-owner.json');need(canonical(owner)===canonical({...data.owner,guestUid:process.getuid()}));
const readConfiguredAgent=()=>{
 const file=path.join(root,'storage-v2.sqlite'),s=fs.lstatSync(file);need(s.isFile()&&!s.isSymbolicLink()&&s.nlink===1&&s.uid===process.getuid()&&!(s.mode&18)&&fs.realpathSync(file)===file);
 const {DatabaseSync}=require('node:sqlite'),db=new DatabaseSync(file,{readOnly:true});
 try{db.exec('PRAGMA busy_timeout=1000; BEGIN');need(db.prepare('SELECT 1 FROM storage_migrations WHERE namespace=?').get('customer-local-guest-configuration-v1'));
 const row=db.prepare('SELECT value FROM storage_entries WHERE namespace=? AND key=? AND deleted=0 AND length(value)<=4096').get('customer-local-guest-configuration-v1','agent');need(row&&typeof row.value==='string');
 const receipt=JSON.parse(row.value);need(/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(receipt.employeeId)&&canonical(receipt)===canonical({version:1,kind:'local-os',installationId:owner.installationId,hostBinding:owner.hostBinding,vmId:owner.vmId,guestUid:owner.guestUid,employeeId:receipt.employeeId}));return canonical(receipt);
 }finally{db.close();
 const after=fs.lstatSync(file);need(after.dev===s.dev&&after.ino===s.ino&&after.uid===s.uid&&after.mode===s.mode&&after.nlink===1);
 }};
const configurationReceipt=data.employeeId===null?readConfiguredAgent():null;
if(configurationReceipt!==null)data.employeeId=JSON.parse(configurationReceipt).employeeId;
const configurationCustody=()=>{if(configurationReceipt!==null)need(readConfiguredAgent()===configurationReceipt)};
const selection=json('mac-model-selection.json');for(const k of ['installationId','vmId','enrollmentRevision','hostBinding','guestUid'])need(selection[k]===owner[k]);
need((data.provider==='codex'?selection.provider==='codex':['codex','grok','claude'].includes(selection.provider))&&typeof selection.model==='string'&&selection.model.length>0);
const readSdk=()=>{const bytes=read('ipc/sdk-ipc.json');try{const sdk=JSON.parse(bytes),origin=new URL(sdk.httpBaseUrl);need(origin.protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(origin.hostname)&&Number(origin.port)===49117&&origin.pathname==='/'&&!origin.username&&!origin.password&&!origin.search&&!origin.hash&&typeof sdk.token==='string'&&sdk.token.length>0&&sdk.token.length<=8192);return{bytes,sdk,origin}}catch(error){bytes.fill(0);throw error}};
const boot=()=>cp.execFileSync('/usr/sbin/sysctl',['-n','kern.bootsessionuuid'],{encoding:'utf8',timeout:5000,maxBuffer:256}).trim().toLowerCase();
const bootSessionUuid=boot();need(/^[a-f0-9-]{36}$/.test(bootSessionUuid));
let rootAgentProjection;
for(let n=0;n<3;n++){
 let sdkBytes;
 try{configurationCustody();need(canonical(owner)===canonical(json('native-local-owner.json'))&&canonical(selection)===canonical(json('mac-model-selection.json'))&&boot()===bootSessionUuid);
const currentSdk=readSdk();sdkBytes=currentSdk.bytes;const sdk=currentSdk.sdk,origin=currentSdk.origin;
const custody=()=>{const current=readSdk();try{if(!current.bytes.equals(sdkBytes))throw Error('native-sdk-descriptor-moved')}finally{current.bytes.fill(0)}};
const request=async(route,base=origin)=>{custody();let r;try{r=await fetch(new URL(route,base),{headers:{'x-aglit-sdk-authorization':sdk.token},redirect:'error',signal:AbortSignal.timeout(8000)})}catch(error){custody();throw error}custody();need(r.ok&&r.body);const chunks=[];let size=0;try{for await(const b of r.body){size+=b.length;need(size<=2097152);chunks.push(Buffer.from(b))}custody();return JSON.parse(Buffer.concat(chunks))}finally{for(const b of chunks)b.fill(0)}};
const live=async()=>{const status=await request('/__aglit/deploy/status'),s=status.supervisor,g=s?.generations?.[s.activeGenerationId];need(status.success===true&&g&&g.status==='ready'&&/^[A-Za-z0-9._-]{1,128}$/.test(g.id)&&Number.isSafeInteger(g.pid)&&g.pid>1&&Number.isSafeInteger(g.mainPort)&&g.mainPort>0&&g.mainPort<=65535);const inventory=await request('/__aglit/deploy/inventory'),row=inventory.generations?.find(x=>x.id===g.id);need(inventory.activeGenerationId===g.id&&row?.live===true&&row.pid===g.pid&&/^[a-f0-9]{40}$/.test(row.gitCommit));
const sockets=cp.execFileSync('/usr/sbin/lsof',['-n','-P','-a','-p',String(g.pid),'-iTCP:'+g.mainPort,'-sTCP:LISTEN','-Fp'],{encoding:'utf8',timeout:5000,maxBuffer:65536});need(sockets.split('\n').includes('p'+g.pid));const uid=cp.execFileSync('/bin/ps',['-p',String(g.pid),'-o','uid='],{encoding:'utf8',timeout:5000,maxBuffer:256}).trim();need(uid===String(process.getuid()));
const health=await request('/health',new URL('http://127.0.0.1:'+g.mainPort)),b=health.buildInfo;need(health.status==='ok'&&health.localGuestSafe===true&&health.generationId===g.id&&b?.gitCommit===row.gitCommit&&b.dirty===false&&/^[a-f0-9]{64}$/.test(b.fingerprint));const again=await request('/__aglit/deploy/status'),current=again.supervisor?.generations?.[again.supervisor.activeGenerationId];if(again.success===true&&current?.status==='ready'&&current.id!==g.id)throw Error('native-generation-moved');need(current?.id===g.id&&current.pid===g.pid&&current.mainPort===g.mainPort);return{id:g.id,pid:g.pid,sourceCommit:b.gitCommit,fingerprint:b.fingerprint}};
const before=await live(),agent=(await request('/agents/'+encodeURIComponent(data.employeeId))).agent;
 need(agent&&agent.id===data.employeeId&&typeof agent.name==='string'&&typeof agent.systemPrompt==='string');
 const projection={id:agent.id,name:agent.name,systemPrompt:agent.systemPrompt,providerSettings:agent.providerSettings??null};
 if(rootAgentProjection===undefined)rootAgentProjection=canonical(projection);else need(rootAgentProjection===canonical(projection));
 const after=await live();if(canonical(before)!==canonical(after)){if(n===2)throw Error('Native Desktop update still settling');continue}
 const final=(await request('/agents/'+encodeURIComponent(data.employeeId))).agent;
 need(canonical(projection)===canonical({id:final?.id,name:final?.name,systemPrompt:final?.systemPrompt,providerSettings:final?.providerSettings??null})&&canonical(owner)===canonical(json('native-local-owner.json'))&&canonical(selection)===canonical(json('mac-model-selection.json'))&&boot()===bootSessionUuid);
 configurationCustody();custody();process.stdout.write(JSON.stringify({bootSessionUuid,guestStateSha256:hash({owner,selection,rootAgent:projection}),employeeId:agent.id,generation:after}));return;
 }catch(error){if(!['native-generation-moved','native-sdk-descriptor-moved'].includes(error.message)||n===2)throw error;}finally{sdkBytes?.fill(0)}
}
`;
const children=new Set<ReturnType<typeof spawn>>();
type HostGuestStateInput={enrollment:NativeCustomerGuestEnrollment;ssh:readonly string[];destination:string;employeeId:string;signal:AbortSignal;assertLive():Promise<void>};
export const readFactoryHostGuestState=(deps:HostGuestStateInput)=>readHostGuestState(deps,false);
export const readVendorHostGuestState=(deps:HostGuestStateInput)=>readHostGuestState(deps,true);
export const readReopenedVendorHostGuestState=(deps:Omit<HostGuestStateInput,'employeeId'>)=>readHostGuestState({...deps,employeeId:null},true);
async function readHostGuestState(deps:Omit<HostGuestStateInput,'employeeId'>&{employeeId:string|null},vendor:boolean):Promise<FactoryHostGuestState>{
  await deps.assertLive();if(children.size||deps.signal.aborted||(vendor?!deps.enrollment.vendorProvenance:!deps.enrollment.factoryProvenance)||!(vendor&&deps.employeeId===null)&&!/^[a-f0-9-]{36}$/.test(deps.employeeId!)||!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}@(10\.|192\.168\.)[0-9.]+$/.test(deps.destination))throw Error('Original current guest unavailable');
  const output=await new Promise<string>((resolve,reject)=>{
    const source=guestProgram(guestPrelude+factoryHostGuestStateProgram+guestEnd);
    const command=vendor?'/usr/bin/codesign --verify --deep --strict -R '+shellQuote('=identifier "ai.aglit.desktop" and anchor apple generic and certificate leaf[subject.OU] = "8DVJD3J343"')+' "$HOME/Library/Application Support/Aglit Customer Guest/Aglit AI.app" >/dev/null 2>&1 && '+source:source;
    const child=spawn('/usr/bin/ssh',[...deps.ssh,deps.destination,command],{stdio:['pipe','pipe','ignore'],signal:deps.signal});children.add(child);
    let text='',failed=false,drain:ReturnType<typeof setTimeout>|undefined;const timer=setTimeout(()=>{failed=true;child.kill();drain=setTimeout(()=>reject(Error('Original guest observation child remains unresolved')),5000);},60000);
    child.on('error',()=>{failed=true;});child.stdin.on('error',()=>{failed=true;});
    child.stdout.on('data',(b:Buffer)=>{text+=b.toString('utf8');b.fill(0);if(Buffer.byteLength(text)>4096){failed=true;child.kill();}});
    child.once('close',code=>{clearTimeout(timer);clearTimeout(drain);children.delete(child);code===0&&!failed&&!deps.signal.aborted?resolve(text):reject(Error('Original current guest unavailable'));});
    const o=deps.enrollment.owner;child.stdin.end(JSON.stringify({employeeId:deps.employeeId,provider:vendor?'codex':'legacy',owner:{kind:'customer-local-guest-owner-v1',installationId:o.installationId,hostBinding:o.hostBinding,vmId:deps.enrollment.options.vmId,enrollmentRevision:deps.enrollment.revision}}));
  });
  const actual=JSON.parse(output) as FactoryHostGuestState;
  if(Object.keys(actual).sort().join(',')!=='bootSessionUuid,employeeId,generation,guestStateSha256'||!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(actual.employeeId)||deps.employeeId!==null&&actual.employeeId!==deps.employeeId||!/^[a-f0-9-]{36}$/.test(actual.bootSessionUuid)||!/^[a-f0-9]{64}$/.test(actual.guestStateSha256)||!actual.generation||Object.keys(actual.generation).sort().join(',')!=='fingerprint,id,pid,sourceCommit'||!Number.isSafeInteger(actual.generation.pid)||actual.generation.pid<2||!/^[a-f0-9]{40}$/.test(actual.generation.sourceCommit)||!/^[a-f0-9]{64}$/.test(actual.generation.fingerprint))throw Error('Original current guest unavailable');
  await deps.assertLive();return Object.freeze({...actual,generation:Object.freeze({...actual.generation})});
}
export const factoryEnrollmentDigest=(enrollment:NativeCustomerGuestEnrollment)=>desktopPublicDigest(JSON.parse(canonicalDesktopJson(enrollment)));
