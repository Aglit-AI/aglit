'use strict';
// Exercise the exact consolidated Pipeline middleware and actual runner handler,
// not the unrelated Worker surfaces, through local HTTP and real SQLite custody.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),http=require('node:http'),vm=require('node:vm'),Module=require('node:module'),os=require('node:os');
const {Readable}=require('node:stream');
const {DatabaseSync}=require('node:sqlite');
const root=path.resolve(__dirname,'../..');
const deps=process.env.AGLIT_PUBLICATION_TEST_DEPENDENCIES;
assert.ok(deps&&path.isAbsolute(deps),'Exact task-local dependency directory required');
const ts=require(path.join(deps,'typescript'));assert.equal(ts.version,'5.9.3');
const {Hono}=require(path.join(deps,'hono'));assert.equal(require(path.join(deps,'hono/package.json')).version,'4.12.34');
const compile=source=>ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,esModuleInterop:true}}).outputText;
const previousTs=Module._extensions['.ts'];Module._extensions['.ts']=(m,file)=>m._compile(compile(fs.readFileSync(file,'utf8')),file);
const worker=path.join(root,'packages/public-api/src/worker');
const {macPackagePublicationPrincipal}=require(path.join(worker,'pipeline-package-publication-auth.ts'));
const {pipelineRunnerScope}=require(path.join(worker,'pipeline-runner-auth.ts'));
const {coordinatePackagePublication}=require(path.join(worker,'pipeline-package-publication.ts'));
const schema=require('../deploy/package-publication-mac-auth.schema.json');
const env={PIPELINE_MAC_PACKAGE_PUBLICATION_TOKEN:'M'.repeat(43),PIPELINE_RUNNER_TOKEN:'R'.repeat(43),PIPELINE_BUILD_TOKEN:'B'.repeat(43),PIPELINE_INGRESS_TOKEN:'I'.repeat(43)};
const binding={packageName:'desktop-app',channel:'canary',platform:'mac',source:'a'.repeat(40),version:'5.0.1',receiptSha256:'b'.repeat(64),operationId:'12345678-1234-4234-8234-123456789012'};
const packet=(action='package-publication-inspect',changes={})=>({action,binding:{...binding},ownerNonce:'c'.repeat(64),...changes});
const checks=[];
async function check(name,fn){await fn();checks.push(name);}
const db=new DatabaseSync(':memory:');let sqlCalls=0,stateCalls=0;
const storage={sql:{exec(sql,...args){sqlCalls++;if(/CREATE TABLE/.test(sql)){db.exec(sql);return [];}const stmt=db.prepare(sql);return /^\s*SELECT/.test(sql)?stmt.all(...args):(stmt.run(...args),[]);}},transactionSync(fn){db.exec('BEGIN');try{const value=fn();db.exec('COMMIT');return value;}catch(e){db.exec('ROLLBACK');throw e;}}};
const source=name=>fs.readFileSync(path.join(worker,name),'utf8');
function nodeText(text,predicate){const ast=ts.createSourceFile('actual.ts',text,ts.ScriptTarget.Latest,true);let found=[];const visit=n=>{if(predicate(n))found.push(n.getText(ast));ts.forEachChild(n,visit);};visit(ast);assert.equal(found.length,1,'Exact unique production source boundary');return found[0];}
const parent=source('public-api-worker.ts'),routes=source('pipeline-worker.ts');
const ingress=nodeText(parent,n=>ts.isCallExpression(n)&&n.expression.getText()==='app.use'&&n.getText().includes('!await isPipelineIngress(c.req.raw,c.env)'));
const boundary=nodeText(parent,n=>ts.isIfStatement(n)&&n.expression.getText()==='isPipelineRequest(url,c.req.path)');
const actualHandler=nodeText(routes,n=>ts.isCallExpression(n)&&n.expression.getText()==='pipelineApp.post'&&n.arguments[0]?.getText()==="'/api/pipeline/runner'");
const functions=['isPipelineRequest','isPipelineIngress','isPipelineRunner','state'].map(name=>nodeText(routes,n=>ts.isFunctionDeclaration(n)&&n.name?.text===name)).join('\n').replace(/export /g,'');
const app=new Hono({strict:false});
// Execute the complete deployed authority wrapper, including its actual fetch
// dispatch and no-controller forwarding behavior. Unrelated engine/history/
// transfer boundaries fail closed; no cloud/device authority move is exercised.
function deviceWrapper(legacy=false){
 const file=path.join(worker,'pipeline-device-state.ts'),m=new Module(file,module);m.filename=file;m.paths=Module._nodeModulePaths(path.dirname(file));
 m.require=name=>{
  if(name==='./pipeline-state')return{PipelineState:class{constructor(){throw Error('Publication must not initialize legacy engine');}}};
  if(name==='./pipeline-workflow-history'||name==='./pipeline-mobile-stores')return new Proxy({},{get:()=>()=>{throw Error('Unrelated history boundary');}});
  if(name==='./pipeline-device-transfer')return{deviceAuthorityKey:'pipeline-device:authority',PipelineDeviceTransfer:class{},PipelineServiceConflict:class extends Error{}};
  if(name==='./pipeline-device-protocol')return{pipelineControllerId:'original-fixture',pipelineController:{deviceName:'Original fixture'},pipelineDeviceFrameLimit:8*1024*1024};
  return Module.prototype.require.call(m,name);
 };
 let text=source('pipeline-device-state.ts');
 if(legacy){const fixed="||payload.operation==='mac-package-publisher'";assert.equal(text.split(fixed).length,2);text=text.replace(fixed,'');}
 m._compile('const WebSocketRequestResponsePair=class {};\n'+compile(text),file);
 const transfer={id:'12345678-1234-4234-8234-123456789012',manifestHash:'a'.repeat(64),chain:'b'.repeat(64),tables:[],cursor:{tableIndex:0}};
 const ctx={storage:{...storage,get:async key=>{assert.equal(key,'pipeline-device:authority');return{location:'device',revision:1,epoch:transfer.id,transfer};}},blockConcurrencyWhile:fn=>fn(),setWebSocketAutoResponse(){},getWebSockets:()=>[]};
 return new m.exports.PipelineDeviceState(ctx,env);
}
let authority=deviceWrapper();
const stateBinding={idFromName:()=>0,get:()=>({fetch:async(url,options)=>{stateCalls++;return authority.fetch(new Request(url,options));}})};
const context={app,pipelineApp:app,macPackagePublicationPrincipal,pipelineRunnerScope,parsePackagePublicationRequest:require('../deploy/package-publication.cjs').parsePackagePublicationRequest,URL,Request,Response,crypto,TextEncoder,console,
 packageCdRunnerPrefix:'/api/pipeline/package-cd/runners/',authorizePackageCdRunner:()=>{throw Error('Unrelated runner boundary');},ensureUserManagementAuthServices:()=>{},requireAuth:async c=>c.json({error:'Human authentication required'},401),authorizePipelineActor:()=>undefined,isPipelinePageRequest:()=>false,canonicalPipelinePagePath:()=>null,renderStandaloneSignIn:()=>{throw Error('Unrelated login boundary');}};
