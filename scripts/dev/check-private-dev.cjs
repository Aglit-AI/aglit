#!/usr/bin/env node
'use strict';
// Read-only readiness check for the isolated private Dev stack.
async function check(){
 const probes=[
  ['renderer','http://127.0.0.1:58885/remote-access/__aglit_renderer_health',200],
  ['desktop','http://127.0.0.1:58817/health',200],
  ['worker','http://127.0.0.1:58887/health',200],
  ['privateUI','https://console.aglit.app/setup/local-employee',200],
  ['metro','https://metro.aglit.app/status',200],
  ['anonymousAccessDenied','https://console.aglit.app/remote-access/api/workspaces?includeInternal=1',401],
 ];
 const results=await Promise.all(probes.map(async([service,url,expected])=>{
  const start=Date.now();try{const response=await fetch(url,{signal:AbortSignal.timeout(8000)});const body=await response.text();
   let ok=response.status===expected;
   if(service==='privateUI')ok=ok&&body.includes('/remote-access/assets/')&&!body.includes('/src/main.tsx')&&!body.includes('aglit-development-update');
   if(service==='metro')ok=ok&&body.trim()==='packager-status:running';
   if(service==='renderer')ok=ok&&JSON.parse(body).lastGoodAvailable===true;
   return {service,ok,status:response.status,ms:Date.now()-start};
  }catch(error){return {service,ok:false,error:error.name,ms:Date.now()-start};}
 }));
 console.log(JSON.stringify({ready:results.every(result=>result.ok),checks:results},null,2));
 if(results.some(result=>!result.ok))process.exitCode=1;
 return results;
}
module.exports={check};if(require.main===module)check();
