'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto'),vm=require('node:vm'),{createRequire}=require('node:module');
const file=path.join(__dirname,'npm-desktop-runtime-release.cjs'),ownRequire=createRequire(file),realNpm=require('./npm-publishing-client.cjs');
const hash=bytes=>crypto.createHash('sha256').update(bytes).digest('hex'),integrity=bytes=>'sha512-'+crypto.createHash('sha512').update(bytes).digest('base64');
function fixture({baseline=false,pending=false,wrongIntegrity=false,wrongCompany=false,unknownUpload=false,closedAttempt=false,revokeAtWait=false,interruptAfterPromotion=false,pipelineScope=true,supportedNativeContext=false,revokePublisherBeforeDelete=false,overlap=false,windowsFixture=false,lagLastPart=false}={}){
 const home=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'runtime-publication-'));fs.chmodSync(home,0o700);
 const nativeVersion='5.0.999',source='a'.repeat(40),version=nativeVersion+'-runtime.darwin-arm64',directory=path.join(home,'.aglit-ai/pipelines/staging/npm-runtime-mac',nativeVersion);
 fs.mkdirSync(directory,{recursive:true,mode:0o700});
 const uploads=[],promotions=[],events=[],records=new Map(),tags=new Map(),timers=[];let visible=lagLastPart,qvisible=false,partVisible=!lagLastPart,closedChecks=0,revoked=false,unknown=unknownUpload;
 let interrupted=false;const realFiles=ownRequire('./package-receipt-files.cjs'),selectedFiles={...realFiles,exclusive(file,...args){if(interruptAfterPromotion&&!interrupted&&file.endsWith('-published-canary.json')){interrupted=true;throw Error('FIXTURE_INTERRUPTED_AFTER_VERIFIED_PROMOTION');}return realFiles.exclusive(file,...args);}};
 const context={built:{version:nativeVersion,source,platform:'mac',windowsSigningPolicy:'signed'},held:{sha256:'b'.repeat(64)},admission:{fixture:true},assert(){assert(!revoked,'Original native/source custody revoked');}};
 let publisherChecks=0;context.admission.assertUnchanged=()=>{publisherChecks++;assert(!(revokePublisherBeforeDelete&&publisherChecks>=2),'Original publisher command was cancelled or replaced');};
 const registrySource=fs.readFileSync(path.join(__dirname,'npm-runtime-readiness.cjs'),'utf8'),registryModule={exports:{}};
 const fakeFetch=async url=>{
  const target=new URL(url);assert.equal(target.hostname,'registry.npmjs.org');
  if(target.pathname==='/-/whoami')return new Response(JSON.stringify({username:'aglit-ai-dev'}));
  if(target.pathname.startsWith('/fixture-tarballs/')){const selected=decodeURIComponent(target.pathname.split('/').at(-1).slice(0,-4));assert(records.has(selected));return new Response(records.get(selected).bytes);}
  const selector=decodeURIComponent(target.pathname.split('/').at(-1)),selected=tags.get(selector)||selector,row=records.get(selected);
  events.push(['read',selector]);
  if(!row||!partVisible&&selected.endsWith('.part-01')||!(selected.endsWith('.qualification')?qvisible:visible))return new Response('',{status:404});
  return new Response(JSON.stringify({...row.manifest,_npmUser:{name:wrongCompany?'other-publisher':'aglit-ai-dev',email:'developers@aglit.ai'},dist:{integrity:wrongIntegrity&&selected.endsWith('.part-00')?'sha512-'+Buffer.alloc(64,9).toString('base64'):row.integrity,tarball:'https://registry.npmjs.org/fixture-tarballs/'+encodeURIComponent(selected)+'.tgz'}}));
 };
 function delay(resolve,ms){
  timers.push(ms);events.push(['wait',ms]);if(revokeAtWait)revoked=true;
  if(baseline){assert.equal(uploads.length,1,'Legacy loop waits before second upload');throw Error('REPRODUCED_HEAD_OF_LINE_WAIT');}
  if(!qvisible&&uploads.some(item=>item.endsWith('.qualification'))){assert.equal(promotions.length,0);assert(visible);qvisible=true;}
  else {assert.equal([...records.keys()].filter(item=>!item.endsWith('.qualification')).length,3,'All parts and descriptor upload before propagation wait');assert.equal(fs.existsSync(path.join(directory,'qualification')),false,'No qualification exists before every package is public');if(!pending){visible=true;partVisible=true;}}
  queueMicrotask(resolve);
 }
 vm.runInNewContext(registrySource,{module:registryModule,exports:registryModule.exports,require:createRequire(path.join(__dirname,'npm-runtime-readiness.cjs')),Buffer,URL,AbortSignal,Response,TypeError,console:{log(){}},setTimeout:delay,fetch:fakeFetch});
 let uploading=false;
 const firstUpload=Promise.withResolvers(), nextPrepared=Promise.withResolvers();
 const publisherConsole={warn(){},log(line){
  const event=JSON.parse(line);
  if(overlap&&event.phase==='npm-runtime-package-prepared'&&event.version.endsWith('.part-01')){
   assert(uploading,'The following part must pass privacy and integrity inspection during the first registry write');
   nextPrepared.resolve();
  }
 }};
 const npm={...realNpm,async runAsync(_packageRoot,args,options){
  if(args[0]==='pack'){
   assert.equal(fs.readFileSync(options.env.NPM_CONFIG_USERCONFIG,'utf8'),'registry=https://registry.npmjs.org/\n');
   const overlapPart=overlap&&path.basename(options.cwd)==='part-01';
   if(overlapPart)await firstUpload.promise;
   return realNpm.runAsync(_packageRoot,args,options);
  }
  assert.equal(args[0],'publish');assert.equal(args[1],'.');assert(!uploading,'Registry writes must stay serial');uploading=true;
  try {
   await Promise.resolve();
   const manifest=JSON.parse(fs.readFileSync(path.join(options.cwd,'package.json')));
   const tarballs=fs.readdirSync(options.cwd).filter(name=>name.endsWith('.tgz')&&name!=='registry-source.tgz');
   assert.equal(tarballs.length,1);const bytes=fs.readFileSync(path.join(options.cwd,tarballs[0]));assert(!records.has(manifest.version),'An accepted immutable version must never be reuploaded');
   if(manifest.version.endsWith('.qualification')){assert(visible,'Qualification upload requires all parts public');assert(qvisible===false);}
   assert(fs.readFileSync(options.env.NPM_CONFIG_USERCONFIG,'utf8').includes('npm_'+ 'x'.repeat(30)));events.push(['upload',manifest.version]);uploads.push(manifest.version);
   if(overlap&&uploads.length===1){firstUpload.resolve();await nextPrepared.promise;}
   if(unknown){unknown=false;throw Error('RELEASE_NPM_COMMAND_FAILED');}
   const digest=integrity(bytes);records.set(manifest.version,{manifest,bytes,integrity:digest});
   return JSON.stringify({[manifest.name]:{id:manifest.name+'@'+manifest.version,name:manifest.name,version:manifest.version,integrity:digest}});
  } finally {uploading=false;}
 },run(packageRoot,args,options){
  if(args.includes('dist-tag')){assert(qvisible);assert(visible);promotions.push(args);tags.set(args[args.indexOf('add')+2],args[args.indexOf('add')+1].slice('@aglit-ai/cli@'.length));return '';}
  assert.equal(args[0],'pack');return realNpm.run(packageRoot,args,options);
 }};
 let code=fs.readFileSync(file,'utf8');
 if(baseline){const before=code;code=code.replace('context.built.platform, true, result.value','context.built.platform, false, result.value');assert.notEqual(code,before);}
 const module={exports:{}};
 vm.runInNewContext(code+`\nwithOriginal=async(channel,options,action)=>action(__fixtureContext);module.exports.fixture={publishOriginal,publishPackage,waitPublishedPackages,prepare,savePackage,payload,packageManifest};`,{module,exports:module.exports,__dirname,process:windowsFixture?{...process,platform:'win32',arch:'x64'}:process,Buffer,URL,AbortSignal,console:overlap?publisherConsole:{log(){},warn(){}},setTimeout:delay,fetch:fakeFetch,__fixtureContext:context,require:id=>id==='./customer-controller-windows-custody.cjs'&&windowsFixture?{createPrivateWindowsDirectories(paths){for(const directory of paths)fs.mkdirSync(directory,{mode:0o700});}}:id==='./package-receipt-files.cjs'?selectedFiles:id==='node:os'?{...os,homedir:()=>home}:id==='./npm-runtime-readiness.cjs'?registryModule.exports:id==='./npm-publishing-client.cjs'?npm:id==='./release-privacy-policy.cjs'?{readPolicy:()=>({version:1,privateLiterals:['never-public-fixture-owner']})}:id==='../dev/deployer-secrets.cjs'?{describeSecret:()=>({revision:'fixture-native-credential'}),readSecretText:()=> 'npm_'+ 'x'.repeat(30)}:id==='./pipeline-publication-source-admission.cjs'?{isAdmittedPipelinePublication:cap=>pipelineScope&&cap===context.admission,admitPipelinePublication:()=>supportedNativeContext?context.admission:undefined,assertClosedPublisherAttempts(){closedChecks++;assert(closedAttempt,'Original native publication attempt closure is unknown');return 1;}}:ownRequire(id)});
 const api=module.exports.fixture,bytes=[Buffer.from('first inspected native archive part'),Buffer.from('second inspected native archive part')],archiveBytes=Buffer.concat(bytes),archive={name:'desktop.zip',size:archiveBytes.length,sha256:hash(archiveBytes),sha512:crypto.createHash('sha512').update(archiveBytes).digest('base64')};
 const runtime={kind:'aglit-cli-desktop-runtime-v3',platform:'mac',version:nativeVersion,sourceCommit:source,archive,chunks:[]},packages=[];
 bytes.forEach((bytes,index)=>{const suffix=String(index).padStart(2,'0'),selected=version+'.part-'+suffix,partDirectory=path.join(directory,'part-'+suffix);fs.mkdirSync(partDirectory,{mode:0o700});const content=api.payload(partDirectory,'runtime/part.bin',bytes);packages.push(api.savePackage(partDirectory,'part',api.packageManifest(selected,'mac','Aglit Desktop runtime archive part',content.path),content));runtime.chunks.push({package:'@aglit-ai/cli',version:selected,installName:'@aglit-ai/desktop-runtime-darwin-arm64-part-'+suffix,file:content.path,size:bytes.length,sha256:hash(bytes),sha512:crypto.createHash('sha512').update(bytes).digest('base64')});});
 const descriptorDirectory=path.join(directory,'descriptor');fs.mkdirSync(descriptorDirectory,{mode:0o700});const content=api.payload(descriptorDirectory,'runtime/desktop-runtime.json',Buffer.from(JSON.stringify(runtime,null,2)+'\n'));
 packages.push(api.savePackage(descriptorDirectory,'descriptor',api.packageManifest(version,'mac','Signed Aglit Desktop runtime',content.path,{dependencies:Object.fromEntries(runtime.chunks.map(part=>[part.installName,'npm:@aglit-ai/cli@'+part.version]))}),content));
 const names=require('./github-package-contract.cjs').assetNames(nativeVersion,'mac','desktop-app');const inspection={kind:'aglit-github-release-v1',package:'desktop-app',platform:'mac',version:nativeVersion,sourceCommit:source,assets:names.map((name,index)=>({name,size:index===1?archive.size:1,sha256:index===1?archive.sha256:'c'.repeat(64),sha512:index===1?archive.sha512:Buffer.alloc(64,3).toString('base64')}))};context.built.assets=inspection.assets;
 const plan={kind:'aglit-npm-runtime-plan-v1',directory,sourceCommit:source,buildReceiptSha256:context.held.sha256,inspection,runtime,packages};fs.writeFileSync(path.join(path.dirname(directory),nativeVersion+'.json'),JSON.stringify(plan,null,2)+'\n',{mode:0o600});
 return {home,directory,packages,uploads,promotions,events,timers,records,api,context,get closedChecks(){return closedChecks;},publish:()=>api.publishOriginal(context,'canary'),setVisible(){visible=true;},setPending(value){pending=value;},setClosed(value){closedAttempt=value;},revoke(){revoked=true;},close(){fs.rmSync(home,{recursive:true,force:true});}};
}
test('reproduces old first-part propagation wait before second immutable upload',async()=>{const f=fixture({baseline:true});try{await assert.rejects(f.publish(),/REPRODUCED_HEAD_OF_LINE_WAIT/);assert.equal(f.uploads.length,1);assert.equal(f.promotions.length,0);}finally{f.close();}});
test('Windows staging can prepare from sealed build bytes without native inspection', async () => {
  const f = fixture({windowsFixture: true});
  try {
    const release = require('./github-package-contract.cjs');
    const contract = require('./npm-runtime-contract.cjs');
    const context = f.context;
    context.staging = true;
    const built = context.built;
    built.platform = 'win';
    built.aglitDesktopEnvironment = require('../../packages/desktop-app/shared/desktop-environment.cjs').descriptor('staging');
    built.windowsSigningPolicy = 'unsigned-user-accepted';
    built.directory = f.home;
    const bytes = Buffer.from('sealed staging artifact bytes');
    built.assets = release.assetNames(built.version, 'win', 'desktop-app', built.aglitDesktopEnvironment)
      .map(name => {
        fs.writeFileSync(path.join(f.home, name), bytes);
        return {name, size: bytes.length, sha256: hash(bytes)};
      });
    const {plan} = await f.api.prepare(context, false, true);
    assert.equal(plan.inspection.kind, contract.windowsStagingCustodyKind);
    assert.equal(plan.runtime.archive.sha256, hash(bytes));
    assert.throws(() => release.parseReceipt(plan.inspection), /closed-inspection-receipt/);
    assert.throws(() => contract.runtimeEvidence({...plan.inspection, aglitDesktopEnvironment: undefined}), /STAGING_BUILD_CUSTODY/);
  } finally { f.close(); }
});
test('actual sequential uploads precede shared visibility wait; qualification and promotion wait for complete public graph',async()=>{const f=fixture();try{await f.publish();assert.equal(f.uploads.length,4);assert.equal(f.promotions.length,1);const firstWait=f.events.findIndex(event=>event[0]==='wait'),uploadsBefore=f.events.slice(0,firstWait).filter(event=>event[0]==='upload');assert.equal(uploadsBefore.length,3);assert.equal(f.timers.length,2);assert.equal(fs.existsSync(f.directory),false,'Only normal successful cleanup retires generated staging');}finally{f.close();}});
test('packs and verifies a second part during the first upload while registry writes stay serial',{timeout:15000},async()=>{const f=fixture({overlap:true});try{await f.publish();assert.equal(f.uploads.length,4);assert.equal(f.promotions.length,1);}finally{f.close();}});
test('retained accepted but unavailable packages never reupload, including repeated pending resume',async()=>{const f=fixture({pending:true});try{await assert.rejects(f.publish(),/ACCEPTED_AVAILABILITY_PENDING/);assert.equal(f.uploads.length,3);for(const item of f.packages)assert.equal(JSON.parse(fs.readFileSync(path.join(item.directory,'publication.json'))).accepted,true);await assert.rejects(f.publish(),/ACCEPTED_AVAILABILITY_PENDING/);assert.equal(f.uploads.length,3);assert.equal(f.closedChecks,0);assert.equal(f.promotions.length,0);f.setPending(false);f.setVisible();await f.publish();assert.equal(f.uploads.length,4,'Only qualification is newly uploaded');assert.equal(f.promotions.length,1);}finally{f.close();}});
for(const [name,options,pattern]of [['integrity',{wrongIntegrity:true},/PUBLIC_INTEGRITY/],['company',{wrongCompany:true},/COMPANY_PUBLISHER/]])test('public '+name+' mismatch blocks qualification and tag',async()=>{const f=fixture(options);try{await assert.rejects(f.publish(),pattern);assert.equal(f.uploads.length,3);assert.equal(fs.existsSync(path.join(f.directory,'qualification')),false);assert.equal(f.promotions.length,0);}finally{f.close();}});
test('unknown failed native publication stays unaccepted and retry requires original closed attempt proof',async()=>{const f=fixture({unknownUpload:true});try{await assert.rejects(f.publish(),/RELEASE_NPM_COMMAND_FAILED/);assert.equal(f.uploads.length,1);assert.equal(JSON.parse(fs.readFileSync(path.join(f.packages[0].directory,'publication.json'))).accepted,false);await assert.rejects(f.publish(),/closure is unknown/);assert.equal(f.uploads.length,1);assert.equal(f.closedChecks,1);assert.equal(f.promotions.length,0);}finally{f.close();}});

