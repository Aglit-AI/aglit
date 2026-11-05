'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const proof=require('./production-evidence.cjs');
test('production probes require authenticated device discovery and metadata-free retired cloud publication',async()=>{
 const original=global.fetch,seen=[];let catalogStatus=401,runnerStatus=410,extra=false;
 global.fetch=async(url,options)=>{
  seen.push({url,authorization:options.headers.Authorization});
  const headers={'Content-Type':'application/json','Cache-Control':'no-store'};
  if(url==='https://console.aglit.ai/health')return new Response(JSON.stringify({status:'healthy'}),{status:200,headers});
  if(url==='https://3p-api.aglit.ai/health')return new Response(JSON.stringify({worker:'3PAPIWorker'}),{status:200,headers});
  if(url==='https://console.aglit.ai/users/me/remote-pipeline-devices')return new Response(JSON.stringify({error:'Unauthorized'}),{status:catalogStatus,headers});
  if(url==='https://console.aglit.ai/api/team/access')return new Response(JSON.stringify({error:'Unauthorized'}),{status:401,headers});
  assert.equal(url,'https://pipelines.aglit.ai/api/pipeline/runner');
  return new Response(JSON.stringify({error:'cloud_pipeline_retired',message:'Pipelines are stored and controlled on your computers. Use Remote Access.',...(extra?{runs:[]}: {})}),{status:runnerStatus,headers});
 };
 try{
  const probes=await proof.publicChecks({uiAssets:[]},AbortSignal.timeout(5000));
  assert.equal(probes.find(row=>row.id==='pipeline-auth').status,401);
  assert.deepEqual(probes.filter(row=>row.id.startsWith('pipeline-publication')).map(row=>row.status),[410,410]);
  assert.deepEqual(seen.filter(row=>row.url.endsWith('/runner')).map(row=>row.authorization),[undefined,'Bearer invalid-publication-proof']);
  catalogStatus=200;await assert.rejects(proof.publicChecks({uiAssets:[]},AbortSignal.timeout(5000)));
  catalogStatus=401;runnerStatus=404;await assert.rejects(proof.publicChecks({uiAssets:[]},AbortSignal.timeout(5000)));
  runnerStatus=410;extra=true;await assert.rejects(proof.publicChecks({uiAssets:[]},AbortSignal.timeout(5000)));
 }finally{global.fetch=original;}
});
