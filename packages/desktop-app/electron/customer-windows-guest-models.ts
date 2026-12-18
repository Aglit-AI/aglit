import {startOAuthProxyLibrary,parseOAuthProxyCredential} from '../../model-proxy-service/src/oauth-proxy-library';
import { readCodexAccountModels } from '../../model-proxy-service/src/codex-account-models';
import {readCustomerWindowsCodexImport,validateCustomerWindowsCodexCredential} from '../../host-setup-shared/src/contracts/customer-windows-codex-import';
import {guestInferenceMaxBytes, readGuestInferenceBody} from './customer-guest-service-contract';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import type {IncomingMessage,ServerResponse} from 'node:http';
import {randomUUID,createHash} from 'node:crypto';
import {Readable} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import {createModelProxyServer} from '../../model-proxy-service/src/server';
import type {LocalModelSessionGrant} from '../../model-proxy-service/src/local-model-dispatch-contract';
import {LocalInferenceDispatch} from './local-inference-dispatch';
import {createCustomerNativeBrowserAuthority} from './customer-native-browser-authority';
import {CustomerWindowsInferenceCustody} from './customer-windows-inference-custody';
import {readCustomerWindowsGuestLocalOwner} from '../api/src/services/user/customer-windows-guest-local-owner';

export type CustomerWindowsModelStartupPhase='ownership'|'selection'|'account'|'account-lease'|'signer'|'proxy'|'browser'|'listen'|'ready';
export type CustomerWindowsModelSelection={kind:'customer-windows-model-selection-v1';installationId:string;vmId:string;guestSid:string;enrollmentRevision:string;provider:'codex'|'grok'|'claude'|'muse'|'antigravity';accountId:string;model:string;browserAccountId?:string};
/** Verified updateable guest worker only; the original installed supervisor owns
 * the singleton broker/token and drains this handle before releasing its generation. */
