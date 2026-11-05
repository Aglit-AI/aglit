'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto'),http=require('node:http'),Module=require('node:module');
const {DatabaseSync}=require('node:sqlite');
const proof=require('./production-evidence.cjs'),files=require('../../../../scripts/deploy/package-receipt-files.cjs');
const filename=path.join(__dirname,'production-receipt.cjs'),sourceCode=fs.readFileSync(filename,'utf8');
const hash=files.hash,id=crypto.randomUUID(),source='a'.repeat(40),owner={host:'fixture',uid:process.getuid()};
function fixture(){
 const root=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'public-unhealthy-'));fs.chmodSync(root,0o700);
 const store=path.join(root,'.deploy-state/public-api-production'),capsule=path.join(store,id);fs.mkdirSync(capsule,{recursive:true,mode:0o700});
 const dbfile=path.join(store,'publication-lock.sqlite');const db=new DatabaseSync(dbfile);db.exec('CREATE TABLE publication_lease(id INTEGER PRIMARY KEY); INSERT INTO publication_lease VALUES(1)');db.close();fs.chmodSync(dbfile,0o600);
 const now=Date.now()-5000,write=(name,value)=>{const bytes=Buffer.from(JSON.stringify(value)+'\n');fs.writeFileSync(path.join(capsule,name),bytes,{mode:0o600});return hash(bytes);};
 const before=proof.bindings.map((b,i)=>({name:b.name,deploymentId:crypto.randomUUID(),versionId:crypto.randomUUID(),secretBindings:i<2?[{name:'AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY',type:'secret_text'},...(i===0?[{name:'GOOGLE_LOGIN_CLIENT_SECRET',type:'secret_text'}]:[])]:[]}));
 const after=before.map(b=>({...b,deploymentId:crypto.randomUUID(),versionId:crypto.randomUUID(),createdAt:new Date(now+1000).toISOString(),versionCreatedAt:new Date(now+1000).toISOString()}));
 const snapshot={sourceCommit:source,directory:root,owner,workers:proof.bindings.map(b=>({...b,variableNames:[]})),uiAssets:[{asset:'assets/fixture.js',size:2,sha256:hash('ok')}]};
 const intentSha256=write('intent.json',{kind:'aglit-public-api-production-intent-v1',id,startedAt:now,snapshot,before,requireAPNs:false,previousSelectionSha256:null});
 for(let i=0;i<4;i++){
  const b=snapshot.workers[i],stem='step-0'+(i+1),startedAt=now+500;
  const intent=write(stem+'.intent.json',{kind:'aglit-public-api-production-step-v1',id,number:i+1,config:b.config,sourceCommit:source,startedAt,before:before[i]});
  const rows=[{type:'wrangler-session',version:1,wrangler_version:'4.113.0',command_line_args:['deploy',b.bundle.replace('packages/public-api/',''),'--no-bundle','--config',b.config]}, {type:'deploy',version:1,worker_name:b.name,timestamp:new Date(now+1500).toISOString(),version_id:after[i].versionId,worker_name_overridden:false}];
  const output=Buffer.from(rows.map(x=>JSON.stringify(x)).join('\n')+'\n');fs.writeFileSync(path.join(capsule,stem+'.ndjson'),output,{mode:0o600});fs.writeFileSync(path.join(capsule,stem+'.log'),'fixture log\n',{mode:0o600});
  write(stem+'.result.json',{kind:'aglit-public-api-production-result-v1',id,number:i+1,intentSha256:intent,finishedAt:now+2000,versionId:after[i].versionId,after:after[i],outputSha256:hash(output)});
 }
 fs.writeFileSync(path.join(store,'selected.json'),JSON.stringify({version:1,status:'pending',id,sourceCommit:source,receiptSha256:null})+'\n',{mode:0o600});
 let nativeFailure=false,providerFailure=false,race=false,reads=0,nativeCalls=0;
 const proxy={...proof,root,snapshot:()=>snapshot,unchanged:()=>{},owner:()=>owner,ownerMatches:v=>proof.equal(v,owner),token:()=> 'fixture-provider-credential',active:async w=>{reads++;if(race)fs.writeFileSync(path.join(store,'selected.json'),'{}\n',{mode:0o600});if(providerFailure)throw Error('provider mismatch');return after[proof.bindings.findIndex(b=>b.name===w.name)];},inspect:async w=>{if(providerFailure)throw Error('provider mismatch');return after[proof.bindings.findIndex(b=>b.name===w.name)];}};
 const m=new Module(filename,module);m.filename=filename;m.paths=module.paths;const originalRequire=m.require.bind(m);m.require=n=>n==='./production-evidence.cjs'?proxy:originalRequire(n);m._compile(sourceCode,filename);
 const options={operationId:id,intentSha256,assertNativeClosure:()=>{nativeCalls++;if(nativeFailure&&nativeCalls>=2)throw Error('cancelled native closure');return {kind:'aglit-public-api-cli-quiescence-v1',operationId:id,sourceCommit:source,operatorSourceCommit:'b'.repeat(40),observerPid:process.pid,observerBirth:'Tue Nov  3 12:00:00 2026',observedAt:Date.now()};}};
 const interrupt=()=>{
  for(let i=1;i<=4;i++)for(const suffix of ['intent.json','result.json','ndjson','log']){
    const file=path.join(capsule,'step-0'+i+'.'+suffix);
    if(i!==1||suffix==='result.json')fs.unlinkSync(file);
  }
  const step=JSON.parse(fs.readFileSync(path.join(capsule,'step-01.intent.json'))),b=snapshot.workers[0];
  const row={type:'wrangler-session',version:1,wrangler_version:'4.113.0',command_line_args:['deploy',b.bundle.replace('packages/public-api/',''),'--no-bundle','--config',b.config],log_file_path:'/private/fixture/wrangler.log',timestamp:new Date(step.startedAt+1).toISOString()};
  fs.writeFileSync(path.join(capsule,'step-01.ndjson'),JSON.stringify(row)+'\n',{mode:0o600});
  proxy.active=async w=>{if(providerFailure)throw Error('provider mismatch');return before[proof.bindings.findIndex(b=>b.name===w.name)];};
 };
 return {root,store,capsule,snapshot,options,api:m.exports,proxy,write,interrupt,before,race:()=>race=true,providerFail:()=>providerFailure=true,nativeFail:()=>nativeFailure=true,cleanup:()=>fs.rmSync(root,{recursive:true,force:true})};
}
test('only genuine public HTTP observations permit honest unhealthy reconciliation',async()=>{
 const server=http.createServer((req,res)=>{res.statusCode=500;res.end('fixture public failure');});await new Promise(r=>server.listen(0,'127.0.0.1',r));
 const realFetch=global.fetch;let mode='http';
 global.fetch=async(url,options)=>{if(mode==='fake')throw Object.assign(Error('forged'),{kind:'aglit-public-http-status-failure-v1',status:500});if(mode==='timeout')throw Error('fetch timeout');if(mode==='healthy'){
    const headers={'Content-Type':'application/json','Cache-Control':'no-store'};
    if(url.endsWith('fixture.js'))return new Response('ok',{status:200});
    if(url==='https://console.aglit.ai/health')return new Response(JSON.stringify({status:'healthy'}),{status:200,headers});
    if(url==='https://3p-api.aglit.ai/health')return new Response(JSON.stringify({worker:'3PAPIWorker'}),{status:200,headers});
    if(url.endsWith('/runner'))return new Response(JSON.stringify({error:'cloud_pipeline_retired',message:'Pipelines are stored and controlled on your computers. Use Remote Access.'}),{status:410,headers});
    return new Response(JSON.stringify({error:'Unauthorized'}),{status:401,headers});
  }return realFetch('http://127.0.0.1:'+server.address().port,options);};
 try{
  const f=fixture();try{
   const inspected=await f.api.reconcilePendingPublication(f.options);assert.equal(inspected.outcome,'unhealthy');assert.equal(inspected.completedSteps,0);assert.equal(inspected.uploadedSteps,4);assert.equal(inspected.failedPublicEvidence.status,500);assert.equal(inspected.failedPublicEvidence.bodySha256,hash('fixture public failure'));assert.equal(JSON.parse(fs.readFileSync(path.join(f.store,'selected.json'))).status,'pending');
   const applied=await f.api.reconcilePendingPublication({...f.options,apply:true});assert.equal(applied.outcome,'unhealthy');const receipt=JSON.parse(fs.readFileSync(path.join(f.capsule,'reconciliation.json')));assert.equal(receipt.steps.length,4);assert.equal(receipt.failedPublicEvidence.url,'https://console.aglit.ai/remote-access/assets/fixture.js');assert.equal(JSON.parse(fs.readFileSync(path.join(f.store,'selected.json'))).status,'reconciled-unhealthy');
   await assert.rejects(f.api.reconcilePendingPublication({...f.options,apply:true}));assert.deepEqual(JSON.parse(fs.readFileSync(path.join(f.capsule,'reconciliation.json'))),receipt);
   const next=await f.api.beginPublication();next.close();assert.equal(JSON.parse(fs.readFileSync(path.join(f.store,'selected.json'))).status,'pending');
  }finally{f.cleanup();}
  {const healthy=fixture();try{mode='healthy';const result=await healthy.api.reconcilePendingPublication({...healthy.options,apply:true});assert.equal(result.outcome,'complete');assert.equal(result.completedSteps,4);assert.equal('failedPublicEvidence' in result,false);}finally{healthy.cleanup();}}
  {const f=fixture();try{
   mode='healthy';fs.unlinkSync(path.join(f.capsule,'step-04.result.json'));
   const preview=await f.api.reconcilePendingPublication(f.options);assert.equal(preview.outcome,'partial');assert.equal(preview.completedSteps,3);assert.equal(preview.uploadedSteps,4);
   const applied=await f.api.reconcilePendingPublication({...f.options,apply:true});assert.equal(applied.outcome,'partial');
   const receipt=JSON.parse(fs.readFileSync(path.join(f.capsule,'reconciliation.json')));assert.equal(receipt.steps[3].resultSha256,null);assert.equal(fs.existsSync(path.join(f.capsule,'step-04.result.json')),false);
   assert.equal(JSON.parse(fs.readFileSync(path.join(f.store,'selected.json'))).status,'reconciled-partial');
   const next=await f.api.beginPublication();next.close();
  }finally{f.cleanup();}}
  {const f=fixture();try{mode='healthy';fs.unlinkSync(path.join(f.capsule,'step-03.result.json'));await assert.rejects(f.api.reconcilePendingPublication({...f.options,apply:true}));}finally{f.cleanup();}}
  for(const kind of ['fake','timeout','provider','native','wrongclosure','owner','source','secrets','race','partial','bytes','unknown-url']){
   const f=fixture();try{mode=kind==='fake'||kind==='timeout'?kind:'http';if(kind==='provider')f.providerFail();if(kind==='native')f.nativeFail();if(kind==='wrongclosure'){const old=f.options.assertNativeClosure;f.options.assertNativeClosure=()=>({...old(),sourceCommit:'c'.repeat(40)});}if(kind==='owner')f.proxy.ownerMatches=()=>false;if(kind==='source'){const file=path.join(f.capsule,'step-01.intent.json'),value=JSON.parse(fs.readFileSync(file));value.sourceCommit='c'.repeat(40);fs.writeFileSync(file,JSON.stringify(value)+'\n');}if(kind==='secrets'){const old=f.proxy.inspect;f.proxy.inspect=async w=>({...await old(w),secretBindings:[]});}if(kind==='race')f.race();if(kind==='partial')fs.unlinkSync(path.join(f.capsule,'step-04.result.json'));if(kind==='bytes')fs.appendFileSync(path.join(f.capsule,'step-04.ndjson'),'bad');if(kind==='unknown-url'){f.proxy.publicChecks=async()=>{throw Object.assign(Error('unknown'),{failedPublicEvidence:{status:500}});};}
    await assert.rejects(f.api.reconcilePendingPublication({...f.options,apply:true}),kind);if(kind!=='race')assert.equal(JSON.parse(fs.readFileSync(path.join(f.store,'selected.json'))).status,'pending');assert.equal(fs.existsSync(path.join(f.capsule,'reconciliation.json')),false);
   }finally{f.cleanup();}
  }
  mode='http';{const f=fixture();try{let error;try{await proof.publicChecks(f.snapshot,AbortSignal.timeout(5000));}catch(e){error=e;}const value=proof.recoverPublicFailure(error,f.snapshot,0);for(const change of [{url:'https://evil.invalid'},{expectedStatus:401},{status:200},{bodyBytes:65537},{observedAt:Date.now()+10000},{bodySha256:'bad'},{extra:true}])assert.throws(()=>proof.publicFailure({...value,...change},f.snapshot));assert.throws(()=>proof.recoverPublicFailure(Object.assign(Error('fake'),value),f.snapshot,0));}finally{f.cleanup();}}
 }finally{global.fetch=realFetch;await new Promise(r=>server.close(r));}
});

