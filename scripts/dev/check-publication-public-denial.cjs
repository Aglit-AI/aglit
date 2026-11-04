#!/usr/bin/env node
'use strict';
// Exercise the real publicChecks; only its preexisting GET probes are doubled.
// --live additionally sends the two new fixed unauthenticated POST probes.
const assert=require('node:assert/strict'),evidence=require('../../packages/public-api/infra/scripts/production-evidence.cjs');
if(process.argv.length>3||process.argv[2]&&process.argv[2]!=='--live')throw Error('Closed probe options required');
const live=process.argv[2]==='--live',original=global.fetch,endpoint='https://pipelines.aglit.ai/api/pipeline/runner',calls=[];
const expected={status:404,headers:{'content-type':'application/json','cache-control':'private, no-store'},body:{error:'Not found'}};
let change=null;
global.fetch=async(url,options)=>{
 if(url===endpoint){
  assert.equal(options.method,'POST');assert.equal(options.redirect,'error');assert.equal(options.credentials,'omit');assert.equal(options.cache,'no-store');assert.deepEqual(JSON.parse(options.body),{action:'package-publication-ready'});
  assert.ok(!options.headers.Authorization||options.headers.Authorization==='Bearer invalid-publication-proof');calls.push({url,method:options.method,bearer:!!options.headers.Authorization});
  if(live)return original(url,options);
  const x={...expected,...change};return new Response(typeof x.body==='string'?x.body:JSON.stringify(x.body),{status:x.status,headers:x.headers});
 }
 assert.equal(options.method,'GET');
 if(url==='https://console.aglit.ai/health')return Response.json({status:'healthy'});
 if(url==='https://3p-api.aglit.ai/health')return Response.json({worker:'3PAPIWorker'});
 assert.ok(['https://pipelines.aglit.ai/api/pipeline/package-cd','https://console.aglit.ai/api/team/access'].includes(url));return Response.json({error:'Human authentication required'},{status:401,headers:{'cache-control':'private, no-store'}});
};
(async()=>{try{
 const probes=await evidence.publicChecks({uiAssets:[]},AbortSignal.timeout(30000));assert.deepEqual(probes.slice(-2),[{id:'pipeline-publication-auth',status:404},{id:'pipeline-publication-wrong-bearer',status:404}]);assert.equal(calls.length,2);
 if(!live){for(const invalid of [{status:200,body:{ready:true}},{status:401},{body:{error:'Not found',binding:{}}},{body:{error:'Wrong message'}},{headers:{'content-type':'application/json'}},{headers:{'content-type':'text/html','cache-control':'no-store'},body:'<html>denied</html>'},{body:'x'.repeat(1025)}]){change=invalid;await assert.rejects(()=>evidence.publicChecks({uiAssets:[]},AbortSignal.timeout(30000)));}}
 console.log(JSON.stringify({kind:'publication-public-denial-validation',livePostProbes:live?2:0,localNegativeCases:live?0:7,metadataFreeDenial:true,publicationClaimed:false,otherExistingProbesDoubled:true}));
}finally{global.fetch=original;}})().catch(error=>{console.error(error);process.exitCode=1;});
