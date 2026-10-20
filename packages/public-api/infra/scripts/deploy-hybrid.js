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
async function main(){
  if(process.env.AGLIT_PUBLIC_API_ROTATE_SECRETS!==undefined)throw Error('Credential enrollment and rotation must be completed separately from code CD');
  if(process.argv.length!==2)throw Error('Run pnpm run deploy without additional arguments');
  await verifyReleaseSource(path.resolve(__dirname,'../../../..'));
  const uiSnapshot=snapshotRemoteUi(path.resolve(__dirname,'../../remote-access-dist'));
  loadProductionEnv();
  if(process.env.AGLIT_PUBLIC_API_ROTATE_SECRETS!==undefined)throw Error('Credential enrollment and rotation must be completed separately from code CD');
  const requireAPNs=Boolean(process.env.APNS_KEY_ID||process.env.APNS_TEAM_ID||process.env.APPLE_BUNDLE_ID);
  const publication=await beginPublication({requireAPNs});
  try{
  console.log('DEPLOYMENT: Wrangler');
  // The four canonical uploads retain their existing order and exact bundles.
  for(const config of ['wrangler.toml','wrangler-notification.toml','wrangler-subdomain-proxy.toml','wrangler-third-party-api.toml'])await publication.deploy(config);
  console.log('Existing notification and APNs provider secrets are preserved; local values are not applied by code CD');
  // Keep the original immediate post-upload check as well as the separately
  // retryable verification command's provider/content/auth checks.
  await verifyRemoteUi(uiSnapshot);
  await publication.complete();
  console.log('DEPLOYMENT COMPLETE');
  }finally{publication.close();}
}
main().catch(()=>{
  console.error('Public API deployment is unconfirmed. Private publication evidence is retained; do not replay an unfinished operation.');
  process.exitCode=1;
});