vm.createContext(context);
vm.runInContext(compile(functions+'\n'+ingress+';\napp.use("*",async(c,next)=>{const url=new URL(c.req.url);'+boundary+'return c.json({error:"Not found"},404);});\n'+actualHandler+';'),context);
const server=http.createServer(async(req,res)=>{try{
 const headers=new Headers();for(const[k,v]of Object.entries(req.headers))if(v!==undefined)headers.set(k,Array.isArray(v)?v.join(','):v);
 const init={method:req.method,headers};if(!['GET','HEAD'].includes(req.method)){init.body=Readable.toWeb(req);init.duplex='half';}
 const request=new Request('https://'+(req.headers.host||'invalid')+req.url,init);
 const response=await app.fetch(request,{...env,PIPELINE_STATE:stateBinding});res.writeHead(response.status,Object.fromEntries(response.headers));res.end(Buffer.from(await response.arrayBuffer()));
 }catch{if(!res.headersSent)res.writeHead(500);res.end();}});
function listen(){return new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));}
let origin;
function requestLocal(target,options){return new Promise((resolve,reject)=>{const url=new URL(target),request=http.request({hostname:url.hostname,port:url.port,path:url.pathname+url.search,method:options.method,headers:options.headers},response=>{const chunks=[];response.on('data',b=>chunks.push(b));response.once('end',()=>resolve(new Response(Buffer.concat(chunks),{status:response.statusCode,headers:response.headers})));});request.once('error',reject);request.end(options.body);});}
async function send(body=packet(),options={}){
 const headers={Host:'pipelines.aglit.ai',Authorization:'Bearer '+env.PIPELINE_MAC_PACKAGE_PUBLICATION_TOKEN,'Content-Type':'application/json',...options.headers};
 return requestLocal(origin+(options.path||'/api/pipeline/runner'),{method:options.method||'POST',headers,...(!['GET','HEAD'].includes(options.method)?{body:typeof body==='string'?body:JSON.stringify(body)}:{})});
}
async function denied(name,body,options={}){await check(name,async()=>{const before=stateCalls,sql=sqlCalls;const r=await send(body,options);assert.ok([400,401,403,404].includes(r.status),r.status);await r.body?.cancel();assert.equal(stateCalls,before);assert.equal(sqlCalls,sql);});}
async function main(){await listen();origin='http://127.0.0.1:'+server.address().port;
 await check('actual deployed outer wrapper reproduces old dedicated-role503 before coordinator',async()=>{const current=authority;authority=deviceWrapper(true);const before=sqlCalls;try{const r=await send();assert.equal(r.status,503);assert.equal((await r.json()).error,'The original Pipeline device service is unavailable');assert.equal(sqlCalls,before);}finally{authority=current;stateCalls=0;}});
 await check('exact production middleware and handler authenticate metadata-free inspect',async()=>{const r=await send();assert.equal(r.status,404);assert.equal((await r.json()).error,'Native publication not recorded');assert.equal(stateCalls,1);});
 await check('ready authenticates through real middleware and handler without DO or SQL',async()=>{const before=stateCalls,sql=sqlCalls,r=await send({action:'package-publication-ready'});assert.equal(r.status,200);assert.deepEqual(await r.json(),{ready:true});assert.equal(stateCalls,before);assert.equal(sqlCalls,sql);});
 await denied('ready with unknown fields',{action:'package-publication-ready',binding});
 await denied('ready without bearer',{action:'package-publication-ready'},{headers:{Authorization:''}});
 await denied('ready with wrong bearer',{action:'package-publication-ready'},{headers:{Authorization:'Bearer '+'X'.repeat(43)}});
 await check('principal is cached and nested binding/settlement are immutable',async()=>{const req=new Request('https://pipelines.aglit.ai/api/pipeline/runner',{method:'POST',headers:{Authorization:'Bearer '+env.PIPELINE_MAC_PACKAGE_PUBLICATION_TOKEN,'Content-Type':'application/json'},body:JSON.stringify(packet('package-publication-settle',{settlement:{outcome:'abandoned-incomplete-draft',nativeOwnerClosed:true,publicSnapshotSha256:null,incompleteDraft:{releaseId:1,snapshotSha256:'a'.repeat(64)}}}))});const a=await macPackagePublicationPrincipal(req,env),b=await macPackagePublicationPrincipal(req,env);assert.equal(a,b);for(const v of [a,a.body,a.body.binding,a.body.settlement,a.body.settlement.incompleteDraft])assert.ok(Object.isFrozen(v));});
 for(const [name,body,options]of [
 ['missing bearer',packet(),{headers:{Authorization:''}}],['wrong bearer',packet(),{headers:{Authorization:'Bearer '+'X'.repeat(43)}}],
 ['Windows binding',packet('package-publication-claim',{binding:{...binding,platform:'win'}})],['unknown package',packet('package-publication-claim',{binding:{...binding,packageName:'public-api'}})],['unknown channel',packet('package-publication-claim',{binding:{...binding,channel:'production'}})],
 ['unknown field',{...packet(),extra:true}],['unknown binding field',packet('package-publication-inspect',{binding:{...binding,deviceId:'agle'}})],
 ...['claim-build','control','retention-inputs','source'].map(action=>['unrelated action '+action,packet(action)]),
 ['malformed JSON','{'],['duplicate key',JSON.stringify(packet()).replace('"action":','"action":"package-publication-claim","action":')],['oversized body',' '.repeat(4097)],
 ['socket GET',null,{method:'GET',path:'/api/pipeline/runner/connection',headers:{Upgrade:'websocket'}}],['runner GET',null,{method:'GET'}],['unknown path',packet(),{path:'/api/pipeline/runner/other'}],['query',packet(),{path:'/api/pipeline/runner?x=1'}],
 ['wrong host',packet(),{headers:{Host:'console.aglit.ai'}}],['host suffix',packet(),{headers:{Host:'pipelines.aglit.ai.attacker.invalid'}}],['alternate port',packet(),{headers:{Host:'pipelines.aglit.ai:444'}}],['upgrade POST',packet(),{headers:{Upgrade:'websocket'}}],['non JSON',packet(),{headers:{'Content-Type':'text/plain'}}]
 ])await denied(name,body,options);
 await check('HTTP scheme never authenticates and new credential never grants generic runner authority',async()=>{for(const url of ['http://pipelines.aglit.ai/api/pipeline/runner','https://pipelines.aglit.ai:444/api/pipeline/runner']){const req=new Request(url,{method:'POST',headers:{Authorization:'Bearer '+env.PIPELINE_MAC_PACKAGE_PUBLICATION_TOKEN,'Content-Type':'application/json'},body:JSON.stringify(packet())});assert.equal(await macPackagePublicationPrincipal(req,env),null);}for(const method of ['POST','GET']){const req=new Request('https://pipelines.aglit.ai/api/pipeline/runner'+(method==='GET'?'/connection':''),{method,headers:{Authorization:'Bearer '+env.PIPELINE_MAC_PACKAGE_PUBLICATION_TOKEN,Upgrade:'websocket'}});assert.equal(await pipelineRunnerScope(req,env),null);}});
 await check('independent secret cannot alias existing runner authority',async()=>{const req=new Request('https://pipelines.aglit.ai/api/pipeline/runner',{method:'POST',headers:{Authorization:'Bearer '+env.PIPELINE_MAC_PACKAGE_PUBLICATION_TOKEN,'Content-Type':'application/json'},body:JSON.stringify(packet())});assert.equal(await macPackagePublicationPrincipal(req,{...env,PIPELINE_RUNNER_TOKEN:env.PIPELINE_MAC_PACKAGE_PUBLICATION_TOKEN}),null);assert.equal(req.bodyUsed,false);});
 await check('bounded timed-out original stream is canceled',async()=>{let canceled=false;const req=new Request('https://pipelines.aglit.ai/api/pipeline/runner',{method:'POST',headers:{Authorization:'Bearer '+env.PIPELINE_MAC_PACKAGE_PUBLICATION_TOKEN,'Content-Type':'application/json'},body:new ReadableStream({start(c){c.enqueue(new TextEncoder().encode('{'));},cancel(){canceled=true;}}),duplex:'half'});const at=Date.now();assert.equal(await macPackagePublicationPrincipal(req,env),null);assert.ok(canceled);assert.ok(Date.now()-at>=2900&&Date.now()-at<4500);});
 await check('oversized streamed body is canceled before state',async()=>{let canceled=false;const req=new Request('https://pipelines.aglit.ai/api/pipeline/runner',{method:'POST',headers:{Authorization:'Bearer '+env.PIPELINE_MAC_PACKAGE_PUBLICATION_TOKEN,'Content-Type':'application/json'},body:new ReadableStream({start(c){c.enqueue(new Uint8Array(4097));},cancel(){canceled=true;}}),duplex:'half'});assert.equal(await macPackagePublicationPrincipal(req,env),null);assert.ok(canceled);});
 await check('Mac claim/authorize/settle uses actual shared SQLite mutex',async()=>{let r=await send(packet('package-publication-claim'));assert.equal(r.status,200);assert.equal((await r.json()).state,'active');r=await send(packet('package-publication-authorize'));assert.equal((await r.json()).authorized,true);r=await send(packet('package-publication-heartbeat',{ownerNonce:'d'.repeat(64)}));assert.equal(r.status,409);r=await send(packet('package-publication-claim'),{headers:{Authorization:'Bearer '+env.PIPELINE_RUNNER_TOKEN,'x-aglit-pipeline-ingress':env.PIPELINE_INGRESS_TOKEN}});assert.equal(r.status,409);r=await send(packet('package-publication-settle',{settlement:{outcome:'verified',nativeOwnerClosed:true,publicSnapshotSha256:'d'.repeat(64)}}));assert.equal((await r.json()).state,'closed');});
 await check('existing runner scope is retained and cannot be taken over by new principal',async()=>{const old=packet('package-publication-claim',{binding:{...binding,channel:'stable'}});let r=await send(old,{headers:{Authorization:'Bearer '+env.PIPELINE_RUNNER_TOKEN,'x-aglit-pipeline-ingress':env.PIPELINE_INGRESS_TOKEN}});assert.equal(r.status,200);for(const action of ['package-publication-claim','package-publication-inspect','package-publication-settle']){r=await send({...old,action,...(action==='package-publication-settle'?{settlement:{outcome:'no-write',nativeOwnerClosed:true,publicSnapshotSha256:null}}:{})});assert.equal(r.status,409);}const before=sqlCalls;r=await coordinatePackagePublication(storage,'mac-package-publisher',packet('package-publication-claim',{binding:{...binding,platform:'win'}}));assert.equal(r.status,403);assert.equal(sqlCalls,before);});
 await check('actual outer wrapper preserves build-runner central publication without controller',async()=>{const b=packet('package-publication-claim',{binding:{...binding,channel:'canary',version:'5.0.2'}});const r=await send(b,{headers:{Authorization:'Bearer '+env.PIPELINE_BUILD_TOKEN,'x-aglit-pipeline-ingress':env.PIPELINE_INGRESS_TOKEN}});assert.equal(r.status,200);assert.equal((await r.json()).state,'active');});
 await check('actual outer wrapper unrelated operation and socket remain fail closed',async()=>{const before=sqlCalls;let r=await authority.fetch(new Request('https://pipeline.internal/',{method:'POST',body:JSON.stringify({operation:'unrecognized',body:{}})}));assert.equal(r.status,503);r=await authority.fetch(new Request('https://pipeline.internal/?channel=controller',{headers:{Upgrade:'websocket'}}));assert.equal(r.status,401);assert.equal(sqlCalls,before);});
 await nativeClientChecks();
 await earlyBuildChecks();
 console.log(JSON.stringify({kind:'aglit-mac-publication-auth-check-v1',checks,cases:checks.length,fullWorkerExercised:false,exactConsolidatedPipelineMiddleware:true,actualPipelineHandler:true,actualFullPipelineDeviceWrapper:true,actualSQLiteCoordinator:true,credentialProvisioned:false,remoteMutation:false}));
}
async function nativeClientChecks(){
 const directory=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'aglit-publication-client-')));fs.chmodSync(directory,0o700);
 const config=path.join(directory,'config.json');
 const write=(file,value)=>fs.writeFileSync(file,typeof value==='string'?value:JSON.stringify(value),{mode:0o600});write(config,{operatorConfigRoot:root});
 let reads=0,generation='1',missing=false,wrongShape=false,sendCount=0;
 const keychain={SERVICE:schema['x-aglit-auth'].keychain.service,describeSecret(name,options){assert.equal(name,schema['x-aglit-auth'].keychain.name);assert.equal(options.project,schema['x-aglit-auth'].keychain.project);reads++;if(missing)throw Error('fixture missing');return{version:1,generation,parts:1,bytes:67,sha256:'0'.repeat(64),updatedAt:'fixture'};},readSecretJson(){reads++;return wrongShape?{version:1,token:'M'.repeat(43),extra:true}:{version:1,token:'M'.repeat(43)};}};
 function load(platform='darwin'){
  const file=path.join(root,'scripts/deploy/package-publication-owner.cjs'),m=new Module(file,module);m.filename=file;m.paths=Module._nodeModulePaths(path.dirname(file));
  const proc=Object.create(process);Object.defineProperties(proc,{platform:{value:platform},arch:{value:'arm64'},env:{value:{AGLIT_PIPELINE_RUNNER_CONFIG:config}},argv:{value:['node',file,'--preflight-mac']}});m.fixtureProcess=proc;
  m.fixtureFetch=async(url,options)=>{assert.equal(url,'https://pipelines.aglit.ai/api/pipeline/runner');sendCount++;return requestLocal(origin+'/api/pipeline/runner',{...options,headers:{...options.headers,Host:'pipelines.aglit.ai'}});};
  m.require=name=>name==='../dev/deployer-secrets.cjs'?keychain:Module.prototype.require.call(m,name);
  m._compile('const process=module.fixtureProcess;const fetch=module.fixtureFetch;\n'+fs.readFileSync(file,'utf8')+'\nmodule.exports.fixture={client,main};',file);return m.exports.fixture;
 }
 try{
  await check('native Mac preflight fails missing/corrupt Keychain before HTTP',async()=>{const sut=load();missing=true;await assert.rejects(sut.main(),/package-publication-mac-credential-unavailable/);missing=false;wrongShape=true;await assert.rejects(sut.main(),/package-publication-mac-credential-unavailable/);wrongShape=false;assert.equal(sendCount,0);});
  await check('native Mac preflight is metadata-only and does not claim',async()=>{const before=stateCalls,sql=sqlCalls,result=await load().main();assert.deepEqual(result,{kind:'aglit-mac-publication-credential-ready-v1',ready:true});assert.equal(sendCount,1);assert.equal(stateCalls,before);assert.equal(sqlCalls,sql);});
  await check('native readiness denies mismatched deployed authority without DO',async()=>{const before=stateCalls,sql=sqlCalls,original=env.PIPELINE_MAC_PACKAGE_PUBLICATION_TOKEN;env.PIPELINE_MAC_PACKAGE_PUBLICATION_TOKEN='S'.repeat(43);try{await assert.rejects(load().main(),/package-publication-readiness-denied/);}finally{env.PIPELINE_MAC_PACKAGE_PUBLICATION_TOKEN=original;}assert.equal(stateCalls,before);assert.equal(sqlCalls,sql);});
  const owner={configPath:config,binding:{...binding,packageName:'host-app'},ownerNonce:'e'.repeat(64)};
  await check('actual Mac owner client uses canonical Keychain with no ingress and actual HTTP principal',async()=>{const client=load().client(owner);const before=reads;const value=await client('package-publication-claim');assert.equal(value.state,'active');assert.ok(reads-before>=6);assert.equal(db.prepare('SELECT scope FROM package_publication_owners WHERE package_name=? AND channel=?').get('host-app','canary').scope,'mac-package-publisher');});
  await check('actual client rejects changed credential generation before send',async()=>{const client=load().client(owner),before=sendCount;generation='2';await assert.rejects(client('package-publication-heartbeat'),/package-publication-mac-credential-changed/);assert.equal(sendCount,before);generation='1';});
  await check('explicit legacy Mac credentials retain runner role without Keychain fallback',async()=>{const role=path.join(directory,'fixture-role'),ingress=path.join(directory,'fixture-ingress');write(role,env.PIPELINE_RUNNER_TOKEN);write(ingress,env.PIPELINE_INGRESS_TOKEN);write(config,{commandCredentialPath:role,ingressCredentialPath:ingress});const before=reads;const sut=load();await sut.main();const result=await sut.client({...owner,binding:{...binding,packageName:'host-app',channel:'stable'}})('package-publication-claim');assert.equal(result.state,'active');assert.equal(reads,before);assert.equal(db.prepare('SELECT scope FROM package_publication_owners WHERE package_name=? AND channel=?').get('host-app','stable').scope,'runner');});
  await check('partial explicit config never falls back to Keychain',async()=>{write(config,{commandCredentialPath:path.join(directory,'fixture-role')});const before=reads;assert.throws(()=>load().client(owner),/package-publication-owner-denied/);await assert.rejects(load().main(),/package-publication-owner-denied/);assert.equal(reads,before);});
 }finally{fs.rmSync(directory,{recursive:true,force:true});}
}

