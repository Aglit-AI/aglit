#!/usr/bin/env node
'use strict';
// Read-only readiness check for the isolated private Dev stack.
// The Metro origin the iOS Dev client loads (settings.metroOrigin in
// packages/mobile-app/scripts/prepare-development-client.cjs). Kept as a literal so
// this release-packaged script does not pull the mobile build tooling into releases.
const DEV_METRO_ORIGIN = 'https://metro.aglit.app';
async function check(){
 const probes=[
  ['renderer','http://127.0.0.1:58885/remote-access/__aglit_renderer_health',200],
  ['desktop','http://127.0.0.1:58817/health',200],
  ['worker','http://127.0.0.1:58887/health',200],
  ['privateUI','https://dev.aglit.ai/setup/local-employee',200],
  ['metro',new URL('/status',DEV_METRO_ORIGIN).href,200],
  ['anonymousAccessDenied','https://dev.aglit.ai/remote-access/api/workspaces?includeInternal=1',401],
 ];
 const results=await Promise.all(probes.map(async([service,url,expected])=>{
  const start=Date.now();try{const response=await fetch(url,{signal:AbortSignal.timeout(8000)});const body=await response.text();
   let ok=response.status===expected;
   if(service==='privateUI')ok=ok&&body.includes('id="root"')&&
    (body.includes('/remote-access/assets/')||body.includes('/remote-access/src/main.tsx'))&&!body.includes('aglit-development-update');
   if(service==='metro')ok=ok&&body.trim()==='packager-status:running';
   if(service==='renderer'){const health=JSON.parse(body);ok=ok&&
    (health.rendererMode==='hmr'?health.sourceReady===true:health.lastGoodAvailable===true);}
   if(service==='worker'){const health=JSON.parse(body);ok=ok&&health.status==='healthy'&&health.environment==='development';}
   return {service,ok,status:response.status,ms:Date.now()-start};
  }catch(error){return {service,ok:false,error:error.name,ms:Date.now()-start};}
 }));
 console.log(JSON.stringify({ready:results.every(result=>result.ok),checks:results},null,2));
 if(results.some(result=>!result.ok))process.exitCode=1;
 return results;
}
module.exports={check};if(require.main===module)check();