test('only positive original closed-attempt proof permits retry of an unaccepted native upload',async()=>{const f=fixture({unknownUpload:true});try{await assert.rejects(f.publish(),/RELEASE_NPM_COMMAND_FAILED/);await assert.rejects(f.publish(),/closure is unknown/);assert.equal(f.uploads.length,1);f.setClosed(true);await f.publish();assert.equal(f.closedChecks,2);assert.equal(f.uploads.length,5);assert.equal(f.promotions.length,1);}finally{f.close();}});
test('custody loss during shared propagation wait prevents qualification and leaves no token in package configs',async()=>{const f=fixture({revokeAtWait:true});try{await assert.rejects(f.publish(),/custody revoked/);assert.equal(f.uploads.length,3);assert.equal(f.promotions.length,0);assert.equal(fs.existsSync(path.join(f.directory,'qualification')),false);for(const item of f.packages)assert.equal(fs.readFileSync(path.join(item.directory,'npmrc'),'utf8'),'registry=https://registry.npmjs.org/\n');}finally{f.close();}});
function treeSnapshot(directory){
 const result={};for(const name of fs.readdirSync(directory)){const file=path.join(directory,name),entry=fs.lstatSync(file);if(entry.isSymbolicLink())result[name]={link:fs.readlinkSync(file)};else if(entry.isDirectory())result[name]=treeSnapshot(file);else result[name]=hash(fs.readFileSync(file));}return result;
}
async function interruptedFixture(options={}){
 const f=fixture({interruptAfterPromotion:true,closedAttempt:true,...options});
 try{await assert.rejects(f.publish(),/FIXTURE_INTERRUPTED_AFTER_VERIFIED_PROMOTION/);assert.equal(f.uploads.length,4);assert.equal(f.promotions.length,1);return f;}catch(error){f.close();throw error;}
}
test('qualified re-entry closes the retained staging transaction without uploads or tag writes',async()=>{
 const f=await interruptedFixture();try{const selected=path.join(path.dirname(f.directory),'5.0.999.json'),before=fs.readFileSync(selected),native=path.join(f.home,'native-kept.zip'),authored=path.join(f.home,'source-kept.cjs');fs.writeFileSync(native,'original native archive');fs.writeFileSync(authored,'original authored source');await f.publish();assert.equal(fs.existsSync(f.directory),false);assert(fs.readFileSync(selected).equals(before));assert.equal(fs.readFileSync(native,'utf8'),'original native archive');assert.equal(fs.readFileSync(authored,'utf8'),'original authored source');assert.equal(f.uploads.length,4);assert.equal(f.promotions.length,1);assert.equal(f.closedChecks,2);assert(fs.existsSync(path.join(path.dirname(f.directory),'5.0.999-published-canary.json')));await f.publish();assert.equal(f.uploads.length,4);assert.equal(f.promotions.length,1);assert.equal(f.closedChecks,3,'Complete absence only repeats authenticated closure, never staging');}finally{f.close();}
});
test('a native built-source capability alone is never prior-publisher closure',async()=>{
 const f=await interruptedFixture({pipelineScope:false});try{const before=treeSnapshot(f.directory);await f.publish();assert.deepEqual(treeSnapshot(f.directory),before);assert.equal(f.closedChecks,0);assert.equal(fs.existsSync(path.join(path.dirname(f.directory),'5.0.999-published-canary.json')),false);assert.equal(f.uploads.length,4);assert.equal(f.promotions.length,1);}finally{f.close();}
});
test('supported existing native Pipeline context may provide closure alongside build authority',async()=>{
 const f=await interruptedFixture({pipelineScope:false,supportedNativeContext:true});try{await f.publish();assert.equal(fs.existsSync(f.directory),false);assert.equal(f.closedChecks,2);assert.equal(f.uploads.length,4);assert.equal(f.promotions.length,1);}finally{f.close();}
});
test('unknown previous native closure retains the entire already-qualified staging tree',async()=>{
 const f=await interruptedFixture();try{f.setClosed(false);const before=treeSnapshot(f.directory);await f.publish();assert.deepEqual(treeSnapshot(f.directory),before);assert.equal(f.closedChecks,1);assert.equal(f.uploads.length,4);assert.equal(f.promotions.length,1);}finally{f.close();}
});
for(const [name,mutate]of [
 ['unknown output',f=>fs.writeFileSync(path.join(f.directory,'unknown-owner-output'),'keep')],
 ['changed plan scope',f=>{const file=path.join(path.dirname(f.directory),'5.0.999.json'),plan=JSON.parse(fs.readFileSync(file));plan.directory=path.join(f.home,'unowned');fs.writeFileSync(file,JSON.stringify(plan),{mode:0o600});}],
 ['mutated qualification payload',f=>fs.appendFileSync(path.join(f.directory,'qualification/runtime/release-inspection.json'),' ')],
 ['mutated payload',f=>fs.appendFileSync(path.join(f.packages[0].directory,'runtime/part.bin'),'changed')],
 ['mutated tarball',f=>fs.appendFileSync(path.join(f.packages[1].directory,'aglit-ai-cli-'+f.packages[1].manifest.version+'.tgz'),'changed')],
 ['changed sidecar',f=>fs.writeFileSync(path.join(f.packages[1].directory,'publication.json'),JSON.stringify({version:f.packages[1].manifest.version,integrity:'sha512-'+Buffer.alloc(64,7).toString('base64'),accepted:true}),{mode:0o600})],
 ['symlink payload',f=>{const file=path.join(f.packages[0].directory,'runtime/part.bin');fs.unlinkSync(file);const target=path.join(f.home,'outside-kept');fs.writeFileSync(target,'other source');fs.symlinkSync(target,file);}],
 ['partial missing package',f=>fs.rmSync(f.packages[0].directory,{recursive:true})],
])test(name+' prevents any retained-copy deletion or reconstruction',async()=>{
 const f=await interruptedFixture();try{mutate(f);const before=treeSnapshot(f.directory);await f.publish();assert.deepEqual(treeSnapshot(f.directory),before);assert.equal(f.uploads.length,4);assert.equal(f.promotions.length,1);}finally{f.close();}
});
test('actual native pending reader retains every copy until its descriptor closes',async()=>{
 const f=await interruptedFixture();let child,exit;
 try{const cp=require('node:child_process'),target=path.join(f.packages[0].directory,'runtime/part.bin');child=cp.fork('-e',[`const fs=require('node:fs'),fd=fs.openSync(process.argv[1],'r');process.send({ready:true});process.on('message',()=>{fs.closeSync(fd);process.disconnect();});`,target],{stdio:['ignore','ignore','ignore','ipc']});exit=new Promise(resolve=>child.once('close',resolve));await new Promise(resolve=>child.once('message',resolve));const before=treeSnapshot(f.directory);await f.publish();assert.deepEqual(treeSnapshot(f.directory),before);child.send({close:true});await exit;assert.throws(()=>process.kill(child.pid,0),{code:'ESRCH'});await f.publish();assert.equal(fs.existsSync(f.directory),false);assert.equal(f.uploads.length,4);assert.equal(f.promotions.length,1);}finally{if(child?.connected)child.send({close:true});if(exit)await exit;f.close();}
});