export async function createCustomerWindowsGuestModelWorker(deps:{profile:string;codexCliPath:string;nodePath:string;signal:AbortSignal;admitBrokerRequest(request:IncomingMessage):Promise<void>;onStartupPhase?:(phase:CustomerWindowsModelStartupPhase)=>void}){
 deps.onStartupPhase?.('ownership');
 if(deps.signal.aborted||typeof deps.admitBrokerRequest!=='function')throw new Error('Original native broker required');
 const owner=readCustomerWindowsGuestLocalOwner();if(!owner)throw new Error('Native Windows guest model enrollment required');
 const custody=new CustomerWindowsInferenceCustody(deps.profile,owner);
 deps.onStartupPhase?.('selection');
 const selectionFile=path.win32.join(deps.profile,'windows-model-selection.json');
 if(!fs.existsSync(selectionFile))return null;
 const bytes=custody.read(selectionFile,4096);let selection:CustomerWindowsModelSelection;
 try{selection=JSON.parse(bytes.toString('utf8'));}finally{bytes.fill(0);}
 if(!selection||Object.keys(selection).sort().join(',')!==(selection.browserAccountId?'accountId,browserAccountId,enrollmentRevision,guestSid,installationId,kind,model,provider,vmId':'accountId,enrollmentRevision,guestSid,installationId,kind,model,provider,vmId')||selection.kind!=='customer-windows-model-selection-v1'||selection.installationId!==owner.installationId||selection.vmId!==owner.vmId||selection.guestSid!==owner.guestSid||selection.enrollmentRevision!==owner.enrollmentRevision||!['codex','grok','claude','muse'].includes(selection.provider)||! /^[a-f0-9-]{36}$/.test(selection.accountId)||typeof selection.model!=='string'||! /^[A-Za-z0-9._:/-]{1,128}$/.test(selection.model)||!path.win32.isAbsolute(deps.codexCliPath)||path.win32.basename(deps.codexCliPath).toLowerCase()!=='codex.exe')throw new Error('Closed native Windows model selection required');
 for(const file of [deps.codexCliPath,deps.nodePath]){const st=fs.lstatSync(file);if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1||fs.realpathSync(file).toLowerCase()!==file.toLowerCase())throw new Error('Canonical bundled Windows model worker required');}
 if(path.win32.basename(deps.nodePath).toLowerCase()!=='node.exe')throw new Error('Verified Windows model worker required');
 // Claude inference belongs to its vendor CLI. Its credential file is mutable
 // vendor state, not authority for this browser-only worker.
 deps.onStartupPhase?.('account');
 const home=custody.nativeUserHome();
 const browserAccountId=selection.browserAccountId;if(browserAccountId&&! /^[a-f0-9-]{36}$/.test(browserAccountId))throw new Error('Selected native browser account required');
 let receiptFile:string|undefined;let receipt:Record<string,unknown>|undefined;let accountFile:string|undefined;let accountHome:string|undefined;
 const oauthFile=path.win32.join(deps.profile,'oauth-'+selection.provider,'auth.json');
 const usesLibrary=selection.provider!=='codex'&&fs.existsSync(oauthFile);
 if(selection.provider==='muse'&&!usesLibrary)throw Error('Selected Muse OAuth required');
 if(selection.provider!=='claude'||usesLibrary){
  receiptFile=path.win32.join(deps.profile,'provider-account-copies',selection.provider+'.json');
  const receiptBytes=custody.read(receiptFile,4096);
  try{receipt=JSON.parse(receiptBytes.toString('utf8'));}finally{receiptBytes.fill(0);}
  if(!receipt||Object.keys(receipt).sort().join(',')!=='accountId,guestSid,installationId,kind,provider,sha256,vmId'||receipt.kind!=='customer-windows-provider-copy-v1'||receipt.installationId!==owner.installationId||receipt.vmId!==owner.vmId||receipt.guestSid!==owner.guestSid||receipt.accountId!==selection.accountId||receipt.provider!==selection.provider)throw new Error('Selected guest account receipt required');
  accountFile=usesLibrary?oauthFile:path.win32.join(home,'.'+selection.provider,'auth.json');
  const credential=custody.read(accountFile,65536);
  try{if(selection.provider==='codex'){readCustomerWindowsCodexImport(receipt,{...owner,accountId:selection.accountId});validateCustomerWindowsCodexCredential(credential);}else if(typeof receipt.sha256!=='string'||createHash('sha256').update(credential).digest('hex')!==receipt.sha256)throw new Error('Selected guest account changed');if(usesLibrary)parseOAuthProxyCredential(credential,selection.provider);if(selection.provider==='codex'||selection.provider==='grok'&&!usesLibrary){deps.onStartupPhase?.('account-lease');accountHome=custody.createAccountLease(credential);}}finally{credential.fill(0);}
 }
 let library:Awaited<ReturnType<typeof startOAuthProxyLibrary>>|undefined;
 let signer:ReturnType<CustomerWindowsInferenceCustody['signer']>|undefined;
 let dispatch:LocalInferenceDispatch|undefined;
 let inference:ReturnType<typeof createModelProxyServer>|undefined;
 let browser:ReturnType<typeof createCustomerNativeBrowserAuthority>|undefined;
 const lifetime=new AbortController();
 let recheck:ReturnType<typeof setInterval>|undefined;
 const grants=new Map<string,LocalModelSessionGrant>();let closed=false,closing:Promise<void>|undefined,starting:Promise<void>|undefined;
 const abort=()=>{lifetime.abort();void close().catch(()=>undefined);};
 const close=()=>closing??=(async()=>{
  closed=true;lifetime.abort();deps.signal.removeEventListener('abort',abort);await starting?.catch(()=>undefined);browser?.close();if(recheck)clearInterval(recheck);dispatch?.dispose();grants.clear();signer?.dispose();
  inference?.closeAllConnections();
  const servers=[inference].filter((server):server is http.Server=>Boolean(server));
  try{await Promise.all(servers.map(server=>new Promise<void>(resolve=>{if(!server.listening)resolve();else server.close(()=>resolve());})));}
  finally{try{await library?.close();}finally{if(accountHome&&custody.verifyProtectedLocalAccountHome(accountHome))custody.removeAccountLease(accountHome);}}
 })();
 let pendingModel:Promise<void>=Promise.resolve();
 const acquireModel=async(signal:AbortSignal)=>{
  const previous=pendingModel;let release!:()=>void;
  const turn=new Promise<void>(resolve=>{release=resolve;});pendingModel=previous.then(()=>turn);
  const wait=AbortSignal.any([signal,lifetime.signal,AbortSignal.timeout(120000)]);
  let rejectWait!:()=>void;
  const cancelled=new Promise<never>((_,reject)=>{rejectWait=()=>reject(new Error('Model account wait cancelled'));});
  wait.addEventListener('abort',rejectWait,{once:true});
  try{if(wait.aborted)throw new Error('Model account wait cancelled');await Promise.race([previous,cancelled]);if(wait.aborted)throw new Error('Model account wait cancelled');return release;}
  catch(error){release();throw error;}
  finally{wait.removeEventListener('abort',rejectWait);}
 };
 const pinnedSelection=JSON.stringify(selection);
 const assertOwner=async()=>{custody.assertOwner();if(closed||deps.signal.aborted)throw new Error('Original guest worker revoked');const current=custody.read(selectionFile,4096);try{if(JSON.stringify(JSON.parse(current.toString('utf8')))!==pinnedSelection)throw new Error('Original selected account changed');}finally{current.fill(0);}};
 const currentAccount=()=>{
  custody.assertOwner();if(!accountFile||!receiptFile||!receipt)throw new Error('Actual model credential custody required');
  const receiptBytes=custody.read(receiptFile,4096);let current:Record<string,unknown>;
  try{current=JSON.parse(receiptBytes.toString('utf8'));}finally{receiptBytes.fill(0);}
  if(!current||Object.keys(current).sort().join(',')!==Object.keys(receipt).sort().join(',')||Object.keys(receipt).some(key=>(key!=='sha256'||selection.provider==='codex')&&current[key]!==receipt![key])||typeof current.sha256!=='string'||!/^[a-f0-9]{64}$/.test(current.sha256))throw new Error('Original selected account receipt changed');
  const credential=custody.read(accountFile,65536);try{if(selection.provider==='codex'){readCustomerWindowsCodexImport(current,{...owner,accountId:selection.accountId});validateCustomerWindowsCodexCredential(credential);}else if(createHash('sha256').update(credential).digest('hex')!==current.sha256)throw new Error('Selected guest credential changed');return{current,credential};}catch(error){credential.fill(0);throw error;}
 };
 const rotate=(updated:Buffer,expectedSource?:string)=>{
  const original=currentAccount();
  try{if(selection.provider==='codex'&&(!expectedSource||createHash('sha256').update(original.credential).digest('hex')!==expectedSource))return;}
  finally{original.credential.fill(0);}
  if(!updated.length||updated.length>65536)throw new Error('Bounded refreshed credential required');
  if(selection.provider==='codex')validateCustomerWindowsCodexCredential(updated);
  custody.replacePrivate(accountFile!,updated);
  if(selection.provider==='codex')return;
  const next=Buffer.from(JSON.stringify({...original.current,sha256:createHash('sha256').update(updated).digest('hex')}));
  try{custody.replacePrivate(receiptFile!,next);}finally{next.fill(0);}
 };
 deps.signal.addEventListener('abort',abort,{once:true});if(deps.signal.aborted)abort();
 try{
 await assertOwner();
 deps.onStartupPhase?.('signer');
 if(usesLibrary){
  const current=currentAccount();
  try{library=await startOAuthProxyLibrary({provider:selection.provider,executable:path.win32.join(process.resourcesPath,'cli-proxy-api','cli-proxy-api.exe'),
    profileRoot:custody.directory(deps.profile,'oauth-worker'),credential:current.credential,signal:lifetime.signal,assertOwner,
    assertCredentialOwner:async()=>{custody.assertOwner();const bytes=custody.read(selectionFile,4096);try{if(JSON.stringify(JSON.parse(bytes.toString('utf8')))!==pinnedSelection)throw Error('Original OAuth selection changed');}finally{bytes.fill(0);}},
    persistCredential:async bytes=>rotate(bytes)});}finally{current.credential.fill(0);}
 }
 if(selection.provider!=='claude'||usesLibrary)signer=custody.signer();
 dispatch=new LocalInferenceDispatch({sign:signer?.sign,resolveGrant:id=>{const grant=grants.get(id);return grant&&grant.expiresAt>Date.now()?{...grant}:null;}});
 const admittedCodexModels: string[] = [];
 deps.onStartupPhase?.('proxy');
 inference=(selection.provider!=='claude'||usesLibrary)?createModelProxyServer({host:'127.0.0.1',port:0,backend:'codex',upstreamBaseUrl:null,upstreamAuthorization:null,codexCliPath:deps.codexCliPath,
  localSignerPublicKey:signer!.publicKey,resolveLocalSessionGrant:id=>grants.get(id)??null,
  localAccountOwners:{[owner.installationId]:{codex:selection.provider==='codex'?{[selection.accountId]:accountHome!}:{},grok:selection.provider==='grok'&&!usesLibrary?{[selection.accountId]:accountHome!}:{}}},
  ...{verifyProtectedLocalAccountHome:custody.verifyProtectedLocalAccountHome},
  ...(library?{localOAuthAccount:{ownerId:owner.installationId,accountId:selection.accountId,provider:selection.provider,library}}:{}),
  localAccountScoped:true,codexHomes:[],grokHomes:[],grokApiKey:null,localCodexModels:admittedCodexModels,allowUnsignedRequests:false,requestLogPath:null,responsesTransportCacheDir:null}):undefined;
 const authorize=async(sessionId:string)=>{
  await assertOwner();if(! /^[A-Za-z0-9._-]{1,128}$/.test(sessionId))throw new Error('Native Windows model session unavailable');
  const cfgBytes=custody.read(path.win32.join(deps.profile,'ipc','sdk-ipc.json'),16384);let cfg:{token?:unknown};try{cfg=JSON.parse(cfgBytes.toString('utf8'));}finally{cfgBytes.fill(0);}
  if(typeof cfg.token!=='string'||!cfg.token||cfg.token.length>16384||/[\r\n]/.test(cfg.token))throw new Error('Private guest SDK required');
  const response=await fetch('http://127.0.0.1:49117/customer-guest/session-authority',{method:'POST',redirect:'error',headers:{'content-type':'application/json','x-aglit-sdk-authorization':cfg.token},body:JSON.stringify({sessionId}),signal:AbortSignal.any([lifetime.signal,AbortSignal.timeout(8000)])});
  if(response.status!==200)throw new Error('Native Windows session denied');const text=await response.text();if(text.length>4096)throw new Error('Bounded native session grant required');const result=JSON.parse(text);
  if(!result||Object.keys(result).sort().join(',')!=='local_installation_id,sessionId'||result.local_installation_id!==owner.installationId||result.sessionId!==sessionId)throw new Error('Native Windows session denied');await assertOwner();
 };
 deps.onStartupPhase?.('browser');
 const browserCredential=()=>{
  if(!browserAccountId)throw new Error('Explicit native browser account required');
  const receiptPath=path.win32.join(deps.profile,'provider-account-copies','codex.json');const receiptBytes=custody.read(receiptPath,4096);let record:Record<string,unknown>;try{record=JSON.parse(receiptBytes.toString('utf8'));}finally{receiptBytes.fill(0);}
  if(!record||Object.keys(record).sort().join(',')!=='accountId,guestSid,installationId,kind,provider,sha256,vmId'||record.kind!=='customer-windows-provider-copy-v1'||record.installationId!==owner.installationId||record.vmId!==owner.vmId||record.guestSid!==owner.guestSid||record.accountId!==browserAccountId||record.provider!=='codex')throw new Error('Original native browser account receipt required');
  readCustomerWindowsCodexImport(record,{...owner,accountId:browserAccountId});const credential=custody.read(path.win32.join(home,'.codex','auth.json'),65536);try{validateCustomerWindowsCodexCredential(credential);return credential;}catch(error){credential.fill(0);throw error;}
 };
 if(browserAccountId){const proof=browserCredential();proof.fill(0);browser=createCustomerNativeBrowserAuthority({ownerId:owner.installationId,accountId:browserAccountId,signal:lifetime.signal,assertLive:async()=>{custody.assertOwner();if(closed)throw new Error('Windows browser worker revoked');},assertOwner:async()=>{custody.assertOwner();},authorizeGuestSession:async sessionId=>{await authorize(sessionId);return{ownerId:owner.installationId,sessionId};},credential:browserCredential});}
 const handle=(req:IncomingMessage,res:ServerResponse)=>{const life=new AbortController();let phase='admission';const startedAt=performance.now(),startedUtc=new Date().toISOString(),timings:Record<string,number>={};const requestKind=req.method==='GET'&&['/v1/models','/backend-api/codex/models'].includes(req.url??'')?'catalog':req.method==='POST'&&req.url==='/backend-api/codex/preflight'?'preflight':req.method==='POST'&&['/v1/responses','/backend-api/codex/responses','/v1/chat/completions'].includes(req.url??'')?'inference':null;const trace=requestKind!==null;const mark=(name:string)=>{timings[name]=Math.round(performance.now()-startedAt);};res.once('close',()=>life.abort());return(async()=>{
  await deps.admitBrokerRequest(req);await assertOwner();const count=(name:string)=>req.rawHeaders.filter((_,i)=>i%2===0&&req.rawHeaders[i].toLowerCase()===name).length;
  if(trace)mark('admission');
  if(req.method==='GET'&&req.url==='/health'){res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({kind:'customer-windows-guest-model-worker-v1',installationId:owner.installationId,vmId:owner.vmId,enrollmentRevision:owner.enrollmentRevision,provider:selection.provider,accountId:selection.accountId,model:selection.model}));return;}
  if(req.method==='GET'&&(req.url??'').startsWith('/backend-api/aura/')){
   if(!browser||count('x-aglit-guest-session-id')!==1||count('x-aglit-session-id')!==1||typeof req.headers['x-aglit-guest-session-id']!=='string'||typeof req.headers['x-aglit-session-id']!=='string'){res.writeHead(403);res.end();return;}
   const response=await browser.dispatch(req.url!,req.headers['x-aglit-guest-session-id'],req.headers['x-aglit-session-id'],life.signal);res.writeHead(response.status,Object.fromEntries(response.headers));if(response.body)await pipeline(Readable.fromWeb(response.body as any),res);else res.end();return;
  }
  // Claude keeps its genuine CLI harness. This worker only provides native
  // browser authorization; it must not advertise or accept model traffic.
  if(selection.provider==='claude'&&!usesLibrary){res.writeHead(403);res.end();return;}
  const catalog = async () => {
    if(library){const view=await library.models();return{models:view.status==='connected'?view.models:[],defaultModel:view.defaultModel??null};}
    if (selection.provider !== 'codex') return { models: [{ id: selection.model, name: selection.model }], defaultModel: selection.model };
    const original = currentAccount();
    try {
      const view = await readCodexAccountModels(original.credential, life.signal, assertOwner);
      admittedCodexModels.splice(0, admittedCodexModels.length, ...view.models.map(model => model.id));
      return view;
    } finally { original.credential.fill(0); }
  };
  if(req.method==='GET'&&['/v1/models','/backend-api/codex/models'].includes(req.url??'')){
    const view=await catalog();mark('catalog-fetched');await assertOwner();mark('catalog-owner-checked');res.writeHead(200,{'content-type':'application/json','cache-control':'no-store'});
    res.end(JSON.stringify({object:'list',default_model:view.defaultModel,data:view.models.map(model=>({...model,object:'model',owned_by:selection.provider}))}));return;
  }
  if(req.method==='POST'&&req.url==='/backend-api/codex/preflight'){res.writeHead(204);res.end();return;}
  const requestPath=['/v1/responses','/backend-api/codex/responses'].includes(req.url??'')?'/v1/responses':req.url==='/v1/chat/completions'?'/v1/chat/completions':null;
  if(req.method!=='POST'||!requestPath||count('x-aglit-session-id')!==1||typeof req.headers['x-aglit-session-id']!=='string'){res.writeHead(403);res.end();return;}
  phase='session-authority';
  const sessionId=req.headers['x-aglit-session-id'];await authorize(sessionId);
  const body=await readGuestInferenceBody(req,res);
  if(!body)return;
  mark('session-authority-and-body');
  let releaseModel:(()=>void)|undefined;
  try{
  phase='model-account';releaseModel=await acquireModel(life.signal);
  mark('model-account-acquired');
  const requestModel=JSON.parse(body.toString('utf8')).model;
  if(!(await catalog()).models.some(model=>model.id===requestModel))throw Error();await authorize(sessionId);
  mark('catalog-and-authority');
  const original=currentAccount();const sourceDigest=createHash('sha256').update(original.credential).digest('hex');
  try{if(selection.provider==='codex'&&accountHome)custody.replacePrivate(path.win32.join(accountHome,'auth.json'),original.credential);}finally{original.credential.fill(0);}
  const id=randomUUID();grants.set(id,{ownerId:owner.installationId,sessionId,accountId:selection.accountId,provider:selection.provider,model:requestModel,expiresAt:Date.now()+240000});
  let prepared:Awaited<ReturnType<LocalInferenceDispatch['prepare']>>|undefined;
  phase='signed-dispatch';
  try{prepared=await dispatch!.prepare({ownerId:owner.installationId,sessionId,grantId:id,path:requestPath,body});const address=inference!.address();if(!address||typeof address==='string')throw Error();mark('signed-dispatch-prepared');
   phase='model-transport';
   const response=await fetch('http://127.0.0.1:'+address.port+requestPath,{method:'POST',headers:{...prepared.headers,'content-type':'application/json'},body:new Uint8Array(prepared.body),signal:AbortSignal.any([prepared.signal,life.signal])});
   const headers:Record<string,string>={};for(const name of ['content-type','cache-control']){const value=response.headers.get(name);if(value)headers[name]=value;}res.writeHead(response.status,headers);if(response.body)await pipeline(Readable.fromWeb(response.body as any),res);else res.end();
  }finally{prepared?.release();dispatch!.revoke(id);grants.delete(id);if(accountHome){const updated=custody.read(path.win32.join(accountHome,'auth.json'),65536);try{rotate(updated,sourceDigest);}finally{updated.fill(0);}}body.fill(0);}
  }finally{releaseModel?.();body.fill(0);}
 })().catch(()=>{console.warn('[CustomerWindowsModelWorker] Request unavailable at '+phase);if(!res.headersSent){res.writeHead(503,{'content-type':'application/json','cache-control':'no-store'});res.end(JSON.stringify({error:{code:'guest_model_unavailable',message:'Guest Windows model worker unavailable at '+phase}}));}else res.end();}).finally(()=>{if(trace){try{console.log(JSON.stringify({event:'customer_windows_model_request_timing',requestKind,startedAt:startedUtc,statusCode:res.statusCode,timings,durationMs:Math.round(performance.now()-startedAt)}));}catch{/* Observation never changes model delivery. */}}});};
 let checking=false;recheck=setInterval(()=>{if(checking||closed||!grants.size)return;checking=true;void(async()=>{custody.assertOwner();for(const [id,grant]of grants){try{if(grant.expiresAt<=Date.now())throw Error();await authorize(grant.sessionId);}catch{dispatch!.revoke(id);grants.delete(id);}}})().catch(()=>close()).finally(()=>{checking=false;});},1000);recheck.unref();
 deps.onStartupPhase?.('listen');
 starting=(async()=>{if(inference)await new Promise<void>((resolve,reject)=>{inference!.once('error',()=>reject(new Error('Windows guest model transport unavailable')));inference!.listen(0,'127.0.0.1',resolve);});})();await starting;await assertOwner();
 deps.onStartupPhase?.('ready');
 return Object.freeze({kind:'customer-windows-guest-model-worker-v1' as const,handle,close,binding:Object.freeze({installationId:owner.installationId,vmId:owner.vmId,enrollmentRevision:owner.enrollmentRevision,provider:selection.provider,accountId:selection.accountId,model:selection.model}),requestBodyDeadlineMs:15000,maxRequestBytes:1048576,maxInferenceBytes:guestInferenceMaxBytes});
 }catch{await close();throw new Error('Windows guest model transport unavailable');}
}