test('interrupted first upload closes unchanged only with all original live identities and native closure',async()=>{
 const f=fixture();try{
  f.interrupt();const preview=await f.api.reconcilePendingPublication(f.options);
  assert.equal(preview.outcome,'unchanged');assert.equal(preview.completedSteps,0);
  await f.api.reconcilePendingPublication({...f.options,apply:true});
  assert.equal(JSON.parse(fs.readFileSync(path.join(f.store,'selected.json'))).status,'reconciled-unchanged');
  const receipt=JSON.parse(fs.readFileSync(path.join(f.capsule,'reconciliation.json')));
  assert.equal(receipt.steps.length,1);assert.equal(receipt.steps[0].versionId,null);assert.deepEqual(receipt.after,f.before);
  const next=await f.api.beginPublication();next.close();
 }finally{f.cleanup();}
 for(const kind of ['provider','native','activation','laterstep','source']){
  const f=fixture();try{f.interrupt();
   if(kind==='provider')f.providerFail();if(kind==='native')f.nativeFail();
   if(kind==='activation'){const active=f.proxy.active;f.proxy.active=async w=>({...await active(w),versionId:crypto.randomUUID()});}
   if(kind==='laterstep')f.write('step-02.intent.json',{});
   if(kind==='source'){const file=path.join(f.capsule,'step-01.intent.json'),v=JSON.parse(fs.readFileSync(file));v.sourceCommit='c'.repeat(40);fs.writeFileSync(file,JSON.stringify(v)+'\n');}
   await assert.rejects(f.api.reconcilePendingPublication({...f.options,apply:true}),kind);
   assert.equal(JSON.parse(fs.readFileSync(path.join(f.store,'selected.json'))).status,'pending');
   assert.equal(fs.existsSync(path.join(f.capsule,'reconciliation.json')),false);
  }finally{f.cleanup();}
 }
});
