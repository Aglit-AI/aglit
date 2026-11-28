import fs from 'node:fs';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {parseCustomerHostDiagnosticBinding} from '../../host-setup-shared/src/contracts/customer-host-diagnostic-binding';
import type {CustomerHostRequest} from '../../host-setup-shared/src/contracts/customer-host-sdk';
import type {CustomerHostBridgeAudit,CustomerHostBridgeIdentity} from '../../host-setup-shared/src/contracts/customer-host-bridge-audit';
import {isPrivateCustomerProfile} from '../../desktop-app/electron/customer-host-package';
import {ensureCustomerWindowsPrivateDirectory} from './customer-windows-guest-custody';

const hash=(value:string|Buffer)=>createHash('sha256').update(value).digest('hex');
const id=(value:unknown):value is string=>typeof value==='string'&&/^[A-Za-z0-9._-]{1,128}$/.test(value);
const reason='Verify the existing Pipeline host connection';
type Pending={connection:object;identity:CustomerHostBridgeIdentity;record:Omit<CustomerHostBridgeAudit,'completedAt'|'status'|'responseSha256'|'transport'>};
/** Observer only. Native guest auth/approval still admits every operation. No endpoint
 * accepts audit claims, and incomplete attempts can never be replayed as new work. */
export function createCustomerHostBridgeAudit(deps:{profile:string;resourcesPath:string;assertOwner():Promise<void>;identity(connection:object):Promise<CustomerHostBridgeIdentity>}){
 const instanceId=randomUUID(),connections=new WeakMap<object,{id:string;at:number}>(),pending=new WeakMap<object,Pending>();
 const entryFile=path.join(deps.resourcesPath,'customer-host-entry.json');
 let entryBytes:Buffer|undefined,sourceCommit:string|undefined,rootStamp:string|undefined;
 const directory=path.join(deps.profile,'host-bridge-audit-v1');
 const stamp=(st:fs.Stats)=>[st.dev,st.ino,st.uid,st.mode].join(':');
 function readEntry(){
  const s=fs.lstatSync(entryFile);
  if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||s.size<1||s.size>16384)throw Error('Installed host entry required');
  const fd=fs.openSync(entryFile,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0)|(fs.constants.O_NONBLOCK||0));
  try{const opened=fs.fstatSync(fd);if(!opened.isFile()||opened.dev!==s.dev||opened.ino!==s.ino||opened.size!==s.size)throw Error('Installed host entry changed');
   const bytes=Buffer.alloc(16385);let length=0,count;
   while(length<bytes.length&&(count=fs.readSync(fd,bytes,length,bytes.length-length,null))>0)length+=count;
   if(length>16384||[fs.fstatSync(fd),fs.lstatSync(entryFile)].some(v=>v.dev!==s.dev||v.ino!==s.ino||v.size!==s.size||v.mtimeMs!==s.mtimeMs||v.ctimeMs!==s.ctimeMs))throw Error('Installed host entry changed');
   return bytes.subarray(0,length);
  }finally{fs.closeSync(fd);}
 }
 async function custody(){
  await deps.assertOwner();
  if(!isPrivateCustomerProfile(deps.profile))throw Error('Original private bridge owner required');
  const bytes=readEntry(),entry=JSON.parse(bytes.toString());
  if(entry.kind!=='aglit-customer-controller-entry-v1'||!/^[a-f0-9]{40}$/.test(entry.sourceCommit)||entryBytes&&!bytes.equals(entryBytes))throw Error('Installed host source changed');
  entryBytes??=bytes;sourceCommit??=entry.sourceCommit;
  if(!fs.existsSync(directory)){
   if(process.platform==='win32')await ensureCustomerWindowsPrivateDirectory(directory);
   else fs.mkdirSync(directory,{mode:0o700});
  }
  const dir=fs.lstatSync(directory);
  if(!isPrivateCustomerProfile(directory)||!dir.isDirectory()||dir.isSymbolicLink()||rootStamp&&stamp(dir)!==rootStamp)throw Error('Original private bridge evidence required');
  rootStamp??=stamp(dir);
 }
 function write(name:string,value:unknown){
  if(stamp(fs.lstatSync(directory))!==rootStamp||!readEntry().equals(entryBytes!))throw Error('Original bridge evidence custody changed');
  const fd=fs.openSync(path.join(directory,name),fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|(fs.constants.O_NOFOLLOW||0),0o600);
  try{fs.writeFileSync(fd,JSON.stringify(value));fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
 }
 async function inspect(binding:ReturnType<typeof parseCustomerHostDiagnosticBinding>,connection:object){
   await custody();const identity=await deps.identity(connection);
   if(binding.deviceId!==identity.deviceId||binding.deviceFingerprint!==identity.deviceFingerprint||binding.hostSource!==sourceCommit)throw Error('Selected Pipeline target differs from original native enrollment');return identity;
 }
 return{
  async inspect(binding:unknown,connection:object){await inspect(parseCustomerHostDiagnosticBinding(binding),connection);},
  async begin(request:CustomerHostRequest,connection:object):Promise<object|undefined>{
   if(request.operationId!=='executeAgentTool')return;
   const body=request.body as any,args=body?.params?.arguments;
   if(args?.x_aglit_ai_tool_reason!==reason){if(request.diagnosticBinding)throw Error('Diagnostic binding requires its scoped operation');return;}
   const binding=parseCustomerHostDiagnosticBinding(request.diagnosticBinding);
   if(body?.jsonrpc!=='2.0'||body.method!=='tools/call'||!id(body.id)||!id(request.pathParams.employeeId)||body.context?.employeeId!==request.pathParams.employeeId||!id(body.context?.sessionId)||body._meta?.requestedToolExecutionId!==body.id||body._meta?.sessionId!==body.context.sessionId||body._meta?.useDesktopApprovals!==true||!['p1_computer_use','p1_browser_use','p1_terminal'].includes(body.params.name)||!['execute','capture','open','view','close'].includes(args.action))throw Error('Original diagnostic request binding required');
   const identity=await inspect(binding,connection);
   if(!/^[a-f0-9]{16}$/.test(identity.deviceId)||!id(identity.vmId)||![identity.deviceFingerprint,identity.enrollmentSha256].every(v=>/^[a-f0-9]{64}$/.test(v))||typeof identity.hostBinding!=='string'||!identity.hostBinding||identity.hostBinding.length>128)throw Error('Original enrolled guest identity required');
   if(binding.deviceId!==identity.deviceId||binding.deviceFingerprint!==identity.deviceFingerprint||binding.hostSource!==sourceCommit||binding.executionId!==body.id)throw Error('Selected Pipeline target differs from original native enrollment');
   if(fs.readdirSync(directory).length>=2048)throw Error('Bridge evidence capacity reached');
   let epoch=connections.get(connection);if(!epoch){epoch={id:randomUUID(),at:Date.now()};connections.set(connection,epoch);}
   const record:Pending['record']={kind:'aglit-host-bridge-control-v1',sourceCommit:sourceCommit!,entrySha256:hash(entryBytes!),instanceId,pid:process.pid,connectionId:epoch.id,connectedAt:epoch.at,...identity,executionId:body.id,employeeId:request.pathParams.employeeId,sessionId:body.context.sessionId,toolName:body.params.name,action:args.action,codeSha256:typeof args.code==='string'?hash(args.code):null,requestSha256:hash(JSON.stringify(body)),startedAt:Date.now()};
   // Reserve before the original request is sent; missing completion stays uncertain.
   write('intent-'+body.id+'.json',record);
   const ticket={};pending.set(ticket,{connection,identity,record});return ticket;
  },
  async complete(ticket:object,status:number,bytes:Buffer,transport:CustomerHostBridgeAudit['transport']):Promise<void>{
   const held=pending.get(ticket);if(!held)throw Error('Original bridge observation missing');pending.delete(ticket);
   await custody();
   if(JSON.stringify(await deps.identity(held.connection))!==JSON.stringify(held.identity)||!Number.isInteger(status)||status<100||status>599||bytes.length>8388608)throw Error('Original bridge connection changed');
   write('result-'+held.record.executionId+'.json',{...held.record,completedAt:Date.now(),status,responseSha256:hash(bytes),transport} satisfies CustomerHostBridgeAudit);
  },
 };
}
