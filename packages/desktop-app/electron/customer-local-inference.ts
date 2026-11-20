import { grokVoiceAccess } from '@aglit-ai/runtime-api/node/providers/voice-bridge/voice-access';
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { app } from 'electron';
import { modelCredentialEmail } from './model-credential-info';
import { createLiteLLMAccountTransport } from '@aglit-ai/runtime-api/node/providers/litellm-account-transport';
import { mountLocalModelConnection } from '@aglit-ai/runtime-api/node/providers/local-model-connections';
import { codexVoicePlanEligible } from '@aglit-ai/runtime-api/provider/codex-voice';
import { createExpiringCredentialCache } from '@aglit-ai/runtime-api/provider/expiring-credentials';
import { CodexAccountAuthorizationError, readCodexAccountModels } from '../../model-proxy-service/src/codex-account-models';
import { accountModelDefault } from '../../host-setup-shared/src/contracts/account-model-default';
import { customerOAuthUnsupportedProviders } from '../../host-setup-shared/src/contracts/customer-oauth-account';
import { startOAuthProxyLibrary } from '../../model-proxy-service/src/oauth-proxy-library';
import { collectCodexCustomToolNames, sanitizeCodexResponsesBody, wrapUpstreamResponseForCodexMcp } from '../../model-proxy-service/src/sanitize-codex-responses';
import { acquireCustomerCodexSession, type CustomerCodexSession } from './customer-codex-session';
import type { CustomerGrokSession } from './customer-grok-session';
import { nativeInferenceBinding } from './native-inference-binding';
import { getVenvPythonPath } from '../api/src/utils/python-env';
import { ensureModelPythonRuntime } from '../api/src/utils/model-python-runtime';

/** The enrolled guest transport admits callers. Inference uses the shared SDK
 * directly, without a second HTTP listener, RSA identity or model-grant layer. */
