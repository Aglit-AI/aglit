#!/usr/bin/env node
'use strict';
// Isolated behavioral fixture. No native build, signing, deployment or live state.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const {execFileSync,spawn}=require('node:child_process'),{Worker}=require('node:worker_threads');
const root=path.resolve(__dirname,'../..'),policyPath=path.join(root,'scripts/deploy/package-source-policy.cjs');
const policy=require(policyPath),files=require('../deploy/package-receipt-files.cjs');
const {executionRecorder}=require('../../packages/pipeline-app/scripts/package-cd-executions.cjs');
const {targetPipeline,macPublicationPolicy}=require('../../packages/pipeline-app/scripts/package-pipeline-config.cjs');
const {latestSourceAdmission}=require('../deploy/github-package-release.cjs');
const json=value=>JSON.stringify(value)+'\n',hash=value=>crypto.createHash('sha256').update(value).digest('hex');
const write=(file,value)=>{fs.mkdirSync(path.dirname(file),{recursive:true,mode:0o700});fs.writeFileSync(file,typeof value==='string'?value:json(value),{mode:0o600});};
const home=fs.mkdtempSync('/private/tmp/aglit-admitted-source-'),repo=path.join(home,'Projects/aglit-cd/desktop-mac'),serverState=path.join(home,'server.json'),bin=path.join(home,'bin');
const prior={HOME:process.env.HOME,PATH:process.env.PATH,env:process.env[policy.ENV]};
let worker;const results=[];function check(name,fn){fn();results.push(name);}
function git(...args){return execFileSync('git',args,{cwd:repo,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();}
function commit(name){git('add','.');git('-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-qm',name);return git('rev-parse','HEAD');}
function scenario(value={}){write(serverState,{repo,...value});}
async function main(){
 fs.mkdirSync(repo,{mode:0o700,recursive:true});fs.mkdirSync(bin,{mode:0o700});process.env.HOME=home;process.env.PATH=bin+path.delimiter+prior.PATH;
 git('init','-q','-b','master');
 for(const name of [...new Set([...Object.keys(require('../deploy/package-publication-stage.cjs').tooling()),'package-release-version.cjs','package-release-inputs.cjs','github-package-contract.cjs','github-package-release.schema.json','customer-installer-manifest.schema.json','customer-installer-windows-manifest.schema.json','package-publication-owner.schema.json','package-publication.cjs','package-publication.schema.json'])])write(path.join(repo,'scripts/deploy',name),fs.readFileSync(path.join(root,'scripts/deploy',name),'utf8'));
 for(const name of ['package-pipeline-config.cjs','package-pipeline-definition.cjs'])write(path.join(repo,'packages/pipeline-app/scripts',name),fs.readFileSync(path.join(root,'packages/pipeline-app/scripts',name),'utf8'));

 fs.mkdirSync(path.join(repo,'node_modules'),{mode:0o700});const pinned=require('node:module').createRequire(path.join(process.env.AGLIT_POLICY_FIXTURE_DEPS||root,'package.json'));assert.equal(pinned('yaml/package.json').version,'2.8.4');fs.symlinkSync(path.dirname(pinned.resolve('yaml/package.json')),path.join(repo,'node_modules/yaml'));write(path.join(repo,'.gitignore'),'node_modules/\n.deploy-state/\nrelease/\n');
 const yaml='version: 1\nname: Desktop\ncache:\n  directory: ~/.aglit-ai/pipelines/desktop-app\nstages:\n  - id: build\n    command: build\n  - id: canary\n    command: deploy:canary\n';
 write(path.join(repo,'packages/desktop-app/.aglit/pipelines.yaml'),yaml);write(path.join(repo,'packages/desktop-app/package.json'),{name:'@aglit-ai/desktop-app',version:'1.0.1'});write(path.join(repo,'packages/desktop-app/code.js'),'first\n');
 const oldParser=path.join(home,'original-27ed-parser.cjs');write(oldParser,execFileSync('git',['show','27ed08bcb727da1f61cc2d7165ccd4d6a405cbe0:packages/pipeline-app/scripts/package-pipeline-definition.cjs'],{cwd:root,encoding:'utf8',env:{...process.env,GIT_NO_LAZY_FETCH:'1'}}));
 const parsed=pinned('yaml').parse(yaml),newParser=require('../../packages/pipeline-app/scripts/package-pipeline-definition.cjs');
 check('actual original 27ed shared YAML parser stays compatible',()=>assert.ok(require(oldParser).parsePipelineConfig(parsed)));
 check('new shared YAML parser stays unchanged',()=>assert.deepEqual(newParser.parsePipelineConfig(parsed),require(oldParser).parsePipelineConfig(parsed)));
 const legacy=commit('Legacy source without Mac policy');check('missing Mac policy stays legacy',()=>assert.equal(macPublicationPolicy(repo,'packages/desktop-app',legacy),null));
 const policyFile=path.join(repo,'packages/desktop-app/.aglit/mac-publication-source-policy.json');write(policyFile,{version:1,policy:'finish-admitted'});
 const source=commit('Original opted-in source'),stateFile=path.join(home,'.aglit-ai/package-cd/state/desktop-mac.json');
 for(const [name,value]of [['unknown field',{version:1,policy:'finish-admitted',bypass:true}],['unknown policy',{version:1,policy:'bypass'}]]){write(policyFile,value);const bad=commit('Invalid policy fixture');check('committed '+name+' denied before admission',()=>assert.throws(()=>macPublicationPolicy(repo,'packages/desktop-app',bad),/Invalid source-committed/));git('reset','--hard',source);}
 fs.unlinkSync(policyFile);fs.symlinkSync('pipelines.yaml',policyFile);const link=commit('Symlink policy fixture');check('nonregular committed Mac policy denied',()=>assert.throws(()=>macPublicationPolicy(repo,'packages/desktop-app',link),/regular committed/));git('reset','--hard',source);
 const target={id:'desktop-mac',package:'packages/desktop-app',directory:repo,platform:'darwin',stages:['canary'],pipelinePlan:targetPipeline(repo,{id:'desktop-mac',package:'packages/desktop-app',pipelineBranch:'',platform:'darwin'},source,[repo])};
 check('Windows ignores Mac-only source policy',()=>assert.equal(targetPipeline(repo,{id:'desktop-win',package:'packages/desktop-app',pipelineBranch:'',platform:'win32'},source,[repo]).sourcePolicy,'latest-relevant'));
 const state={id:target.id,package:target.package,sha:source,signature:'fixture-frozen-plan',phase:'building',sourcePolicyEligible:true};
 const cdConfig=path.join(home,'.aglit-ai/package-cd/config.json'),cdValue={stateDirectory:path.dirname(stateFile),targets:[{id:'desktop-mac',directory:repo,package:'packages/desktop-app',platform:'darwin'}]};write(cdConfig,cdValue);
 const persist=()=>write(stateFile,state);persist();
 check('prepare-only cannot qualify',()=>assert.throws(()=>policy.admit({state,target,stateFile}),/Native build command/));
 check('legacy target keeps latest policy',()=>assert.equal(policy.selected({...target,pipelinePlan:{...target.pipelinePlan,sourcePolicy:'latest-relevant'}}),false));
 const recorder=executionRecorder({state,target,runnerId:'agle',persist,publishRun:async()=>{},publishLog:async()=>{}});
 const childFile=path.join(home,'native-lifecycle.cjs');
 write(childFile,`'use strict';
 const fs=require('node:fs'),path=require('node:path');
 const root=${JSON.stringify(repo)},home=${JSON.stringify(home)},source=process.env.AGLIT_PACKAGE_CD_SOURCE_COMMIT||${JSON.stringify(source)};
 const buildModule=${JSON.stringify(path.join(root,'scripts/deploy/package-build-receipt.cjs'))};
 const retention=${JSON.stringify(path.join(root,'scripts/deploy/package-output-retention.cjs'))};
 // Collection is a separate native job: deny it before any lease/spawn.
 require.cache[retention]={id:retention,filename:retention,loaded:true,exports:{afterBuild:async()=>{throw Error('Fixture intentionally preserves output without collector');}}};
 (async()=>{
 const producer=require(buildModule),files=require(${JSON.stringify(path.join(root,'scripts/deploy/package-receipt-files.cjs'))});
 const handle=await producer.begin({sourceRoot:root,packageName:'desktop-app',platform:'mac',source,version:'1.0.1',stateFile:producer.stateFile(root,'desktop-app'),home});
 const record=JSON.parse(files.read(handle.evidence).bytes),capsule=path.dirname(handle.evidence);
 if(process.argv.includes('--fail-before-publish')){await handle.finish(false);console.log(JSON.stringify({pid:process.pid,id:record.id}));process.exitCode=1;return;}
 const allocations=require(${JSON.stringify(path.join(root,'scripts/deploy/package-output-allocation.cjs'))});
 allocations.allocate(allocations.original(capsule,record.allocationSha256));
 fs.mkdirSync(handle.plannedOutputs.outputDirectory,{mode:0o700});
 const names=require(${JSON.stringify(path.join(root,'scripts/deploy/github-package-contract.cjs'))}).assetNames('1.0.1','mac','desktop-app');
 for(const name of names)fs.writeFileSync(path.join(handle.plannedOutputs.outputDirectory,name),'x',{mode:0o600});
 const built={source,version:'1.0.1',platform:'mac',continuous:true,windowsSigningPolicy:'signed',directory:handle.plannedOutputs.outputDirectory,assets:await producer.assets(handle.plannedOutputs.outputDirectory,'1.0.1','desktop-app','mac')};
 await handle.publish(built);await handle.finish(true);
 console.log(JSON.stringify({pid:process.pid,id:record.id}));
 })().catch(error=>{console.error(error.stack);process.exitCode=1;});`);
 let childResult;
 await recorder.run('build',{},async(begin)=>{
   begin();state.sourceAdmission=policy.admit({state,target,stateFile});persist();
   const env={...process.env,[policy.ENV]:json(state.sourceAdmission),AGLIT_PACKAGE_CD_SOURCE_COMMIT:source};
   const output=await new Promise((resolve,reject)=>{const child=spawn(process.execPath,[childFile],{env,detached:true,stdio:['ignore','pipe','pipe']});let stdout='',stderr='';child.stdout.on('data',b=>stdout+=b);child.stderr.on('data',b=>stderr+=b);child.once('error',reject);child.once('close',(code,signal)=>{if(code!==0)return reject(Error(stderr));childResult={pid:child.pid,code,signal};resolve(stdout);});});
   assert.equal(JSON.parse(output).pid,childResult.pid);assert.throws(()=>policy.publication(repo,'desktop-app','mac',source,JSON.parse(files.read(require('../deploy/package-build-receipt.cjs').stateFileFor(repo,'desktop-app',source,undefined)).bytes)),/command not verified/);
   return {exitCode:childResult.code,signal:childResult.signal};
 });
 await recorder.close();
 const receipt=JSON.parse(files.read(require('../deploy/package-build-receipt.cjs').stateFileFor(repo,'desktop-app',source,undefined)).bytes);
 let admitted=policy.publication(repo,'desktop-app','mac',source,receipt);assert.ok(admitted);
 check('real child close binds selected completed receipt',()=>{assert.equal(state.execution.attempts[0].exitCode,0);assert.equal(admitted.admission.buildAttemptId,state.execution.attempts[0].id);assert.throws(()=>process.kill(childResult.pid,0),e=>e.code==='ESRCH');});
 check('closed reference rejects unknown keys',()=>assert.throws(()=>policy.publication(repo,'desktop-app','mac',source,receipt,{...admitted.reference,extra:true}),/reference/));
 check('wrong receipt rejected',()=>assert.throws(()=>policy.publication(repo,'desktop-app','mac',source,{...receipt,version:'1.0.2'}),/receipt differs/));
 check('another source remains legacy',()=>assert.equal(policy.publication(repo,'desktop-app','mac','b'.repeat(40),receipt),null));
 const contract=require('../deploy/github-package-contract.cjs'),publisher=require('../deploy/github-package-release.cjs');
 const publicReceipt={kind:'aglit-github-release-v1',package:'desktop-app',platform:'mac',version:receipt.version,sourceCommit:source,assets:receipt.assets.map(row=>({...row,sha512:crypto.createHash('sha512').update('x').digest('base64')}))};
 const opId=crypto.randomUUID(),workspace=path.join(repo,'release','github-stage-'+opId),inputFile=path.join(workspace,'publication-input.json'),authorityFile=path.join(workspace,'publication-authority.json');
 const stageEvidence=path.join(home,'.aglit-ai/release-artifacts/.package-publication-staging',opId,'operation.json');
 const stageRecord={kind:'aglit-package-publication-stage-v1',state:'publication-pending',id:opId,sourceRoot:repo,sourceRevision:source,requestedSource:source,workspace,packageName:'desktop-app',platform:'mac',releaseVersion:receipt.version,owner:{pid:process.pid,uid:process.getuid()},nativeChildren:[{pid:childResult.pid,status:0,signal:null,error:false,isolatedProcessGroup:true,groupAbsent:true}]};write(stageEvidence,stageRecord);
 const input={kind:'aglit-native-package-publication-v1',operationId:opId,package:'desktop-app',channel:'canary',platform:'mac',source,version:receipt.version,receiptSha256:hash(json(publicReceipt)),sourceRoot:repo,directory:path.join(workspace,'artifacts'),stageEvidence,stageEvidenceSha256:files.read(stageEvidence).sha256,receipt:publicReceipt};
 check('legacy publication input remains closed and accepted',()=>assert.equal(publisher.parsePublicationInput(input),input));
 check('qualified publication input accepts exact optional reference',()=>assert.ok(publisher.parsePublicationInput({...input,sourceAdmission:admitted.reference})));
 check('publication input rejects unknown optional field',()=>assert.throws(()=>publisher.parsePublicationInput({...input,unknown:true}),/native-publication-input/));
 check('publication input rejects malformed optional reference',()=>assert.throws(()=>publisher.parsePublicationInput({...input,sourceAdmission:{...admitted.reference,unknown:true}}),/native-publication-input/));
 const binding={packageName:input.package,channel:input.channel,platform:input.platform,source,version:input.version,receiptSha256:input.receiptSha256,operationId:opId};
 const configPath=path.join(home,'owner-config.json');write(configPath,{commandCredentialPath:path.join(home,'unused-role'),ingressCredentialPath:path.join(home,'unused-ingress')});
 async function incomplete(value,expected){write(inputFile,value);write(authorityFile,{kind:'aglit-native-package-publication-owner-v1',input:inputFile,inputSha256:files.read(inputFile).sha256,configPath,binding,ownerNonce:'a'.repeat(64),owner:{pid:process.pid,birth:'fixture-live-owner'},createdAt:Date.now()});write(path.join(workspace,'publication-verification-result.json'),{kind:'aglit-native-package-publication-verification-v1',binding,receiptSha256:input.receiptSha256});for(const name of ['publication-child.json','publication-verification-child.json'])write(path.join(workspace,name),{kind:'aglit-native-package-publication-child-v1',ownerPid:process.pid,nativeOwnerPid:childResult.pid,nativeOwnerBirth:'fixture-closed-child',writerPid:childResult.pid,writerBirth:'fixture-closed-child',platform:'darwin',group:childResult.pid});await assert.rejects(require('../deploy/package-publication-owner.cjs').incompleteDraft(authorityFile,1,false),expected);}
 await incomplete(input,/package-publication-incomplete-draft-producer/);results.push('actual unqualified producer path denied before native/network');
 await incomplete({...input,sourceAdmission:admitted.reference},/package-publication-native-closure-held/);results.push('actual admitted canonical producer reaches native live-owner denial before network');
 // Exercise the exact private path guard without exposing an authority seam.
 const ownerSource=fs.readFileSync(path.join(root,'scripts/deploy/package-publication-owner.cjs'),'utf8');
 const guardSource=ownerSource.slice(ownerSource.indexOf(' const captures=',ownerSource.indexOf('async function incompleteDraft(')),ownerSource.indexOf(' need(workspace===',ownerSource.indexOf('async function incompleteDraft(')));
 assert.ok(guardSource.includes('const savedAttempt=')&&guardSource.includes('config.stateDirectory'));
 const guard=new Function('input','sourceAdmission','read','path','os','execFileSync','need',guardSource+';return assertProducer;');
 const sourceGuard=(value=input,proof=admitted)=>guard(value,proof,file=>JSON.parse(files.read(file).bytes),path,os,execFileSync,files.need);
 const oldOwner=execFileSync('git',['show','ccd107e6081287f23feb293e9cb629b4f5dff885:scripts/deploy/package-publication-owner.cjs'],{cwd:root,encoding:'utf8',env:{...process.env,GIT_NO_LAZY_FETCH:'1'}});
 const oldPathGuard=oldOwner.split('\n').find(line=>line.startsWith(' need(path.dirname(path.dirname(input.sourceRoot))===captures'));
 assert.ok(oldPathGuard);check('original saved-attempt-only guard rejects genuine configured producer',()=>assert.throws(()=>new Function('input','captures','path','need',oldPathGuard)(input,path.join(home,'.aglit-ai/package-cd/state/build-attempts/desktop-mac'),path,files.need)));
 check('exact private producer guard accepts genuine immutable build proof',()=>sourceGuard());
 const retainedProducerCheck=sourceGuard();write(path.join(repo,'packages/desktop-app/code.js'),'changed-after-admission');check('producer changes after initial admission deny later closure checks',()=>assert.throws(()=>retainedProducerCheck(),/producer/));git('checkout','--','packages/desktop-app/code.js');
 check('exact saved-attempt branch stays accepted without producer proof',()=>sourceGuard({...input,sourceRoot:path.join(home,'.aglit-ai/package-cd/state/build-attempts/desktop-mac',crypto.randomUUID(),'source')},null));
 check('arbitrary source root without proof stays denied',()=>assert.throws(()=>sourceGuard({...input,sourceRoot:home},null),/producer/));
 for(const [name,patch]of [['wrong target',{targetId:'desktop-other'}],['wrong state path',{stateFile:path.join(home,'other.json')}],['wrong root',{sourceRoot:home}],['wrong source',{source:'b'.repeat(40)}]])check(name+' producer proof denied',()=>assert.throws(()=>sourceGuard(input,{...admitted,admission:{...admitted.admission,...patch}}),/producer/));
 write(cdConfig,{...cdValue,targets:[{...cdValue.targets[0],directory:home}]});check('wrong configured producer denied',()=>assert.throws(()=>sourceGuard(),/producer/));write(cdConfig,cdValue);
 write(path.join(repo,'packages/desktop-app/code.js'),'dirty');check('dirty original producer denied',()=>assert.throws(()=>sourceGuard(),/producer/));git('checkout','--','packages/desktop-app/code.js');
 const stateBytes=fs.readFileSync(stateFile);state.execution.run.id=crypto.randomUUID();persist();check('real source proof rejects changed native run',()=>assert.throws(()=>policy.publication(repo,'desktop-app','mac',source,publicReceipt,admitted.reference),/run differs/));fs.writeFileSync(stateFile,stateBytes);state.execution.run.id=JSON.parse(stateBytes).execution.run.id;

 scenario();
 const portFile=path.join(home,'port');
 worker=new Worker(path.join(__dirname,'check-admitted-source-publication-http.cjs'),{workerData:{state:serverState,port:portFile}});
 for(let i=0;!fs.existsSync(portFile)&&i<100;i++)await new Promise(r=>setTimeout(r,10));const port=Number(fs.readFileSync(portFile));
 write(path.join(bin,'gh'),'#!'+process.execPath+'\nfetch("http://127.0.0.1:'+port+'/gh?args="+encodeURIComponent(JSON.stringify(process.argv.slice(2)))).then(async r=>{const v=await r.json();process.stdout.write(v.stdout);process.stderr.write(v.stderr);process.exitCode=v.status}).catch(()=>process.exitCode=1);\n');fs.chmodSync(path.join(bin,'gh'),0o700);
 check('same master accepted for legacy',()=>latestSourceAdmission('desktop-app','mac',source));
 write(path.join(repo,'packages/desktop-app/code.js'),'second\n');const next=commit('Relevant successor');
 check('relevant descendant blocks legacy',()=>assert.throws(()=>latestSourceAdmission('desktop-app','mac',source),/source-superseded/));
 check('qualified freshness function accepts frozen source at each boundary',()=>{for(const boundary of ['stage','first-write','receipt-upload','draft-exposure','os-pointer']){latestSourceAdmission('desktop-app','mac',source,admitted);assert.equal(admitted.admission.source,source,boundary);}});
 // Real shipping stage admission and mutation orchestration, with only the
 // external native-owner/central-authority collaborators replaced by fixtures.
 // This does not claim native inspector, signature or publication authority.
 const localFile=path.join(repo,'scripts/deploy/github-package-release.cjs'),localModule=new (require('node:module').Module)(localFile,module);localModule.filename=localFile;localModule.paths=require('node:module').Module._nodeModulePaths(path.dirname(localFile));
 // This source-policy fixture does not claim real Keychain readiness.
 localModule.require=name=>name==='node:child_process'?{...require('node:child_process'),execFileSync(command,args,options){if(command===process.execPath&&args?.[1]==='--preflight-mac')return'{"ready":true}';return execFileSync(command,args,options);}}:require('node:module').Module.prototype.require.call(localModule,name);
 localModule._compile(fs.readFileSync(localFile,'utf8'),localFile);const localPublisher=localModule.exports;
 check('shipping module exposes no admitted-writer authority seam',()=>assert.equal(Object.hasOwn(localPublisher,'writeAdmittedPublication'),false));
 const fixtureModule=new (require('node:module').Module)(localFile,module);fixtureModule.filename=localFile;fixtureModule.paths=require('node:module').Module._nodeModulePaths(path.dirname(localFile));
 // Append a fixture-only export in memory. Shipping bytes and Git stay intact.
 fixtureModule._compile(fs.readFileSync(localFile,'utf8')+'\nmodule.exports.__fixtureWriteAdmittedPublication=writeAdmittedPublication;\n',localFile);
 const writeFixture=fixtureModule.exports.__fixtureWriteAdmittedPublication;
 const stageModule=require(path.join(repo,'scripts/deploy/package-publication-stage.cjs')),prepare=stageModule.prepare;
 stageModule.prepare=async()=>{throw Error('fixture-before-native-stage');};
 const options={'--source':source,'--version':receipt.version,'--release-dir':receipt.directory,'--channel':'canary'};
 git('reset','--hard',source);scenario({headOverride:next});
 await assert.rejects(localPublisher.stage('desktop-app','mac',options),/fixture-before-native-stage/);results.push('actual qualified stage reaches native reservation boundary');
 const selectorFile=admitted.reference.file;fs.renameSync(selectorFile,selectorFile+'.held');
 try{await assert.rejects(localPublisher.stage('desktop-app','mac',options),/source-superseded/);results.push('actual legacy stage denies before native reservation');}finally{fs.renameSync(selectorFile+'.held',selectorFile);}
 stageModule.prepare=prepare;admitted=policy.publication(repo,'desktop-app','mac',source,receipt);
 const output=input.directory;fs.mkdirSync(output,{recursive:true,mode:0o700});
 for(const a of publicReceipt.assets)fs.writeFileSync(path.join(output,a.name),'x',{mode:0o600});
 fs.writeFileSync(path.join(output,'github-release-mac.json'),json(publicReceipt),{mode:0o600});fs.writeFileSync(path.join(output,'latest-mac.yml'),contract.updater(publicReceipt),{mode:0o600});
 const assets=await files.holdAssets(output,contract.releaseAssetNames(receipt.version,'mac','desktop-app'),65536),stage={workspace,assets:assets.assets};assets.close();
 const ownerModule=require(path.join(repo,'scripts/deploy/package-publication-owner.cjs')),authorize=ownerModule.authorizePackagePublication;
 let authorityCalls=0;
 ownerModule.authorizePackagePublication=()=>{authorityCalls++;return{authorized:true};}; // Fixture only; no credential or coordinator request.
 scenario();await assert.rejects(localPublisher.writeNativePublication(inputFile,authorityFile,{policyAdmission:{assertUnchanged(){}}}),/native-publication-stage/);assert.equal(authorityCalls,0);assert.equal(JSON.parse(fs.readFileSync(serverState)).mutations,undefined);results.push('fake caller context cannot bypass actual native input admission');
 try{
  for(const [boundary,previous]of [['first-write',null],['receipt-upload','first-write'],['draft-exposure','receipt-upload'],['os-pointer','draft-exposure']])for(const qualified of [false,true]){
   scenario({headOverride:previous?source:next,nextSource:next,advanceAfter:previous,stop:boundary});
   const native={input,stage,policyAdmission:qualified?admitted:undefined,assertUnchanged:()=>{if(qualified)admitted.assertUnchanged();},close:()=>{}};
   await assert.rejects(writeFixture(native,inputFile,authorityFile),error=>qualified?String(error.stderr).includes('fixture-stopped-at-boundary'):/source-superseded/.test(error.message));
   const observed=JSON.parse(fs.readFileSync(serverState));assert.equal(Boolean(observed.attempts?.includes(boundary)),qualified,boundary);
   results.push('actual writer '+boundary+': '+(qualified?'qualified reaches mutation after newer commit':'legacy blocks mutation after newer commit'));
  }
 }finally{ownerModule.authorizePackagePublication=authorize;git('reset','--hard',next);scenario();}
 state.phase='paused';persist();
 check('disabled gate retains admitted run and queues newest',()=>{const run=state.execution.run.id;assert.equal(policy.observeSuccessor(state,target,next,true),true);assert.equal(state.queuedSource,next);assert.equal(state.phase,'paused');assert.equal(state.sha,source);assert.equal(state.execution.run.id,run);assert.notEqual(state.observedSha,next);});
 write(path.join(repo,'packages/desktop-app/code.js'),'third\n');const newest=commit('Newest successor');
 check('successor coalesces without changing observed cursor',()=>{policy.observeSuccessor(state,target,newest,true);assert.equal(state.queuedSource,newest);assert.notEqual(state.observedSha,newest);});
 scenario({capped:true});check('qualified capped comparison denied',()=>assert.throws(()=>latestSourceAdmission('desktop-app','mac',source,admitted),/diff-unavailable/));
 scenario({diverged:true});check('qualified diverged ancestry denied',()=>assert.throws(()=>latestSourceAdmission('desktop-app','mac',source,admitted),/diff-unavailable/));
 scenario({racing:true});check('qualified unstable master denied',()=>assert.throws(()=>latestSourceAdmission('desktop-app','mac',source,admitted),/head-changed/));
 scenario({unknown:true});check('qualified unknown head denied',()=>assert.throws(()=>latestSourceAdmission('desktop-app','mac',source,admitted),/head-unavailable/));
 scenario();write(path.join(repo,'packages/desktop-app/code.js'),'first\n');commit('Revert relevant changes');
 check('net revert accepts legacy candidate',()=>latestSourceAdmission('desktop-app','mac',source));
 write(path.join(repo,'docs/note.md'),'unrelated\n');commit('Unrelated source');check('unrelated descendant accepted',()=>latestSourceAdmission('desktop-app','mac',source));
 git('mv','packages/desktop-app/code.js','docs/renamed.js');commit('Rename out of release scope');check('rename old path remains relevant',()=>assert.throws(()=>latestSourceAdmission('desktop-app','mac',source),/superseded/));
 const originalStateBytes=fs.readFileSync(stateFile);state.execution.attempts[0].status='blocked';persist();check('failed command cannot qualify saved build',()=>assert.throws(()=>policy.publication(repo,'desktop-app','mac',source,receipt),/command not verified/));fs.writeFileSync(stateFile,originalStateBytes);state.execution.attempts[0].status='succeeded';
 const admissionBytes=fs.readFileSync(state.sourceAdmission.file);fs.writeFileSync(state.sourceAdmission.file,json({...JSON.parse(admissionBytes),signature:'tampered'}));check('immutable native admission tamper denied',()=>assert.throws(()=>policy.publication(repo,'desktop-app','mac',source,receipt),/admission changed/));fs.writeFileSync(state.sourceAdmission.file,admissionBytes);
 const selected=require('../deploy/package-build-receipt.cjs').stateFileFor(repo,'desktop-app',source,undefined),preimage=fs.readFileSync(selected);fs.writeFileSync(selected,json({...receipt,version:'1.0.2'}));check('changed selected receipt denies held publication',()=>assert.throws(()=>admitted.assertUnchanged(),/changed/));fs.writeFileSync(selected,preimage);
 git('reset','--hard',source);
 write(path.join(repo,'docs/retry-cohort.md'),'fresh failed-before-selection cohort\n');let retrySource=commit('Fresh retry cohort');
 const retryFile=path.join(home,'state/retry.json'),retryState={id:target.id,package:target.package,sha:retrySource,signature:'retry-frozen-plan',phase:'building',sourcePolicyEligible:true},saveRetry=()=>write(retryFile,retryState);
 let retries=executionRecorder({state:retryState,target,runnerId:'agle',persist:saveRetry,publishRun:async()=>{},publishLog:async()=>{}});let failedNative;
 async function retryAttempt(fail,qualify=true){return retries.run('build',{},async begin=>{begin();delete retryState.sourceAdmission;saveRetry();if(qualify){retryState.sourceAdmission=policy.admit({state:retryState,target,stateFile:retryFile});saveRetry();}
 const env={...process.env,AGLIT_PACKAGE_CD_SOURCE_COMMIT:retrySource};delete env[policy.ENV];if(qualify)env[policy.ENV]=json(retryState.sourceAdmission);
 const result=await new Promise((resolve,reject)=>{const child=spawn(process.execPath,[childFile,...(fail?['--fail-before-publish']:[])],{env,detached:true,stdio:['ignore','pipe','pipe']});let out='',err='';child.stdout.on('data',b=>out+=b);child.stderr.on('data',b=>err+=b);child.once('error',reject);child.once('close',(exitCode,signal)=>{try{resolve({...JSON.parse(out),exitCode,signal});}catch{reject(Error(err));}});});
 if(fail){failedNative=result;const e=Error('isolated native build failed');Object.assign(e,{packageCommandExitCode:result.exitCode,packageCommandSignal:result.signal,packageCommandClosed:true});throw e;}assert.equal(result.exitCode,0);return result;
 });}
 await assert.rejects(retryAttempt(true),/isolated native build failed/);const failedRef={...retryState.sourceAdmission},failedProof=files.read(failedRef.file),failedOperation=path.join(home,'.aglit-ai/release-artifacts/.package-operations-desktop-app',failedNative.id,'operation.json'),failedBytes=files.read(failedOperation);
 assert.equal(retryState.execution.attempts[0].status,'blocked');await retryAttempt(false);const retryReceipt=JSON.parse(files.read(require('../deploy/package-build-receipt.cjs').stateFileFor(repo,'desktop-app',retrySource,undefined)).bytes),retryProof=policy.publication(repo,'desktop-app','mac',retrySource,retryReceipt);
 check('actual failed build then normal retry gets fresh immutable proof',()=>{assert.ok(retryProof);assert.notEqual(retryState.sourceAdmission.file,failedRef.file);assert.equal(retryState.execution.attempts.length,2);assert.equal(retryState.execution.attempts[1].status,'succeeded');files.unchanged(failedRef.file,failedProof);files.unchanged(failedOperation,failedBytes);});
 write(path.join(repo,'docs/retry-cohort.md'),'fresh legacy cohort\n');retrySource=commit('Fresh legacy cohort');await retries.close();retryState.sha=retrySource;delete retryState.execution;saveRetry();retries=executionRecorder({state:retryState,target,runnerId:'agle',persist:saveRetry,publishRun:async()=>{},publishLog:async()=>{}});
 await retryAttempt(false,false);const legacyReceipt=JSON.parse(files.read(require('../deploy/package-build-receipt.cjs').stateFileFor(repo,'desktop-app',retrySource,undefined)).bytes);
 check('actual unqualified retry clears stale proof and stays legacy',()=>{assert.equal(retryState.sourceAdmission,undefined);assert.equal(policy.publication(repo,'desktop-app','mac',retrySource,legacyReceipt),null);assert.equal(policy.controllerAdmission(retryState,target),false);files.unchanged(failedRef.file,failedProof);files.unchanged(failedOperation,failedBytes);});await retries.close();
 console.log(JSON.stringify({passed:results.length,cases:results,nativeChild:childResult,scope:'actual begin/publish/finish and native child closure with synthetic tiny artifacts; retention collector denied before lease; Git/HTTP fixtures; no packaging/signing/public authority/live state'},null,2));
}
main().catch(error=>{console.error(error.stack);process.exitCode=1;}).finally(async()=>{if(worker)await worker.terminate();for(const [k,v]of Object.entries({HOME:prior.HOME,PATH:prior.PATH,[policy.ENV]:prior.env})){if(v===undefined)delete process.env[k];else process.env[k]=v;}fs.rmSync(home,{recursive:true,force:true});});