test('a claimed built capability cannot pass the real private publication-capability registry',()=>{const authority=require('./pipeline-publication-source-admission.cjs');assert.equal(authority.isAdmittedPipelinePublication({reference:{file:'/claimed',sha256:'a'.repeat(64)},assertUnchanged(){}},'desktop-app','mac','a'.repeat(40)),false);});

test('retained-only preparation never allocates or reinspects a missing selected plan',async()=>{const f=await interruptedFixture();try{fs.unlinkSync(path.join(path.dirname(f.directory),'5.0.999.json'));const before=treeSnapshot(f.directory);await assert.rejects(f.api.prepare(f.context,true),/CLEANUP_RETAINED_PLAN_REQUIRED/);assert.deepEqual(treeSnapshot(f.directory),before);assert.equal(f.uploads.length,4);assert.equal(f.promotions.length,1);}finally{f.close();}});
test('conflicting published evidence is checked read-only before any staging deletion',async()=>{const f=await interruptedFixture();try{const evidence=path.join(path.dirname(f.directory),'5.0.999-published-canary.json');fs.writeFileSync(evidence,JSON.stringify({sourceCommit:'c'.repeat(40)}),{mode:0o600});const before=treeSnapshot(f.directory);await assert.rejects(f.publish(),/PUBLISHED_EVIDENCE_CHANGED/);assert.deepEqual(treeSnapshot(f.directory),before);assert.equal(f.uploads.length,4);assert.equal(f.promotions.length,1);}finally{f.close();}});