export async function createCustomerLocalInference(deps: {
  ownerId:string;accountId:string;model:string;provider:'codex'|'grok'|'muse'|'antigravity'|'claude';
  codexCliPath:string;oauthLibraryPath?:string;assertOwner():Promise<unknown>;isManagedHost():boolean;
  credential():Buffer;rotateCredential(bytes:Buffer):void;
  codexSession?:CustomerCodexSession;grokSession?:CustomerGrokSession;credentialLocation?:string;
  authorizeGuestSession(sessionId:string):Promise<{ownerId:string;sessionId:string}>;
}) {
  const unavailable=()=>Error('Customer inference unavailable');
  await deps.assertOwner();
  if(process.platform!=='darwin'||!app.isReady()||!deps.ownerId||!deps.accountId||!deps.model||deps.isManagedHost()||
    !['codex','grok','muse','antigravity','claude'].includes(deps.provider)||customerOAuthUnsupportedProviders.some(provider=>provider===deps.provider)||!deps.authorizeGuestSession)throw unavailable();
  const lifetime=new AbortController();let closed=false,unmount:(()=>void)|undefined;
  const live=async()=>{lifetime.signal.throwIfAborted();await deps.assertOwner();lifetime.signal.throwIfAborted()};
  const root=path.join(app.getPath('userData'),'native-model-inference');
  if(!fs.existsSync(root))fs.mkdirSync(root,{mode:0o700});
  const directory=fs.lstatSync(root);
  if(!directory.isDirectory()||directory.isSymbolicLink()||directory.uid!==process.getuid?.()||(directory.mode&0o077)||fs.realpathSync(root)!==root)throw unavailable();
  let library:Pick<Awaited<ReturnType<typeof startOAuthProxyLibrary>>,'models'|'persistRefresh'|'readInferenceCredential'|'refreshCredential'|'close'>|undefined;
  let codexSession=deps.codexSession,ownsCodexSession=false;
  const ownerSessions=new Set<string>(),active=new Set<AbortController>();
  let sdk:ReturnType<typeof createLiteLLMAccountTransport>|undefined;
  const credentials=createExpiringCredentialCache<ReturnType<typeof nativeInferenceBinding>>();
  const dispose=async()=>{if(closed)return;closed=true;lifetime.abort();credentials.clear();unmount?.();sdk?.close();ownerSessions.clear();for(const request of active)request.abort();
    try{if(!deps.grokSession)await library?.close()}finally{if(ownsCodexSession)await codexSession?.close()}};
  try{
    const credential=deps.credential();let usesLibrary=false;
    try{usesLibrary=JSON.parse(credential.toString('utf8'))?.kind==='aglit-oauth-library-credential-v1';
      if(deps.codexSession&&(deps.provider!=='codex'||usesLibrary)||deps.grokSession&&(deps.provider!=='grok'||!usesLibrary))throw unavailable();
      if(deps.grokSession){await deps.grokSession.assertCurrent();library=deps.grokSession;}
      else if(usesLibrary)library=await startOAuthProxyLibrary({provider:deps.provider,executable:deps.oauthLibraryPath??path.join(process.resourcesPath,'cli-proxy-api/cli-proxy-api'),
        profileRoot:root,credential,signal:lifetime.signal,assertOwner:live,persistCredential:async bytes=>{await live();deps.rotateCredential(bytes)}});
    }finally{credential.fill(0)}
    if(deps.provider==='codex'&&!usesLibrary&&!codexSession){
      const home=path.join(root,'codex-'+createHash('sha256').update(JSON.stringify([deps.ownerId,deps.accountId])).digest('hex'));
      if(!fs.existsSync(home))fs.mkdirSync(home,{mode:0o700});
      codexSession=await acquireCustomerCodexSession({home,legacyRoots:['protected-local-inference','protected-local-inference-source-development'].map(name=>path.join(app.getPath('userData'),name)),
        binding:JSON.stringify([deps.ownerId,deps.accountId]),assertOwner:live,credential:deps.credential,rotateCredential:deps.rotateCredential});ownsCodexSession=true;
    }
    let admittedModels:{id:string;name:string}[]=[];
    const credentialBytes = async (): Promise<Buffer> => {
      await live();
      if (!library) return codexSession ? codexSession.credential() : deps.credential();
      const bytes = await library.readInferenceCredential();
      try {
        const { expiresAt } = nativeInferenceBinding(deps, bytes, []);
        if ((expiresAt ?? Infinity) > Date.now() + 60_000) return bytes;
      } catch (error) {
        bytes.fill(0);
        throw error;
      }
      bytes.fill(0);
      await library.refreshCredential();
      await live();
      const renewed = await library.readInferenceCredential();
      try {
        if ((nativeInferenceBinding(deps, renewed, []).expiresAt ?? Infinity) <= Date.now() + 60_000)
          throw unavailable();
        return renewed;
      } catch (error) {
        renewed.fill(0);
        throw error;
      }
    };
    const binding=async(models=admittedModels)=>{const cached=await credentials.read('account',async()=>{const bytes=await credentialBytes();try{const value=nativeInferenceBinding(deps,bytes,admittedModels);
      // Opaque keys get a bounded lease longer than the cache's renewal skew.
      return {value,expiresAt:value.expiresAt??Date.now()+120000}}finally{bytes.fill(0)}});
      return {...cached,models:models.map(model=>({id:model.id,gatewayModel:model.id}))};};
    const catalog=async():Promise<{models:{id:string;name:string}[];defaultModel:string|null}>=>{
      await live();
      if(library){
        const credential = await credentialBytes();
        credential.fill(0);
        const view=await library.models();
        await live();
        return view.status==='connected'?{models:view.models,defaultModel:view.defaultModel??accountModelDefault(deps.provider,view.models)}:{models:[],defaultModel:null};
      }
      if(deps.provider!=='codex')return {models:[{id:deps.model,name:deps.model}],defaultModel:deps.model};
      for(let attempt=0;;attempt++){
        const bytes=await credentialBytes();try{const view=await readCodexAccountModels(bytes,lifetime.signal,live);await live();return view}
        catch(error){if(attempt||!codexSession||!(error instanceof CodexAccountAuthorizationError)||!await codexSession.refresh())throw error}finally{bytes.fill(0)}
      }
    };
    if(deps.provider!=='antigravity')sdk=createLiteLLMAccountTransport({ownerId:deps.ownerId,accountId:deps.accountId,
      provider:({codex:'codex',grok:'xai',claude:'anthropic',muse:'meta'} as const)[deps.provider],python:getVenvPythonPath('litellm'),prepare:ensureModelPythonRuntime,signal:lifetime.signal,assertOwner:live,
      readBinding:()=>binding()});
    else throw unavailable();
    const models=async()=>admittedModels=(await catalog()).models;
    const endpoint={catalog,models,persistRefresh:async()=>{await live();if(library)await library.persistRefresh();else await codexSession?.assertCurrent()},dispose,
      async dispatch(sessionId:string,requestPath:'/v1/responses'|'/v1/chat/completions',body:Buffer,signal?:AbortSignal){
        if(!['/v1/responses','/v1/chat/completions'].includes(requestPath)||requestPath==='/v1/chat/completions'&&!sdk||!Buffer.isBuffer(body)||!body.length||body.length>1048576||signal?.aborted)throw unavailable();
        body=Buffer.from(body);await live();
        const authorize=async()=>{await live();if(!ownerSessions.has(sessionId)){const owner=await deps.authorizeGuestSession(sessionId);if(owner.ownerId!==deps.ownerId||owner.sessionId!==sessionId)throw unavailable()}await live()};
        await authorize();let requestModel:unknown;try{requestModel=JSON.parse(body.toString('utf8')).model}catch{}
        if(typeof requestModel!=='string'||!(await models()).some(model=>model.id===requestModel))throw unavailable();
        const request=new AbortController();active.add(request);
        const abort=()=>request.abort();lifetime.signal.addEventListener('abort',abort,{once:true});signal?.addEventListener('abort',abort,{once:true});
        if(signal?.aborted||lifetime.signal.aborted)abort();
        let checking=false;
        const deadline=setTimeout(abort,240000),revocation=setInterval(()=>{if(!checking&&!request.signal.aborted){checking=true;void authorize().catch(abort).finally(()=>{checking=false})}},1000);
        let result:{response:Response;release():Promise<void>}|undefined,released=false;
        const release=async()=>{if(released)return;released=true;request.abort();clearTimeout(deadline);clearInterval(revocation);active.delete(request);
          lifetime.signal.removeEventListener('abort',abort);signal?.removeEventListener('abort',abort);await result?.release()};
        try{
          const responses=requestPath==='/v1/responses',protocol=responses?'responses':'chat-completions';
          const customNames=responses?collectCodexCustomToolNames(body):undefined,sanitized=responses?sanitizeCodexResponsesBody(body).body:body;
          await authorize();result=await sdk!.dispatch(sanitized,request.signal,protocol);
          if(result.response.status===401||result.response.status===403)credentials.clear();
          if (result.response.status === 401 && (codexSession || library)) {
            await authorize();
            const refreshed = library
              ? await library.refreshCredential().then(() => true, () => false)
              : await codexSession!.refresh();
            if (refreshed) {
              await result.release();
              await authorize();
              result = await sdk!.dispatch(sanitized, request.signal, protocol);
            }
          }
          await authorize();return {response:responses?wrapUpstreamResponseForCodexMcp(result.response,customNames):result.response,release};
        }catch(error){await release().catch(()=>undefined);throw error}
      }};
    const connectionId='local:'+deps.provider+':'+deps.accountId;
    unmount=mountLocalModelConnection(deps.ownerId,connectionId,async(codexModel)=>{
      await live();
      const exactModel = deps.provider === 'codex' && !usesLibrary ? codexModel : undefined;
      const view = exactModel ? {models:[{id:exactModel,name:exactModel}]} : await catalog();
      if (!exactModel) admittedModels=view.models;
      const bytes=await credentialBytes();let revision:string,expiresAt:number|undefined;let nativeVoice=false;let email:string|null=null;let accountKey:string|undefined;
      try{const auth=JSON.parse(bytes.toString('utf8'));email=modelCredentialEmail(auth);accountKey=require('@aglit-ai/runtime-api/provider/model-account-identity').modelAccountKey(deps.ownerId,deps.provider,auth);revision=createHash('sha256').update(bytes).digest('hex');if(sdk)expiresAt=nativeInferenceBinding(deps,bytes,view.models).expiresAt;
        if(deps.provider==='codex')try{const auth=JSON.parse(bytes.toString('utf8'));
          if(!auth.OPENAI_API_KEY&&auth.tokens?.access_token){
            const claims=JSON.parse(Buffer.from(auth.tokens.access_token.split('.')[1],'base64url').toString('utf8'));
            let plan=claims?.['https://api.openai.com/auth']?.chatgpt_plan_type;
            if(plan==null&&auth.tokens.id_token){const idClaims=JSON.parse(Buffer.from(auth.tokens.id_token.split('.')[1],'base64url').toString('utf8'));plan=idClaims?.['https://api.openai.com/auth']?.chatgpt_plan_type;}
            nativeVoice=codexVoicePlanEligible(plan);
          }
        }catch{/* Unknown token capabilities do not advertise voice. */}
        if(deps.provider==='grok'&&sdk)nativeVoice=await grokVoiceAccess(nativeInferenceBinding(deps,bytes,view.models),revision);
      }finally{bytes.fill(0)}
      return {account_key:accountKey,credentialInfo:{email,location:deps.credentialLocation??path.join(app.getPath('userData'),'protected-local-accounts','accounts',createHash('sha256').update(deps.ownerId).digest('hex'),deps.accountId+'.json')},id:connectionId,name:deps.provider+' account',kind:'local',available:view.models.length>0&&(expiresAt??Infinity)>Date.now(),accountRevision:revision,expiresAt,native_voice:nativeVoice,
        models:view.models.map(model=>({...model,provider:deps.provider})),async readCredential(model){await live();const current=await binding(view.models);if(!current.models.some(value=>value.id===model))throw unavailable();return current},async dispatch(request,signal){await live();const sessionId=randomUUID();ownerSessions.add(sessionId);
          try{const result=await endpoint.dispatch(sessionId,'/v1/responses',Buffer.from(JSON.stringify(request)),signal);return {response:result.response,release:async()=>{try{await result.release()}finally{ownerSessions.delete(sessionId)}}}}
          catch(error){ownerSessions.delete(sessionId);throw error}}};
    },lifetime.signal);
    return endpoint;
  }catch(error){await dispose();throw error}
}
