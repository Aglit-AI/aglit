'use strict';
// Real held fixture files + actual spawned GH collaborator. Only this fixture
// scales native timeout milliseconds; shipping deadlines/policy are immutable.
// Native admission, central authorization and remote readbacks are explicit
// doubles: no signing, credential access, network or publication authority.
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto'),assert=require('node:assert/strict'),Module=require('node:module'),cp=require('node:child_process');
const root=path.resolve(__dirname,'../..'),file=path.join(root,'scripts/deploy/github-package-release.cjs'),source=fs.readFileSync(file,'utf8'),files=require('../deploy/package-receipt-files.cjs'),contract=require('../deploy/github-package-contract.cjs');
const home=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'publication-upload-budget-'))),log=path.join(home,'gh.jsonl'),fake=path.join(home,'gh.cjs'),secret='FIXTURE_PRIVATE_NEVER_FORWARD';
let cases=0;function check(name,fn){fn();cases++;console.log('PASS '+name);}
function load(extra='',intercept){const m=new Module(file,module);m.filename=file;m.paths=Module._nodeModulePaths(path.dirname(file));if(intercept)m.require=name=>intercept(name,m);m._compile(source+'\n'+extra,file);return m.exports;}
const sut=load('module.exports.fixture={publicationBudget,uploadPolicy};').fixture,{publicationBudget:budget,uploadPolicy:policy}=sut;
const row=(size,name='asset')=>({name,size}),maximumSize=2*1024**3;
fs.writeFileSync(fake,`const fs=require('node:fs');const args=process.argv.slice(2);fs.appendFileSync(process.env.FIXTURE_LOG,JSON.stringify({args,pid:process.pid})+'\\n');if(args[1]==='upload'){process.stderr.write(${JSON.stringify(secret)});setTimeout(()=>{},Number(process.env.FIXTURE_DELAY));}`);
(async()=>{try{
 check('small asset has fixed minimum allowance',()=>assert.equal(budget([row(1)]).uploads.get('asset'),policy.minimumAssetMs));
 check('D-sized upload allowance exceeds former 30 minute cutoff',()=>assert.equal(budget([row(652939909)]).uploads.get('asset'),policy.overheadMs+Math.ceil(652939909*1000/policy.bytesPerSecond)));
 check('1 GiB native upload uses size-derived bounded allowance',()=>assert.ok(budget([row(1024**3)]).uploads.get('asset')>2*60*60*1000));
 check('complete inventory includes metadata and receipt-last allowance',()=>{const b=budget([row(643572441,'dmg'),row(652939909,'zip'),row(1,'blockmap'),row(1,'yaml'),row(1,'receipt')]);assert.equal(b.uploads.size,5);assert.equal(b.ownerMs,[...b.uploads.values()].reduce((a,b)=>a+b,policy.reserveMs));assert.ok(b.ownerMs<=policy.maximumOwnerMs);});
 check('exact existing 2 GiB asset envelope accepted without truncation',()=>assert.ok(budget([row(maximumSize)]).uploads.get('asset')<=policy.maximumAssetMs));
 check('three 2 GiB assets plus bounded metadata preserve complete contract envelope',()=>{const b=budget([row(maximumSize,'a'),row(maximumSize,'b'),row(maximumSize,'c'),row(16384,'yaml'),row(65536,'receipt')]);assert.equal(b.ownerMs,57252000);assert.ok(b.ownerMs<=policy.maximumOwnerMs);});
 const maxAssetMs=budget([row(maximumSize)]).uploads.get('asset'),boundarySize=(policy.maximumOwnerMs-policy.reserveMs-3*maxAssetMs-policy.minimumAssetMs-policy.overheadMs)*policy.bytesPerSecond/1000,boundary=[row(maximumSize,'a'),row(maximumSize,'b'),row(maximumSize,'c'),row(boundarySize,'d'),row(1,'receipt')];
 check('exact owner safety ceiling accepted',()=>assert.equal(budget(boundary).ownerMs,policy.maximumOwnerMs));
 check('one byte beyond exact total ceiling rejects without truncation',()=>assert.throws(()=>budget(boundary.map(r=>r.name==='d'?{...r,size:r.size+1}:r)),/package-publication-upload-budget/));
 for(const [name,value]of [['empty',[]],['non-array',null],['zero',[row(0)]],['negative',[row(-1)]],['fraction',[row(1.5)]],['NaN',[row(NaN)]],['infinity',[row(Infinity)]],['overflow',[row(Number.MAX_SAFE_INTEGER)]],['too-large',[row(maximumSize+1)]],['duplicate',[row(1),row(1)]],['too-many',Array.from({length:9},(_,i)=>row(1,String(i)))],['total-impossible',[row(maximumSize,'a'),row(maximumSize,'b'),row(maximumSize,'c'),row(maximumSize,'d')]]])check(name+' fails closed',()=>assert.throws(()=>budget(value),/package-publication-upload-budget/));
 const version='5.0.1',names=contract.releaseAssetNames(version,'mac','desktop-app'),directory=path.join(home,'assets');fs.mkdirSync(directory,{mode:0o700});
 const assets=contract.assetNames(version,'mac','desktop-app').map((name,i)=>{const bytes=Buffer.alloc(i+1,120);fs.writeFileSync(path.join(directory,name),bytes,{mode:0o400});return{name,size:bytes.length,sha256:crypto.createHash('sha256').update(bytes).digest('hex'),sha512:crypto.createHash('sha512').update(bytes).digest('base64')};});
 const receipt={kind:'aglit-github-release-v1',package:'desktop-app',platform:'mac',version,sourceCommit:'a'.repeat(40),assets};
 fs.writeFileSync(path.join(directory,names[3]),contract.updater(receipt),{mode:0o400});fs.writeFileSync(path.join(directory,names[4]),JSON.stringify(receipt)+'\n',{mode:0o400});
 const held=await files.holdAssets(directory,names,2*1024**3),stage={assets:held.assets},input={package:'desktop-app',platform:'mac',source:receipt.sourceCommit,version,directory,channel:'canary',receipt};held.close();
 const owner=require('../deploy/package-publication-owner.cjs'),originalAuthorize=owner.authorizePackagePublication;let authorized=0;
 owner.authorizePackagePublication=()=>{authorized++;return{authorized:true};};
 try{for(const timeout of [false,true]){
  fs.writeFileSync(log,'');authorized=0;let remoteReads=0;const timeouts=[];
  const m=load(`sourceAdmission=()=>{};publicRepository=()=>{};latestSourceAdmission=()=>{};assertAssets=async()=>{};publishedAt=()=>null;releaseAt=()=>{throw Error('fixture-upload-complete');};module.exports.fixture={writeAdmittedPublication,reportFailure};`,(name,mod)=>name==='node:child_process'?{...cp,execFileSync(program,args,options){assert.equal(program,'gh');if(args[1]==='upload')timeouts.push(options.timeout);return cp.execFileSync(process.execPath,[fake,...args],{...options,env:{...options.env,FIXTURE_LOG:log,FIXTURE_DELAY:timeout?'2000':'10'},timeout:args[1]==='upload'?500:2000});}}:Module.prototype.require.call(mod,name)).fixture;
  let error;try{await m.writeAdmittedPublication({input,stage,assertUnchanged(){remoteReads++;},close(){}},'fixture-input','fixture-authority');}catch(e){error=e;}
  const calls=fs.readFileSync(log,'utf8').trim().split('\n').filter(Boolean).map(JSON.parse);
  if(!timeout){check('actual spawned uploads succeed and receipt remains last',()=>{assert.equal(error?.message,'fixture-upload-complete');assert.deepEqual(calls.filter(c=>c.args[1]==='upload').map(c=>path.basename(c.args[3])),names);assert.equal(authorized,1);assert.ok(remoteReads>5);});check('actual GH receives each verified asset safety deadline',()=>assert.deepEqual(timeouts,names.map(name=>budget(stage.assets).uploads.get(name))));}
  else{check('honest scaled native timeout stops after first upload with no retry',()=>{assert.equal(error?.code,'ETIMEDOUT');assert.equal(calls.filter(c=>c.args[1]==='upload').length,1);assert.equal(authorized,1);});check('timed-out spawned collaborator is reaped (fixture spawns no descendants)',()=>{for(const c of calls)assert.throws(()=>process.kill(c.pid,0),{code:'ESRCH'});});let diagnostic='';const write=process.stderr.write;process.stderr.write=function(b){diagnostic+=String(b);return true;};try{m.reportFailure(error);}finally{process.stderr.write=write;process.exitCode=0;}check('primary sanitized GH timeout category retained without raw output',()=>{const summary=contract.parsePublicationFailure(diagnostic);assert.equal(summary?.operation,'github-release-upload');assert.equal(summary?.code,'ETIMEDOUT');assert.equal(summary?.reason,'transport');assert.equal(diagnostic.includes(secret),false);});}
 }
 // Static placement check only; native admission itself is not mocked into a
 // claimed native positive by this fixture. Actual writer rejection follows.
 check('native admission and outer deadline placement remain explicit',()=>{assert.match(source,/publicationBudget\(stage\.assets\);\s*assertUnchanged\(\);return\{input:Object\.freeze\(input\)/);assert.match(source,/const uploadBudget=publicationBudget\(operation\.assets\);[\s\S]*timeout:uploadBudget\.ownerMs/);});
 // In the actual writer, an impossible held inventory must fail before any GH
 // process/authorization, independent of API availability or an existing draft.
 let ghCalls=0;const impossible=Array.from({length:5},(_,i)=>({name:names[i],size:maximumSize,sha256:'b'.repeat(64)})),fakeFiles={...files,async holdAssets(){return{assets:impossible,assertUnchanged(){},close(){}};}};
 const noSideEffects=load('module.exports.fixture=writeAdmittedPublication;',(name,mod)=>name==='./package-receipt-files.cjs'?fakeFiles:name==='node:child_process'?{...cp,execFileSync(){ghCalls++;throw Error('unexpected-GH');}}:Module.prototype.require.call(mod,name)).fixture;
 authorized=0;await assert.rejects(noSideEffects({input,stage:{assets:impossible},assertUnchanged(){},close(){}},'fixture','fixture'),/package-publication-upload-budget/);
 check('impossible complete inventory rejected before any draft or authorization',()=>{assert.equal(ghCalls,0);assert.equal(authorized,0);});
 }finally{owner.authorizePackagePublication=originalAuthorize;}
 console.log(JSON.stringify({cases,actualHeldFiles:true,actualSpawnedGh:true,testOnlyScaledNativeTimeout:true,nativeAdmissionAndCentralAuthorityMocked:true,network:false,remoteMutation:false}));
 }finally{fs.rmSync(home,{recursive:true,force:true});}
})().catch(e=>{console.error(e.stack);process.exitCode=1;});
