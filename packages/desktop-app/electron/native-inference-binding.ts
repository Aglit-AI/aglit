import type { LiteLLMAccountBinding } from '@aglit-ai/runtime-api/node/providers/litellm-account-transport';
import { parseOAuthProxyCredential, type OAuthProxyProvider } from '../../model-proxy-service/src/oauth-proxy-library';
import { projectMuseSdkCredential } from '../../model-proxy-service/src/muse-device-authorization';

/** Shape projection only; the caller must admit original native custody. */
export function nativeInferenceBinding(scope:{ownerId:string;accountId:string;provider:OAuthProxyProvider},bytes:Buffer,models:readonly {id:string}[]):LiteLLMAccountBinding&{expiresAt?:number} {
  if(!Buffer.isBuffer(bytes)||!bytes.length||bytes.length>1048576)throw Error('Native inference credential unavailable');
  const value=JSON.parse(bytes.toString('utf8'));
  let provider:string,baseUrl:string,apiKey:string,upstreamAccountId:string|undefined,credentialKind:'grok-cli-oauth'|undefined;
  if(value?.kind==='aglit-oauth-library-credential-v1'){
    const {auth}=parseOAuthProxyCredential(bytes,scope.provider);
    if(scope.provider==='muse'){provider='meta';({baseUrl,apiKey}=projectMuseSdkCredential(bytes));}
    else{
      apiKey=auth.access_token as string;
      if(scope.provider==='grok'){provider='xai';baseUrl='https://cli-chat-proxy.grok.com/v1';credentialKind='grok-cli-oauth';}
      else if(scope.provider==='claude'){provider='anthropic';baseUrl='https://api.anthropic.com';}
      else if(scope.provider==='codex'){provider='codex';baseUrl='https://chatgpt.com/backend-api/codex';upstreamAccountId=auth.account_id as string;}
      else throw Error('Provider requires its native protocol adapter');
    }
  }else if(scope.provider==='codex'&&value.auth_mode==='chatgpt'&&!value.OPENAI_API_KEY){
    provider='codex';baseUrl='https://chatgpt.com/backend-api/codex';apiKey=value.tokens?.access_token;upstreamAccountId=value.tokens?.account_id;
  }else if(scope.provider==='grok'){
    const records=Object.values(value??{}).filter((v:any)=>v&&typeof v==='object'&&typeof v.key==='string'&&v.oidc_issuer==='https://auth.x.ai') as {key:string}[];
    if(records.length!==1)throw Error('Original Grok CLI account required');
    provider='xai';baseUrl='https://cli-chat-proxy.grok.com/v1';apiKey=records[0].key;credentialKind='grok-cli-oauth';
  }else throw Error('Native inference credential unavailable');
  if(typeof apiKey!=='string'||!apiKey||apiKey.length>65536||/[\x00-\x20\x7f]/.test(apiKey))throw Error('Native inference credential unavailable');
  let expiresAt:number|undefined;
  try{const claims=JSON.parse(Buffer.from(apiKey.split('.')[1],'base64url').toString('utf8'));if(typeof claims.exp==='number'&&Number.isFinite(claims.exp))expiresAt=claims.exp*1000}catch{}
  const vendorExpiry=value.kind==='aglit-oauth-library-credential-v1'&&typeof value.auth?.expired==='string'?Date.parse(value.auth.expired):NaN;
  if(Number.isFinite(vendorExpiry))expiresAt=Math.min(expiresAt??Infinity,vendorExpiry);
  return {...scope,provider,baseUrl,apiKey,upstreamAccountId,credentialKind,expiresAt,models:models.map(model=>({id:model.id,gatewayModel:model.id}))};
}
