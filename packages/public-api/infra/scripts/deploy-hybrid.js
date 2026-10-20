#!/usr/bin/env node
'use strict';
const path=require('node:path'),fs=require('node:fs');
const {snapshotRemoteUi,verifyRemoteUi}=require('./verify-remote-ui.cjs');
const {verifyReleaseSource}=require('../../../../scripts/deploy/verify-public-api-release-source.cjs');
const {beginPublication}=require('./production-receipt.cjs');
const {read}=require('./production-evidence.cjs');

function loadEnvFile(name){
  const file=path.resolve(__dirname,'../..',name);if(!fs.existsSync(file))return false;
  for(const line of read(file,262144).toString('utf8').split(/\r?\n/)){
    const trimmed=line.trim();if(!trimmed||trimmed.startsWith('#'))continue;
    const index=trimmed.indexOf('=');if(index===-1)continue;
    const key=trimmed.slice(0,index).trim();if(!key||process.env[key])continue;
    process.env[key]=trimmed.slice(index+1).trim().replace(/^['"]|['"]$/g,'');
  }
  return true;
}
function loadProductionEnv(){
  if(loadEnvFile('.env.production'))console.log('Loaded environment from .env.production');
  else if(loadEnvFile('.env.local'))console.log('Loaded environment from .env.local (deprecated, rename to .env.production)');
}
function configuredAPNsSecrets(){
  if(!process.env.APNS_KEY_ID||!process.env.APNS_TEAM_ID||!process.env.APPLE_BUNDLE_ID){console.log('APNs not configured; preserving existing secrets');return [];}
  // Reject unexpected path selectors before reading the existing key. Values
  // remain private stdin; only fixed secret names and returned UUIDs are saved.
  if(!/^[A-Za-z0-9]{1,64}$/.test(process.env.APNS_KEY_ID))throw Error('Configured APNs key identity is invalid');
  const file=path.resolve(__dirname,'../../secrets','AuthKey_'+process.env.APNS_KEY_ID+'.p8');
  if(!fs.existsSync(file)){console.log('APNs key file unavailable; preserving existing secrets');return [];}
  const key=read(file,65536).toString('utf8');
  return [['APNS_KEY',key],['APNS_KEY_ID',process.env.APNS_KEY_ID],['APNS_TEAM_ID',process.env.APNS_TEAM_ID],['APPLE_BUNDLE_ID',process.env.APPLE_BUNDLE_ID],['APNS_USE_SANDBOX',process.env.APNS_USE_SANDBOX||'false']];
}
async function main(){
  if(process.argv.length!==2)throw Error('Run pnpm run deploy without additional arguments');
  await verifyReleaseSource(path.resolve(__dirname,'../../../..'));
  const uiSnapshot=snapshotRemoteUi(path.resolve(__dirname,'../../remote-access-dist'));
  loadProductionEnv();
  const notificationIdentity=process.env.AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY?.trim(),apns=configuredAPNsSecrets();
  for(const value of [...apns.map(([,value])=>value),...(notificationIdentity?[notificationIdentity]:[])])if(typeof value!=='string'||!value||Buffer.byteLength(value)>65536||value.includes('\0'))throw Error('Configured existing secret input is invalid');
  const publication=await beginPublication();
  try{
  console.log('DEPLOYMENT: Wrangler');
  // The four canonical uploads retain their existing order and exact bundles.
  for(const config of ['wrangler.toml','wrangler-notification.toml','wrangler-subdomain-proxy.toml','wrangler-third-party-api.toml'])await publication.deploy(config);
  if(notificationIdentity)await publication.putSecret('wrangler-notification.toml','AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY',notificationIdentity);
  else console.log('Notification worker identity secret remains managed by Cloudflare');
  // Keep the original immediate post-upload check as well as the separately
  // retryable verification command's provider/content/auth checks.
  await verifyRemoteUi(uiSnapshot);
  for(const [name,value]of apns)await publication.putSecret('wrangler.toml',name,value);
  await publication.complete();
  console.log('DEPLOYMENT COMPLETE');
  }finally{publication.close();}
}
main().catch(()=>{
  console.error('Public API deployment is unconfirmed. Private publication evidence is retained; do not replay an unfinished operation.');
  process.exitCode=1;
});
