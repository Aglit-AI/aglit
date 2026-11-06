#!/usr/bin/env node
'use strict';
// Called only after the package's complete worker build succeeds.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {digest}=require('./runtime.cjs');
async function record(){
 const root=path.resolve(__dirname,'../..');
 const sourceSha=await require('../deploy/verify-public-api-release-source.cjs').verifyReleaseSource(root);
 const files=['public-api/public-api-worker.js','notification/notification-capability-worker.js'];
 const hashes=Object.fromEntries(files.map(name=>[name,digest(path.join(root,'packages/public-api/dist/bundle',name))]));
 const directory=path.join(os.homedir(),'.aglit-ai/pipelines/public-api-staging');fs.mkdirSync(directory,{recursive:true,mode:0o700});
 const receipt=path.join(directory,'worker-build.json');
 fs.writeFileSync(receipt+'.next',JSON.stringify({version:1,sourceSha,files:hashes,at:new Date().toISOString()}),{mode:0o600});fs.renameSync(receipt+'.next',receipt);
 console.log('Recorded staging worker build provenance for '+sourceSha);
}
if(require.main===module)record().catch(error=>{console.error(error.message);process.exitCode=1;});