test('current publisher cancellation or replacement before deletion retains the complete tree and writes no audit',async()=>{const f=await interruptedFixture({revokePublisherBeforeDelete:true});try{const before=treeSnapshot(f.directory);await f.publish();assert.deepEqual(treeSnapshot(f.directory),before);assert.equal(f.closedChecks,2);assert.equal(fs.existsSync(path.join(path.dirname(f.directory),'5.0.999-published-canary.json')),false);assert.equal(f.uploads.length,4);assert.equal(f.promotions.length,1);}finally{f.close();}});

test('shared visibility polling retries only the lagging immutable package', async () => {
  const f = fixture({lagLastPart: true});
  try {
    await f.publish();
    const descriptor = f.uploads[2], qualification = f.uploads[3];
    const afterDescriptor = f.events.findIndex(([kind, version]) => kind === 'upload' && version === descriptor);
    const beforeQualification = f.events.findIndex(([kind, version]) => kind === 'upload' && version === qualification);
    const poll = f.events.slice(afterDescriptor + 1, beforeQualification);
    const reads = version => poll.filter(([kind, selected]) => kind === 'read' && selected === version).length;
    assert.equal(reads(f.uploads[0]), 1);
    assert.equal(reads(f.uploads[1]), 2);
    assert.equal(reads(descriptor), 1);
  } finally { f.close(); }
});
