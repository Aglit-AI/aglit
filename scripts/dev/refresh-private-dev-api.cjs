#!/usr/bin/env node
'use strict';
// Source watching belongs to Wrangler. This compatibility command only checks
// the existing local service; it never publishes a snapshot or restarts auth.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
async function refresh(){
 const root=path.resolve(__dirname,'../..');
 const config=JSON.parse(fs.readFileSync(path.join(os.homedir(),'.aglit-ai/development/private-dev-api/wrangler.json'),'utf8'));
 if(config.name!=='aglit-private-development-api'||config.main!==path.join(root,'packages/public-api/src/worker/public-api-worker.ts')||config.no_bundle!==false)
  throw Error('Reload the original private Dev API launcher once to enable source watching');
 if(!['https://console.aglit.app','https://dev.aglit.ai'].includes(config.vars?.AGLIT_APP_ORIGIN))throw Error('Private Dev API origin required');
 const account=require('./private-dev-account-config.cjs').loadPrivateDevAccountConfig({optional:true});
 const {privateDevHealthHeaders}=require('./private-dev-origins.cjs');
 const response=await fetch('http://127.0.0.1:58887/health',{headers:privateDevHealthHeaders(new URL(config.vars.AGLIT_APP_ORIGIN).hostname,Boolean(account)),signal:AbortSignal.timeout(5000)});
 const health=await response.json();
 if(response.status!==200||health.status!=='healthy'||health.environment!=='development')throw Error('Local source API is not ready');
 console.log('Private Dev API is healthy and watching source; no refresh or deployment required.');
}
module.exports={refresh};if(require.main===module)refresh().catch(error=>{console.error(error.message);process.exitCode=1;});
