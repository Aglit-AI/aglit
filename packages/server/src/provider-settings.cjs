'use strict';
// Public configuration and explicit private binding references; no ambient credentials.
const secretName=value=>typeof value==='string'&&/^AUTH_[A-Z][A-Z0-9_]*$/.test(value);
const clientId=value=>typeof value==='string'&&/^[0-9]+-[a-zA-Z0-9-]+\.apps\.googleusercontent\.com$/.test(value);
function exact(value,keys){return value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).sort().join(',')===keys.slice().sort().join(',');}
function providerSettings(source){
 const vars={},aliases={},providers=[];
 if(source.builtinAuth!==undefined){
  const auth=source.builtinAuth;
  if(!auth||typeof auth!=='object'||Array.isArray(auth)||!Object.keys(auth).length||Object.keys(auth).some(k=>!['google','apple'].includes(k)))throw Error('invalid_server_config');
  if(auth.google){
   const g=auth.google;
   if(!exact(g,['loginWebClientId','loginIosClientId','toolsWebClientId','toolsIosClientId','loginSecretEnv','toolsSecretEnv'])||![g.loginWebClientId,g.loginIosClientId,g.toolsWebClientId,g.toolsIosClientId].every(clientId)||!secretName(g.loginSecretEnv)||!secretName(g.toolsSecretEnv)||g.loginSecretEnv===g.toolsSecretEnv||[g.loginWebClientId,g.loginIosClientId].some(id=>[g.toolsWebClientId,g.toolsIosClientId].includes(id)))throw Error('invalid_server_config');
   Object.assign(vars,{GOOGLE_LOGIN_CLIENT_ID:g.loginWebClientId,GOOGLE_LOGIN_IOS_CLIENT_ID:g.loginIosClientId,GOOGLE_CLIENT_ID:g.toolsWebClientId,GOOGLE_IOS_CLIENT_ID:g.toolsIosClientId});
   aliases.GOOGLE_LOGIN_CLIENT_SECRET=g.loginSecretEnv;aliases.GOOGLE_CLIENT_SECRET=g.toolsSecretEnv;providers.push('google');
  }
  if(auth.apple){
   const a=auth.apple;
   if(!exact(a,['clientId','bundleId','teamId'])||![a.clientId,a.bundleId].every(v=>typeof v==='string'&&/^[A-Za-z0-9][A-Za-z0-9.-]{2,199}$/.test(v))||typeof a.teamId!=='string'||!/^[A-Z0-9]{10}$/.test(a.teamId))throw Error('invalid_server_config');
   Object.assign(vars,{APPLE_CLIENT_ID:a.clientId,APPLE_BUNDLE_ID:a.bundleId,APPLE_TEAM_ID:a.teamId});providers.push('apple');
  }
 }
 if(providers.length)vars.AGLIT_AUTH_BUILTIN_PROVIDERS=providers.join(',');
 if(source.realtime!==undefined){
  const r=source.realtime;
  if(!exact(r,['provider','appId','apiTokenEnv'])||r.provider!=='cloudflare'||typeof r.appId!=='string'||!/^[A-Za-z0-9_-]{1,128}$/.test(r.appId)||!secretName(r.apiTokenEnv))throw Error('invalid_server_config');
  vars.CLOUDFLARE_REALTIME_APP_ID=r.appId;
  aliases.CLOUDFLARE_REALTIME_API_TOKEN=r.apiTokenEnv;
 }
 if(source.push!==undefined){
  const p=source.push;
  if(!p||typeof p!=='object'||Array.isArray(p)||!Object.keys(p).length||Object.keys(p).some(k=>!['apns','fcm'].includes(k)))throw Error('invalid_server_config');
  if(p.apns!==undefined){
  if(!exact(p.apns,['keyId','teamId','bundleId','keyEnv','sandbox']))throw Error('invalid_server_config');
  const a=p.apns;
  if(![a.keyId,a.teamId].every(v=>typeof v==='string'&&/^[A-Z0-9]{10}$/.test(v))||typeof a.bundleId!=='string'||!/^[A-Za-z0-9][A-Za-z0-9.-]{2,199}$/.test(a.bundleId)||!secretName(a.keyEnv)||typeof a.sandbox!=='boolean'||vars.APPLE_BUNDLE_ID&&vars.APPLE_BUNDLE_ID!==a.bundleId)throw Error('invalid_server_config');
  Object.assign(vars,{APNS_KEY_ID:a.keyId,APNS_TEAM_ID:a.teamId,APPLE_BUNDLE_ID:a.bundleId,APNS_USE_SANDBOX:String(a.sandbox)});
  aliases.APNS_KEY=a.keyEnv;
  }
  if(p.fcm!==undefined){
   if(!exact(p.fcm,['serviceAccountEnv'])||!secretName(p.fcm.serviceAccountEnv))throw Error('invalid_server_config');
   aliases.FCM_SERVICE_ACCOUNT_JSON=p.fcm.serviceAccountEnv;
  }
 }
 if(source.billing!==undefined){
  const b=source.billing;
  if(!exact(b,['provider','mode','secretKeyEnv','webhookSecretEnv','proPriceId'])||b.provider!=='stripe'||b.mode!=='test'||!secretName(b.secretKeyEnv)||!secretName(b.webhookSecretEnv)||b.secretKeyEnv===b.webhookSecretEnv||typeof b.proPriceId!=='string'||!/^price_[A-Za-z0-9]+$/.test(b.proPriceId))throw Error('invalid_server_config');
  Object.assign(vars,{AGLIT_BILLING_PROVIDER:'stripe',STRIPE_WEB_PRO_PRICE_ID:b.proPriceId});
  aliases.STRIPE_SECRET_KEY=b.secretKeyEnv;aliases.STRIPE_WEB_SECRET_KEY=b.secretKeyEnv;aliases.STRIPE_WEBHOOK_SECRET=b.webhookSecretEnv;aliases.STRIPE_WEB_WEBHOOK_SECRET=b.webhookSecretEnv;
 }
 return {vars,aliases,secretNames:[...new Set(Object.values(aliases))]};
}
function bindProviderSecrets(settings,secrets){
 const bindings={};for(const [name,reference]of Object.entries(settings.aliases)){if(typeof secrets[reference]!=='string'||!secrets[reference].trim())throw Error('provider_secret_required');bindings[name]=secrets[reference];}
 if(bindings.STRIPE_SECRET_KEY&&(!/^(sk|rk)_test_/.test(bindings.STRIPE_SECRET_KEY)||!/^whsec_/.test(bindings.STRIPE_WEBHOOK_SECRET)))throw Error('invalid_server_config');
 if(bindings.APNS_KEY){
  try{const key=require('node:crypto').createPrivateKey(bindings.APNS_KEY);if(key.asymmetricKeyType!=='ec'||key.asymmetricKeyDetails.namedCurve!=='prime256v1')throw Error();}catch{throw Error('invalid_apns_key');}
 }
 return bindings;
}
module.exports={providerSettings,bindProviderSecrets};
