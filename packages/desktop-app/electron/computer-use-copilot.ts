import { app, safeStorage } from 'electron';
import { randomUUID } from 'node:crypto';
import type { FileStorageManager } from '../api/src/services/core/file-storage-manager';
import { currentModelOwner } from '../api/src/services/provider/user-model-connections';
import { mountLocalModelConnection } from '@aglit-ai/runtime-api/node/providers/local-model-connections';
import { beginNativeCopilotDeviceLogin, parseCopilotOAuthCredential } from './native-copilot-oauth';
import { createNativeCopilotModelConnection } from './native-copilot-account';
import { getVenvPythonPath } from '../api/src/utils/python-env';

type View={phase:'waiting'|'connected'|'failed';attempt_id?:string;user_code?:string;verification_uri?:string;expires_at?:string;connection_id?:string};
type State={ownerId:string;sessionId:string;lifetime:AbortController;view:View;login?:Awaited<ReturnType<typeof beginNativeCopilotDeviceLogin>>;
  connection?:ReturnType<typeof createNativeCopilotModelConnection>;unmount?:()=>void;starting?:Promise<View>};
const states=new Map<string,State>();
const unavailable=()=>Error('Copilot connection unavailable');

async function context(storage:FileStorageManager){
  if(!app.isReady())throw unavailable();
  const nativeOwner=async()=>{const owner=await currentModelOwner(storage);
    const registered=await storage.get<{userId:string}>('computer-use','registration-owner');
    if(registered&&registered.userId!==owner.ownerId)throw unavailable();return owner};
  const owner=await nativeOwner(),key=storage.userDataPath;
  let state=states.get(key);
  if(state&&(state.ownerId!==owner.ownerId||state.sessionId!==owner.sessionId)){
    state.lifetime.abort();state.login?.cancel();state.unmount?.();state.connection?.close();states.delete(key);state=undefined;
  }
  if(!state){state={ownerId:owner.ownerId,sessionId:owner.sessionId,lifetime:new AbortController(),view:{phase:'failed'}};states.set(key,state)}
  const held=state;
  const assertOwner=async()=>{held.lifetime.signal.throwIfAborted();const current=await nativeOwner();
    if(current.ownerId!==held.ownerId||current.sessionId!==held.sessionId)throw unavailable();held.lifetime.signal.throwIfAborted()};
  const storageKey='copilot:'+held.ownerId;
  const read=async()=>{await assertOwner();
    const stored=await storage.get<{kind:string;ciphertext:string}>('native-model-credentials',storageKey);
    if(!stored||stored.kind!=='aglit-native-model-credential-v1'||typeof stored.ciphertext!=='string'||stored.ciphertext.length>150000||!safeStorage.isEncryptionAvailable()||process.platform==='linux'&&safeStorage.getSelectedStorageBackend?.()==='basic_text')throw unavailable();
    const bytes=Buffer.from(safeStorage.decryptString(Buffer.from(stored.ciphertext,'base64')));
    try{await assertOwner();return parseCopilotOAuthCredential(bytes,held.ownerId)}finally{bytes.fill(0)}
  };
  const activate=async()=>{await assertOwner();const identity=await read();
    const assertAccount=async()=>{await assertOwner();if((await read()).githubUserId!==identity.githubUserId)throw unavailable()};
    const connection=createNativeCopilotModelConnection({ownerId:held.ownerId,sessionId:held.sessionId,accountId:identity.githubUserId,
      name:'GitHub Copilot ('+identity.login+')',signal:held.lifetime.signal,python:getVenvPythonPath('litellm'),
      assertOwner:assertAccount,readGitHubToken:async()=>{const credential=await read();if(credential.githubUserId!==identity.githubUserId)throw unavailable();return credential.accessToken}});
    try{const snapshot=await connection.read();await assertAccount();
      held.unmount?.();held.connection?.close();held.connection=connection;
      held.unmount=mountLocalModelConnection(held.ownerId,snapshot.id,async()=>{
        try{return await connection.read()}
        catch{await assertAccount();return {id:snapshot.id,name:snapshot.name,kind:'local' as const,available:false,models:[],dispatch:async()=>{throw unavailable()}}}
      },held.lifetime.signal);
      held.view={phase:'connected',connection_id:snapshot.id};return held.view;
    }catch(error){connection.close();throw error}
  };
  return {state:held,assertOwner,activate,async hasStoredCredential(){await assertOwner();return Boolean(await storage.get('native-model-credentials',storageKey))},async persistCredential(bytes:Buffer){
    await assertOwner();parseCopilotOAuthCredential(bytes,held.ownerId);
    if(!safeStorage.isEncryptionAvailable()||process.platform==='linux'&&safeStorage.getSelectedStorageBackend?.()==='basic_text')throw unavailable();
    const encrypted=safeStorage.encryptString(bytes.toString('utf8'));
    try{await assertOwner();await storage.put('native-model-credentials',storageKey,{kind:'aglit-native-model-credential-v1',ciphertext:encrypted.toString('base64')});await assertOwner()}
    finally{encrypted.fill(0)}
  }};
}

/** Foreground native control only. Passive discovery never starts OAuth or
 * imports a CLI credential. Aglit retains its own OS-encrypted credential. */
export async function loginComputerUseCopilot(storage:FileStorageManager,reauthenticate=false):Promise<View>{
  const ctx=await context(storage),state=ctx.state;
  return state.starting??=(async()=>{
  if(state.view.phase==='waiting')return {...state.view};
  if(!reauthenticate&&state.view.phase==='connected'&&state.connection){await state.connection.read();return {...state.view}}
  if(!reauthenticate&&await ctx.hasStoredCredential())return ctx.activate();
  const attemptId=randomUUID();
  const login=await beginNativeCopilotDeviceLogin({ownerId:state.ownerId,signal:state.lifetime.signal,assertOwner:ctx.assertOwner,persistCredential:ctx.persistCredential});
  state.login=login;state.view={phase:'waiting',attempt_id:attemptId,user_code:login.userCode,verification_uri:login.verificationUri,expires_at:new Date(login.expiresAt).toISOString()};
  void login.complete().then(async()=>{state.view={...await ctx.activate(),attempt_id:attemptId}}).catch(()=>{state.view={phase:'failed',attempt_id:attemptId}}).finally(()=>{state.login=undefined});
  return {...state.view};
  })().finally(()=>{state.starting=undefined});
}

export async function computerUseCopilotLoginState(storage:FileStorageManager,attemptId:string):Promise<View>{
  const {state,assertOwner}=await context(storage);await assertOwner();
  if(!/^[a-f0-9-]{36}$/.test(attemptId)||state.view.attempt_id!==attemptId)throw unavailable();
  return {...state.view};
}

export async function restoreComputerUseCopilot(storage:FileStorageManager):Promise<void>{
  const ctx=await context(storage);await ctx.assertOwner();if(ctx.state.view.phase!=='connected')await ctx.activate();
}
