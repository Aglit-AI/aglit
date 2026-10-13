import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import {randomBytes,randomUUID,timingSafeEqual,createHash} from 'node:crypto';
import {Readable} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import {createModelProxyServer} from '../../model-proxy-service/src/server';
import type {LocalModelSessionGrant} from '../../model-proxy-service/src/local-model-dispatch-contract';
import {LocalInferenceDispatch} from './local-inference-dispatch';
import {createCustomerWindowsGeminiInference} from './customer-windows-gemini-inference';
import {CustomerWindowsInferenceCustody} from './customer-windows-inference-custody';
import {readCustomerWindowsGuestLocalOwner} from '../api/src/services/user/customer-windows-guest-local-owner';
import type {CustomerWindowsProtectedStorage} from './customer-windows-guest-runtime';

export type CustomerWindowsModelSelection={kind:'customer-windows-model-selection-v1';installationId:string;vmId:string;guestSid:string;enrollmentRevision:string;provider:'codex'|'grok'|'gemini';accountId:string;model:string};
/** Called by guest main before API launch. All addresses remain inside that guest. */
export async function startCustomerWindowsGuestModels(deps:{profile:string;storage:CustomerWindowsProtectedStorage;fleetPublicKeys:readonly string[];codexCliPath:string;nodePath:string;geminiWorkerPath:string}){
 const owner=readCustomerWindowsGuestLocalOwner();if(!owner)throw new Error('Native Windows guest model enrollment required');
 const custody=new CustomerWindowsInferenceCustody(deps.profile,owner);
 const selectionFile=path.win32.join(deps.profile,'windows-model-selection.json');
 if(!fs.existsSync(selectionFile))return null;
 const bytes=custody.read(selectionFile,4096);let selection:CustomerWindowsModelSelection;
 try{selection=JSON.parse(bytes.toString('utf8'));}finally{bytes.fill(0);}
 if(!selection||Object.keys(selection).sort().join(',')!=='accountId,enrollmentRevision,guestSid,installationId,kind,model,provider,vmId'||selection.kind!=='customer-windows-model-selection-v1'||selection.installationId!==owner.installationId||selection.vmId!==owner.vmId||selection.guestSid!==owner.guestSid||selection.enrollmentRevision!==owner.enrollmentRevision||!['codex','grok','gemini'].includes(selection.provider)||! /^[a-f0-9-]{36}$/.test(selection.accountId)||typeof selection.model!=='string'||! /^[A-Za-z0-9._:/-]{1,128}$/.test(selection.model)||!path.win32.isAbsolute(deps.codexCliPath)||path.win32.basename(deps.codexCliPath).toLowerCase()!=='codex.exe')throw new Error('Closed native Windows model selection required');
 for(const file of [deps.codexCliPath,deps.nodePath,deps.geminiWorkerPath]){const st=fs.lstatSync(file);if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1||fs.realpathSync(file).toLowerCase()!==file.toLowerCase())throw new Error('Canonical bundled Windows model worker required');}
 if(path.win32.basename(deps.nodePath).toLowerCase()!=='node.exe'||path.win32.basename(deps.geminiWorkerPath)!=='customer-gemini-worker.js')throw new Error('Bundled Windows model worker required');
 const receiptFile=path.win32.join(deps.profile,'provider-account-copies',selection.provider+'.json');
 const receiptBytes=custody.read(receiptFile,4096);let receipt:Record<string,unknown>;
 try{receipt=JSON.parse(receiptBytes.toString('utf8'));}finally{receiptBytes.fill(0);}
 if(!receipt||Object.keys(receipt).sort().join(',')!=='accountId,guestSid,installationId,kind,provider,sha256,vmId'||receipt.kind!=='customer-windows-provider-copy-v1'||receipt.installationId!==owner.installationId||receipt.vmId!==owner.vmId||receipt.guestSid!==owner.guestSid||receipt.accountId!==selection.accountId||receipt.provider!==selection.provider)throw new Error('Selected guest account receipt required');
 // Resolve the genuine default native user home, not an operator-supplied HOME.
 const home=custody.nativeUserHome();
 const accountFile=path.win32.join(home,'.'+selection.provider,selection.provider==='gemini'?'oauth_creds.json':'auth.json');
 const credential=custody.read(accountFile,65536);let accountHome:string|undefined;
 try{if(typeof receipt.sha256!=='string'||createHash('sha256').update(credential).digest('hex')!==receipt.sha256)throw new Error('Selected guest account changed');if(selection.provider!=='gemini')accountHome=custody.createAccountLease(credential);}finally{credential.fill(0);}
 let signer:ReturnType<CustomerWindowsInferenceCustody['signer']>|undefined;
 try{if(selection.provider!=='gemini')signer=custody.signer(deps.storage,deps.fleetPublicKeys);}catch{if(accountHome)custody.removeAccountLease(accountHome);throw new Error('Exclusive Windows model signer unavailable');}const grants=new Map<string,LocalModelSessionGrant>();
 const dispatch=new LocalInferenceDispatch({sign:signer?.sign,resolveGrant:id=>{const grant=grants.get(id);return grant&&grant.expiresAt>Date.now()?{...grant}:null;}});
 const inference=selection.provider!=='gemini'?createModelProxyServer({host:'127.0.0.1',port:0,backend:'codex',upstreamBaseUrl:null,upstreamAuthorization:null,codexCliPath:deps.codexCliPath,
  localSignerPublicKey:signer!.publicKey,resolveLocalSessionGrant:id=>grants.get(id)??null,
  localAccountOwners:{[owner.installationId]:{codex:selection.provider==='codex'?{[selection.accountId]:accountHome!}:{},grok:selection.provider==='grok'?{[selection.accountId]:accountHome!}:{}}},
  ...{verifyProtectedLocalAccountHome:custody.verifyProtectedLocalAccountHome},
  localAccountScoped:true,codexHomes:[],grokHomes:[],grokApiKey:null,localCodexModels:selection.provider==='codex'?[selection.model]:[],allowUnsignedRequests:false,requestLogPath:null,responsesTransportCacheDir:null}):undefined;
 const token=randomBytes(32).toString('hex');let closed=false;
 const authorize=async(sessionId:string)=>{
  custody.assertOwner();if(closed||! /^[A-Za-z0-9._-]{1,128}$/.test(sessionId))throw new Error('Native Windows model session unavailable');
  const cfgBytes=custody.read(path.win32.join(deps.profile,'ipc','sdk-ipc.json'),16384);let cfg:{token?:unknown};try{cfg=JSON.parse(cfgBytes.toString('utf8'));}finally{cfgBytes.fill(0);}
  if(typeof cfg.token!=='string'||!cfg.token||cfg.token.length>16384||/[\r\n]/.test(cfg.token))throw new Error('Private guest SDK required');
  const response=await fetch('http://127.0.0.1:49117/customer-guest/session-authority',{method:'POST',redirect:'error',headers:{'content-type':'application/json','x-aglit-sdk-authorization':cfg.token},body:JSON.stringify({sessionId}),signal:AbortSignal.timeout(8000)});
  if(response.status!==200)throw new Error('Native Windows session denied');const text=await response.text();if(text.length>4096)throw new Error('Bounded native session grant required');const result=JSON.parse(text);
  if(!result||Object.keys(result).sort().join(',')!=='local_installation_id,sessionId'||result.local_installation_id!==owner.installationId||result.sessionId!==sessionId)throw new Error('Native Windows session denied');custody.assertOwner();
 };
 const rotate=(updated:Buffer)=>{custody.assertOwner();custody.replacePrivate(accountFile,updated);const next=Buffer.from(JSON.stringify({...receipt,sha256:createHash('sha256').update(updated).digest('hex')}));try{custody.replacePrivate(receiptFile,next);}finally{next.fill(0);}};
 const gemini=selection.provider==='gemini'?createCustomerWindowsGeminiInference({root:custody.directory(deps.profile,'windows-gemini-inference'),node:deps.nodePath,workerPath:deps.geminiWorkerPath,ownerId:owner.installationId,model:selection.model,custody,
  assertOwner:async()=>{custody.assertOwner();},authorizeGuestSession:async sessionId=>{await authorize(sessionId);return{ownerId:owner.installationId,sessionId};},credential:()=>custody.read(accountFile,65536),rotateCredential:rotate}):undefined;
 const bridge=http.createServer((req,res)=>{const life=new AbortController();res.once('close',()=>life.abort());void(async()=>{
  custody.assertOwner();if(closed)throw Error();const count=(name:string)=>req.rawHeaders.filter((_,i)=>i%2===0&&req.rawHeaders[i].toLowerCase()===name).length;
  const supplied=typeof req.headers.authorization==='string'?Buffer.from(req.headers.authorization):Buffer.alloc(0);const expected=Buffer.from('Bearer '+token);
  if(count('authorization')!==1||supplied.length!==expected.length||!timingSafeEqual(supplied,expected)){res.writeHead(401);res.end();return;}
  if(req.method==='GET'&&['/v1/models','/backend-api/codex/models'].includes(req.url??'')){res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({object:'list',data:[{id:selection.model,object:'model'}]}));return;}
  if(req.method==='POST'&&req.url==='/backend-api/codex/preflight'){res.writeHead(204);res.end();return;}
  const requestPath=['/v1/responses','/backend-api/codex/responses'].includes(req.url??'')?'/v1/responses':req.url==='/v1/chat/completions'?'/v1/chat/completions':null;
  if(req.method!=='POST'||!requestPath||count('x-aglit-session-id')!==1||typeof req.headers['x-aglit-session-id']!=='string'){res.writeHead(403);res.end();return;}
  const sessionId=req.headers['x-aglit-session-id'];await authorize(sessionId);const chunks:Buffer[]=[];let size=0;for await(const chunk of req){size+=chunk.length;if(size>1048576){res.writeHead(413);res.end();return;}chunks.push(chunk);}
  const body=Buffer.concat(chunks);if(JSON.parse(body.toString('utf8')).model!==selection.model)throw Error();await authorize(sessionId);
  if(gemini){try{const result=await gemini.dispatch(sessionId,requestPath,body,life.signal);try{const headers:Record<string,string>={};for(const name of ['content-type','cache-control']){const value=result.response.headers.get(name);if(value)headers[name]=value;}res.writeHead(result.response.status,headers);if(result.response.body)await pipeline(Readable.fromWeb(result.response.body as any),res);else res.end();}finally{await result.release();}}finally{body.fill(0);}return;}
  const id=randomUUID();grants.set(id,{ownerId:owner.installationId,sessionId,accountId:selection.accountId,provider:selection.provider as 'codex'|'grok',model:selection.model,expiresAt:Date.now()+240000});
  let prepared:Awaited<ReturnType<LocalInferenceDispatch['prepare']>>|undefined;
  try{prepared=await dispatch.prepare({ownerId:owner.installationId,sessionId,grantId:id,path:requestPath,body});const address=inference!.address();if(!address||typeof address==='string')throw Error();
   const response=await fetch('http://127.0.0.1:'+address.port+requestPath,{method:'POST',headers:{...prepared.headers,'content-type':'application/json'},body:new Uint8Array(prepared.body),signal:AbortSignal.any([prepared.signal,life.signal])});
   const headers:Record<string,string>={};for(const name of ['content-type','cache-control']){const value=response.headers.get(name);if(value)headers[name]=value;}res.writeHead(response.status,headers);if(response.body)await pipeline(Readable.fromWeb(response.body as any),res);else res.end();
  }finally{prepared?.release();dispatch.revoke(id);grants.delete(id);if(accountHome){const updated=custody.read(path.win32.join(accountHome,'auth.json'),65536);try{rotate(updated);}finally{updated.fill(0);}}body.fill(0);}
 })().catch(()=>{if(!res.headersSent)res.writeHead(503);res.end();});});
 const close=async()=>{if(closed)return;closed=true;clearInterval(recheck);dispatch.dispose();grants.clear();signer?.dispose();bridge.closeAllConnections();inference?.closeAllConnections();await gemini?.dispose();await Promise.all((inference?[bridge,inference]:[bridge]).map(server=>new Promise<void>(resolve=>{if(!server.listening)resolve();else server.close(()=>resolve());})));if(accountHome)custody.removeAccountLease(accountHome);};
 let checking=false;const recheck=setInterval(()=>{if(checking||closed||!grants.size)return;checking=true;void(async()=>{custody.assertOwner();for(const [id,grant]of grants){try{if(grant.expiresAt<=Date.now())throw Error();await authorize(grant.sessionId);}catch{dispatch.revoke(id);grants.delete(id);}}})().catch(()=>close()).finally(()=>{checking=false;});},1000);recheck.unref();
 try{for(const server of (inference?[inference,bridge]:[bridge]))await new Promise<void>((resolve,reject)=>{server.once('error',()=>reject(new Error('Windows guest model transport unavailable')));server.listen(0,'127.0.0.1',resolve);});const address=bridge.address();if(!address||typeof address==='string')throw Error();return{environment:{AGLIT_LOCAL_MODEL_PROXY_BASE_URL:'http://127.0.0.1:'+address.port,AGLIT_PROXY_DUMMY_TOKEN:token},close};}catch{await close();throw new Error('Windows guest model transport unavailable');}
}