async function earlyBuildChecks(){
 const sha='a'.repeat(40);
 for(const kind of ['desktop-app','host-app'])await check('actual '+kind+' CD build refuses before allocation or dependencies',async()=>{
  const file=path.join(root,'packages',kind,'scripts/package-commands.cjs'),m=new Module(file,module);m.filename=file;m.paths=Module._nodeModulePaths(path.dirname(file));let heavy=0,preflight=0;
  const proc=Object.create(process);Object.defineProperties(proc,{platform:{value:'darwin'},arch:{value:'arm64'},env:{value:{AGLIT_PACKAGE_CD_SOURCE_COMMIT:sha}},argv:{value:['node',file,'build']}});m.fixtureProcess=proc;
  m.require=name=>name==='node:child_process'?{...require('node:child_process'),execFileSync(command,args){if(command==='git')return sha;if(args?.at(-1)==='--preflight-mac'){preflight++;throw Error('fixture missing publication credential');}heavy++;throw Error('Heavy execution must not start');}}:name.includes('package-build-receipt.cjs')?{assets:()=>[],begin(){heavy++;throw Error('Allocation must not start');}}:Module.prototype.require.call(m,name);
  const source=fs.readFileSync(file,'utf8').replace(/^#![^\n]*\n/,'').replace(/(?:void )?main\(\)\.catch\([\s\S]*$/,'module.exports.fixtureMain=main;');
  m._compile('const process=module.fixtureProcess;\n'+source,file);await assert.rejects(m.exports.fixtureMain(),/fixture missing publication credential/);assert.equal(preflight,1);assert.equal(heavy,0);
 });
 await check('actual Desktop CD dependency preparation refuses before install lease',async()=>{
  const file=path.join(root,'scripts/deploy/package-build-dependencies.cjs'),m=new Module(file,module);m.filename=file;m.paths=Module._nodeModulePaths(path.dirname(file));let calls=0;
  const proc=Object.create(process);Object.defineProperties(proc,{platform:{value:'darwin'},env:{value:{AGLIT_PACKAGE_CD_SOURCE_COMMIT:sha}}});m.fixtureProcess=proc;
  m.require=name=>name==='node:child_process'?{spawnSync(command,args){calls++;assert.equal(command,process.execPath);assert.equal(args.at(-1),'--preflight-mac');return{status:1};}}:Module.prototype.require.call(m,name);
  m._compile('const process=module.fixtureProcess;\n'+fs.readFileSync(file,'utf8'),file);assert.throws(()=>m.exports.ensurePackageDependencies(path.join(root,'packages/desktop-app')),/dependency preparation has not started/);assert.equal(calls,1);
 });
}

main().catch(error=>{console.error(error.stack);process.exitCode=1;}).finally(async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));db.close();Module._extensions['.ts']=previousTs;});
