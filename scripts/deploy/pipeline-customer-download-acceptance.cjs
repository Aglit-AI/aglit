'use strict';
// Final installer/native product acceptance. collect() owns the actual native
// launch and freezes observations once. admit() is read-only and never replays
// setup, tools, input, installation, cleanup or administrative maintenance.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {spawn,execFileSync,spawnSync}=require('node:child_process');
const contract=require('../../packages/host-setup-shared/src/contracts/customer-download-native-acceptance.cjs');
const {canonical,hash}=contract;
const {processIdentity,hashFile}=require('../../packages/host-setup-shared/src/native/customer-download-process.cjs');
const {readMaintenance,rootDirectory}=require('../../packages/host-setup-shared/src/native/customer-download-maintenance.cjs');
const need=(x,message='Original final installer native acceptance required')=>{if(!x)throw Error(message);};
const closed=(x,keys)=>need(x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).sort().join(',')===keys.slice().sort().join(','));
const samePath=(a,b)=>process.platform==='win32'?a.toLowerCase()===b.toLowerCase():a===b;
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
function directory(file,create=false){
 if(process.platform==='win32'){
  const custody=require('./customer-controller-windows-custody.cjs');
  if(create&&!fs.existsSync(file))custody.createPrivateWindowsChild(path.dirname(file),file);
  custody.admitWindowsDirectory(file,true);return;
 }
 if(create)try{fs.mkdirSync(file,{mode:0o700});}catch(error){if(error.code!=='EEXIST')throw error;}
 const s=fs.lstatSync(file);need(s.isDirectory()&&!s.isSymbolicLink()&&s.uid===process.getuid()&&!(s.mode&63)&&fs.realpathSync(file)===file,'Private original qualification directory required');
}
function privateBytes(file,maximum=1048576){
 if(process.platform==='win32')return require('./customer-controller-windows-custody.cjs').heldPrivateWindowsBytes(file,maximum);
 const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
 try{const s=fs.fstatSync(fd);need(s.isFile()&&s.nlink===1&&s.uid===process.getuid()&&!(s.mode&63)&&s.size>0&&s.size<=maximum&&fs.realpathSync(file)===file);
  const b=fs.readFileSync(fd),a=fs.fstatSync(fd),n=fs.lstatSync(file);need([s.dev,s.ino,s.size,s.mtimeMs,s.ctimeMs].join(':')===[a.dev,a.ino,a.size,a.mtimeMs,a.ctimeMs].join(':')&&[s.dev,s.ino,s.size,s.mtimeMs,s.ctimeMs].join(':')===[n.dev,n.ino,n.size,n.mtimeMs,n.ctimeMs].join(':'));return b;
 }finally{fs.closeSync(fd);}
}
function write(file,value){
 directory(path.dirname(file));const fd=fs.openSync(file,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_NOFOLLOW,0o600);
 try{fs.writeFileSync(fd,canonical(value)+'\n');fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
}
function context(args,physical=false){
 if(args?.family==='original-package-physical'){need(physical,'Original PackageCD physical collector required');return require('./original-package-physical.cjs').context(args);}
 if(args?.family==='original-package-cd'){
  closed(args,['family','reference']);need(physical,'Original PackageCD qualification requires the original physical host');
  closed(args.reference,['operationPath','operationSha256']);
  return require('./original-package-qualification.cjs').read(args.reference);
 }
 closed(args,['config','job','qualificationDirectory','producer','inputSha256','releaseDirectory','inspectionReceipt']);
 const {config,job,producer,qualificationDirectory,inputSha256,releaseDirectory,inspectionReceipt}=args;
 need(['darwin','win32'].includes(process.platform)&&process.arch===(process.platform==='darwin'?'arm64':'x64'));
 const platform=process.platform==='darwin'?'mac':'win',root=path.resolve(__dirname,'../..');
 need(job&&/^[a-f0-9-]{36}$/.test(job.id)&&/^[a-f0-9]{40}$/.test(job.sha)&&job.resourceId==='customer-download-'+platform&&/^[a-f0-9]{64}$/.test(inputSha256));
 if(physical){closed(producer,['kind','platform','sourceCommit']);need(producer.kind==='aglit-physical-customer-download-producer-v1');}
 else require('./pipeline-host-producer.cjs').parse(producer);need(producer.sourceCommit===job.sha&&producer.platform===platform&&!producer.buildFlavor);
 if(platform==='mac')need(/^(?:Mac|MacBookPro|MacBookAir|MacBook|Macmini|MacPro|MacStudio|iMacPro|iMac)\d+,\d+$/.test(execFileSync('/usr/sbin/sysctl',['-n','hw.model'],{encoding:'utf8',timeout:5000}).trim()),'Physical Mac qualification host required');
 const git=argv=>execFileSync('git',['--no-optional-locks','-c','gc.auto=0',...argv],{cwd:root,encoding:'utf8',timeout:30000,stdio:['ignore','pipe','ignore']}).trim();
 need(config&&path.isAbsolute(config.stateDirectory)&&path.isAbsolute(config.artifactDirectory)&&path.resolve(config.artifactDirectory)===config.artifactDirectory&&![path.parse(config.artifactDirectory).root,path.resolve(config.repo||config.stateDirectory),path.resolve(config.stateDirectory)].includes(config.artifactDirectory),'Canonical original artifact namespace required');
 const outputs=path.join(config.artifactDirectory,'jobs',job.id,'outputs');
 directory(outputs);directory(qualificationDirectory);
 const candidate=JSON.parse(privateBytes(path.join(outputs,'customer-download-candidate.json')));
 let sourceTree;
 if(physical){need(/^[a-f0-9]{40}$/.test(candidate.sourceTree));require('./pipeline-customer-download-physical.cjs').verifyPhysicalSource(root,job.sha,candidate.sourceTree);sourceTree=candidate.sourceTree;}
 else{need(git(['rev-parse','HEAD'])===job.sha&&!git(['status','--porcelain','--untracked-files=no']),'Clean frozen acceptance producer source required');sourceTree=git(['rev-parse','HEAD^{tree}']);}
 closed(candidate,['version','kind','jobId','sourceCommit','sourceTree','platform','versionString','inputSha256','releaseDirectory','assets','installerSha256','installerBytes','inspectionReceiptSha256','worker']);
 need(candidate.version===1&&candidate.kind==='aglit-native-customer-download-candidate-v1'&&candidate.jobId===job.id&&candidate.sourceCommit===job.sha&&candidate.sourceTree===sourceTree&&candidate.platform===platform&&candidate.inputSha256===inputSha256&&samePath(candidate.releaseDirectory,releaseDirectory)&&samePath(fs.realpathSync(releaseDirectory),releaseDirectory)&&path.dirname(releaseDirectory)===path.join(root,'release'));
 closed(candidate.worker,['nativePid','nativeBirthDigest','executableSha256']);need(Number.isSafeInteger(candidate.worker.nativePid)&&candidate.worker.nativePid>1&&[candidate.worker.nativeBirthDigest,candidate.worker.executableSha256].every(x=>/^[a-f0-9]{64}$/.test(x)));
 const receipt=require('./github-package-contract.cjs').parseReceipt(inspectionReceipt);
 need(receipt.package==='host-app'&&receipt.platform===platform&&receipt.sourceCommit===job.sha&&receipt.version===candidate.versionString&&receipt.assets[0].sha256===candidate.installerSha256&&receipt.assets[0].size===candidate.installerBytes);
 const inspection=JSON.parse(privateBytes(path.join(outputs,'customer-download-byte-inspection.json')));closed(inspection,['receipt','verifier']);
 need(canonical(inspection.receipt)===canonical(receipt));closed(inspection.verifier,['sourceCommit','scriptSha256','receiptSha256','platform','nativePid','nativeBirthDigest','executableSha256','closed']);
 need(inspection.verifier.closed===true&&inspection.verifier.sourceCommit===job.sha&&inspection.verifier.platform===platform&&inspection.verifier.scriptSha256===hashFile(path.join(root,'scripts/deploy/scan-github-release.py'))&&inspection.verifier.receiptSha256===hash(JSON.stringify(receipt)+'\n')&&candidate.inspectionReceiptSha256===inspection.verifier.receiptSha256&&Number.isSafeInteger(inspection.verifier.nativePid)&&inspection.verifier.nativePid>1&&[inspection.verifier.nativeBirthDigest,inspection.verifier.executableSha256].every(x=>/^[a-f0-9]{64}$/.test(x)));
 if(!physical)need(occurrenceClosed(inspection.verifier.nativePid,inspection.verifier.nativeBirthDigest),'Original native byte verifier remains live');
 need(Array.isArray(candidate.assets)&&candidate.assets.length===(platform==='mac'?6:2)&&new Set(candidate.assets.map(a=>a.name)).size===candidate.assets.length);
 for(const asset of candidate.assets){closed(asset,['name','size','sha256']);need(/^[A-Za-z0-9._-]{1,160}$/.test(asset.name)&&Number.isSafeInteger(asset.size)&&asset.size>0&&asset.size<=2147483648&&/^[a-f0-9]{64}$/.test(asset.sha256));const file=path.join(releaseDirectory,asset.name),s=fs.lstatSync(file);need(s.isFile()&&!s.isSymbolicLink()&&s.nlink===1&&s.size===asset.size&&hashFile(file)===asset.sha256,'Actual final candidate asset changed');}
 for(const asset of receipt.assets){const row=candidate.assets.find(a=>a.name===asset.name);if(row)need(row.size===asset.size&&row.sha256===asset.sha256);const inspectedFile=path.join(releaseDirectory,asset.name);need(fs.lstatSync(inspectedFile).size===asset.size&&hashFile(inspectedFile)===asset.sha256,'Original inspected installer/ZIP/blockmap changed');}
 const installer=path.join(releaseDirectory,receipt.assets[0].name);need(hashFile(installer)===candidate.installerSha256);
 const acceptanceRoot=path.join(qualificationDirectory,'customer-download-native-acceptance'),inputRoot=path.join(acceptanceRoot,inputSha256),recordRoot=path.join(inputRoot,candidate.installerSha256);
 const core={sourceCommit:job.sha,sourceTree,platform,versionString:candidate.versionString,inputSha256,installerSha256:candidate.installerSha256,installerBytes:candidate.installerBytes,inspectionReceiptSha256:candidate.inspectionReceiptSha256,assets:candidate.assets};
 return{...args,physical,root,platform,sourceTree,outputs,candidate,inspection,receipt,installer,acceptanceRoot,inputRoot,recordRoot,core,coreSha256:hash(canonical(core))};
}
function qualificationChannel(ctx,requested){
 if(ctx.family!=='original-package-cd')return requested;
 need(['canary','stable'].includes(ctx.channel)&&(!requested||requested===ctx.channel),'Original public qualification channel changed');
 return ctx.channel;
}
function activeScope(ctx){
 const active=readMaintenance(),scope=active.receipt,c=scope.candidate;
 need(scope.phase==='active'&&c.jobId===ctx.job.id&&c.resourceId===ctx.job.resourceId&&c.sourceCommit===ctx.job.sha&&c.sourceTree===ctx.sourceTree&&c.versionString===ctx.candidate.versionString&&c.inputSha256===ctx.inputSha256&&c.installerSha256===ctx.candidate.installerSha256,'Exact original administrative candidate window required');
 const worker=processIdentity(process.pid);if(!ctx.physical)closed(ctx.candidate.worker,['nativePid','nativeBirthDigest','executableSha256']);
 need(scope.coordinator.pid===process.pid&&scope.coordinator.birthDigest===worker.birthDigest&&scope.coordinator.executableSha256===hashFile(worker.executable)&&(ctx.physical||ctx.candidate.worker.nativePid===process.pid&&ctx.candidate.worker.nativeBirthDigest===worker.birthDigest&&ctx.candidate.worker.executableSha256===scope.coordinator.executableSha256),'Actual native coordinator must retain qualification custody');
 const helper=path.join(ctx.root,'scripts/deploy/customer-qualification-maintenance-'+(ctx.platform==='mac'?'mac.py':'windows.ps1'));
 need(scope.helperSourceSha256===hashFile(helper),'Reviewed administrative helper source changed');return active;
}
function installed(scope,receipt){
 const app=scope.appPath,resources=process.platform==='darwin'?path.join(app,'Contents/Resources'):path.join(app,'resources');
 const executable=process.platform==='darwin'?path.join(app,'Contents/MacOS/Aglit AI'):path.join(app,'Aglit AI.exe');
 for(const file of [app,resources]){const s=fs.lstatSync(file);need(s.isDirectory()&&!s.isSymbolicLink()&&samePath(fs.realpathSync(file),file));}
 const entryFile=path.join(resources,'customer-host-entry.json'),asar=path.join(resources,'app.asar');
 need(hashFile(entryFile)===scope.candidate.entrySha256&&hashFile(asar)===scope.candidate.asarSha256&&hashFile(executable)===scope.candidate.executableSha256,'Actual installed final payload changed');
 const entry=JSON.parse(fs.readFileSync(entryFile,'utf8')),entrySchema=process.platform==='darwin'&&entry.kind==='aglit-customer-controller-entry-v2'?require('./customer-controller-entry-v2.schema.json'):require('./customer-controller-entry.schema.json');need(contract.matches(entrySchema,entry));need(entry.sourceCommit===scope.candidate.sourceCommit&&entry.version===scope.candidate.versionString);
 if(process.platform==='darwin'){
  execFileSync('/usr/bin/codesign',['--verify','--deep','--strict','--all-architectures','-R','=identifier "ai.aglit.desktop" and anchor apple generic and certificate leaf[subject.OU] = "8DVJD3J343"',app],{stdio:'ignore',timeout:120000});
  need(execFileSync('/usr/sbin/spctl',['--status'],{encoding:'utf8',timeout:10000}).trim()==='assessments enabled');
  execFileSync('/usr/sbin/spctl',['--assess','--type','execute',app],{stdio:'ignore',timeout:120000});execFileSync('/usr/bin/xcrun',['stapler','validate',app],{stdio:'ignore',timeout:120000});
 }else require('./customer-windows-signature.cjs').admitWindowsSignature(executable,receipt.publisher,receipt.windowsSigningPolicy==='unsigned-user-accepted');
 return{executable,resources,entrySha256:scope.candidate.entrySha256,appAsarSha256:scope.candidate.asarSha256,executableSha256:scope.candidate.executableSha256};
}
function occurrenceClosed(pid,birthDigest){
 if(process.platform==='darwin'){
  const r=spawnSync('/bin/ps',['-p',String(pid),'-o','lstart='],{encoding:'utf8',timeout:5000,maxBuffer:4096,env:{...process.env,LC_ALL:'C'}});
  need(!r.error&&!r.signal&&((r.status===1&&!r.stdout.trim()&&!r.stderr.trim())||r.status===0&&r.stdout.trim()),'Native process closure is uncertain');return r.status===1||hash(r.stdout.trim())!==birthDigest;
 }
 const binary=path.win32.join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe');
 const raw=execFileSync(binary,['-NoLogo','-NoProfile','-NonInteractive','-Command',String.raw`$ErrorActionPreference='Stop';$r=[Console]::In.ReadToEnd()|ConvertFrom-Json;$p=Get-CimInstance Win32_Process -Filter ('ProcessId='+[int]$r.pid);if(!$p){[Console]::Write('absent')}else{[Console]::Write($p.CreationDate.ToUniversalTime().ToString('o'))}`],{input:JSON.stringify({pid}),encoding:'utf8',timeout:10000,maxBuffer:4096,windowsHide:true}).trim();
 need(raw==='absent'||Number.isFinite(Date.parse(raw)));return raw==='absent'||hash(raw)!==birthDigest;
}
function journal(scope){
 const file=path.join(scope.profilePath,'customer-download-native-observation/events.jsonl');directory(path.dirname(file));
 const bytes=privateBytes(file),raw=bytes.toString('utf8');need(raw.endsWith('\n'),'Native journal append is incomplete');
 const rows=raw.trimEnd().split('\n').map(line=>JSON.parse(line));contract.chain(rows);return{bytes,rows,sha256:hash(bytes)};
}
async function launch(file,args,options={}){
 const child=spawn(file,args,{stdio:'ignore',windowsHide:false,...options});let identity;
 const closure=new Promise(resolve=>child.once('close',(code,signal)=>resolve({code,signal,closedAt:Date.now()})));
 const started=await new Promise((resolve,reject)=>{child.once('error',()=>reject(Error('Normal native installer launch failed')));child.once('spawn',()=>{try{identity=processIdentity(child.pid);resolve(Date.now());}catch(error){reject(error);}});});
 return{child,identity,started,closure};
}
async function settled(launcher){let timer;try{return await Promise.race([launcher.closure,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Original native launch closure is uncertain; preserve child and scope')),120000);})]);}finally{clearTimeout(timer);}}
async function installMac(ctx,active){
 const scope=active.receipt,mount=path.join(ctx.recordRoot,'installer-volume');
 need(!fs.existsSync(scope.appPath)&&!fs.existsSync(scope.profilePath),'Original app and profile must already be checkpointed by their administrative owner');
 directory(mount,true);let attached=false;
 try{
  execFileSync('/usr/bin/hdiutil',['attach','-readonly','-nobrowse','-noautoopen','-mountpoint',mount,ctx.installer],{stdio:'ignore',timeout:120000});attached=true;
  const app=path.join(mount,'Aglit AI.app'),s=fs.lstatSync(app);need(s.isDirectory()&&!s.isSymbolicLink());
  // Verify the real DMG payload before its only copy to the normal app path.
  const prospective={...scope,appPath:app};installed(prospective,ctx.receipt);activeScope(ctx);
  const parent=fs.lstatSync(path.dirname(scope.appPath));need(parent.isDirectory()&&!parent.isSymbolicLink()&&parent.uid===process.getuid()&&!(parent.mode&18)&&!fs.existsSync(scope.appPath));
  execFileSync('/usr/bin/ditto',[app,scope.appPath],{stdio:'ignore',timeout:300000});installed(scope,ctx.receipt);
 }finally{if(attached)execFileSync('/usr/bin/hdiutil',['detach',mount],{stdio:'ignore',timeout:120000});}
}
async function observeRun(ctx,scope,phase,launcher,trace){
 const start=Date.now(),deadline=start+(phase==='first'?90:45)*60000;let launchEvent,identity,binding,closedAt;
 while(Date.now()<deadline){
  activeScope(ctx);let actual;
  try{actual=journal(scope);}catch(error){if(!launchEvent&&(error.code==='ENOENT'||error.message==='Native journal append is incomplete')){await sleep(2000);continue;}throw error;}
  const launches=actual.rows.filter(e=>e.event==='launch'),event=launches.find(e=>e.payload.phase===phase);need(launches.length<=(phase==='first'?1:2));
  if(!event){await sleep(2000);continue;}
  const p=event.payload;
  if(!launchEvent){
   need(event.payload.scopeId===scope.scopeId&&p.sourceCommit===ctx.job.sha&&p.entrySha256===scope.candidate.entrySha256&&p.appAsarSha256===scope.candidate.asarSha256&&p.executableSha256===scope.candidate.executableSha256&&p.startedAt>=launcher.started-5000,'Original installer-launched native host required');
   identity=processIdentity(p.pid);binding=installed(scope,ctx.receipt);
   need(identity.birthDigest===p.birthDigest&&samePath(identity.executable,binding.executable)&&samePath(p.appPath,binding.executable));
   if(phase==='first'&&ctx.platform==='win'){const until=Date.now()+10000;while(!trace.observed(p.pid)&&Date.now()<until)await sleep(1000);need(trace.observed(p.pid),'Actual native NSIS launch lineage has not been observed');await trace.close();}
   launchEvent=event;write(path.join(ctx.recordRoot,phase+'-native-process.json'),{kind:'aglit-native-customer-process-observation-v1',scopeId:scope.scopeId,phase,identity,binding,launchEventSha256:event.eventSha256,observedAt:Date.now()});
  }
  need(event.eventSha256===launchEvent.eventSha256,'Original native launch changed');
  const run=actual.rows.slice(actual.rows.indexOf(event)),cleanup=run.find(e=>e.event==='cleanup');
  if(occurrenceClosed(identity.pid,identity.birthDigest)){
   need(cleanup&&run.at(-1)===cleanup&&['configuration','guest','runtime','viewer','input','cleanup'].every(name=>run.filter(e=>e.event===name).length===1),'Original native host closed without complete product acceptance');
   closedAt=Date.now();return{phase,identity,binding,launchEventSha256:launchEvent.eventSha256,cleanupEventSha256:cleanup.eventSha256,closedAt,journal:actual};
  }
  // Never accept a changed live binary or an unowned replacement occurrence.
  const current=processIdentity(identity.pid);need(current.birthDigest===identity.birthDigest&&samePath(current.executable,identity.executable));
  await sleep(3000);
 }
 throw Error('Normal customer setup/acceptance window expired; preserve the original scope and children');
}
async function publicInstaller(ctx,channel,download=false){
 need(['canary','stable'].includes(channel),'Exact public Host channel required');
 const repository='https://github.com/Aglit-AI/host-app-release'+(channel==='canary'?'-canary':'');
 const receiptUrl=repository+'/releases/latest/download/github-release-'+ctx.platform+'.json';
 const response=await fetch(receiptUrl,{signal:AbortSignal.timeout(30000)});
 need(response.ok,'Latest public Host installer is not available; qualification is held');
 const chunks=[];let count=0;for await(const chunk of response.body){count+=chunk.length;need(count<=65536,'Bounded latest public receipt required');chunks.push(Buffer.from(chunk));}
 const receipt=require('./github-package-contract.cjs').parseReceipt(JSON.parse(Buffer.concat(chunks).toString('utf8')));
 need(canonical(receipt)===canonical(ctx.receipt)&&receipt.package==='host-app'&&receipt.platform===ctx.platform&&receipt.sourceCommit===ctx.job.sha&&receipt.version===ctx.candidate.versionString,'Latest public Host source differs; publish the current qualified source before fresh verification');
 const asset=receipt.assets[0],url=repository+'/releases/download/v'+receipt.version+'/'+encodeURIComponent(asset.name);
 need(asset.sha256===ctx.candidate.installerSha256&&asset.size===ctx.candidate.installerBytes,'Latest public installer differs from original native candidate');
 const file=path.join(ctx.recordRoot,'public-installer.'+(ctx.platform==='mac'?'dmg':'exe')),proofFile=path.join(ctx.recordRoot,'public-download.json');
 if(download){
  need(!fs.existsSync(file)&&!fs.existsSync(proofFile),'Original public installer download is preserved; inspect it before retrying');
  const incoming=await fetch(url);need(incoming.ok&&incoming.body,'Genuine public installer download unavailable');
  const fd=fs.openSync(file,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_NOFOLLOW,0o600);
  const digest=require('node:crypto').createHash('sha256');let bytes=0;
  try{for await(const chunk of incoming.body){bytes+=chunk.length;need(bytes<=asset.size,'Public installer exceeds published size');digest.update(chunk);fs.writeSync(fd,chunk);}fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
  need(bytes===asset.size&&digest.digest('hex')===asset.sha256,'Public installer download differs from published bytes; preserve the failed occurrence');
  const owner=processIdentity(process.pid);
  write(proofFile,{kind:'aglit-native-public-host-installer-download-v1',channel,repository,receiptSha256:hash(canonical(receipt)),url,file,sha256:asset.sha256,bytes,downloadedAt:Date.now(),collectorPid:owner.pid,collectorBirthDigest:owner.birthDigest});
 }
 const proof=JSON.parse(privateBytes(proofFile));
 closed(proof,['kind','channel','repository','receiptSha256','url','file','sha256','bytes','downloadedAt','collectorPid','collectorBirthDigest']);
 need(proof.kind==='aglit-native-public-host-installer-download-v1'&&proof.channel===channel&&proof.repository===repository&&proof.receiptSha256===hash(canonical(receipt))&&proof.url===url&&proof.file===file&&proof.sha256===asset.sha256&&proof.bytes===asset.size&&Number.isSafeInteger(proof.downloadedAt)&&proof.downloadedAt>0&&proof.downloadedAt<=Date.now()&&Number.isSafeInteger(proof.collectorPid)&&proof.collectorPid>1&&/^[a-f0-9]{64}$/.test(proof.collectorBirthDigest));
 const stat=fs.lstatSync(file);need(stat.isFile()&&!stat.isSymbolicLink()&&stat.nlink===1&&stat.size===asset.size&&fs.realpathSync(file)===file&&hashFile(file)===asset.sha256,'Original downloaded public installer changed');
 ctx.installer=file;ctx.publicDownload={...proof,sha256:hash(privateBytes(proofFile))};return ctx;
}
async function collect(args,physical=false,publicChannel){
 const ctx=context(args,physical);publicChannel=qualificationChannel(ctx,publicChannel);directory(ctx.acceptanceRoot,true);directory(ctx.inputRoot,true);directory(ctx.recordRoot,true);
 if(fs.existsSync(path.join(ctx.recordRoot,'receipt.json'))){await admit(args,physical,publicChannel);return;}
 if(publicChannel){activeScope(ctx);await publicInstaller(ctx,publicChannel,true);}
 // An uncertain original intent is never deleted, refreshed or automatically replayed.
 const active=activeScope(ctx),scope=active.receipt;
 write(path.join(ctx.recordRoot,'intent.json'),{kind:'aglit-native-final-installer-acceptance-intent-v1',coreSha256:ctx.coreSha256,scopeId:scope.scopeId,activeReceiptSha256:active.sha256,startedAt:Date.now()});
 const hostArguments=publicChannel?['--aglit-public-qualification']:[];
 // Intent is inherited by NSIS's first Host child. The installed Host admits
 // it only through its original native maintenance/package/profile capability.
 const launchOptions=publicChannel?{env:{...process.env,AGLIT_CUSTOMER_PUBLIC_QUALIFICATION:'1'}}:{};
 let trace,installerLaunch,firstLauncher,installerObservation=null;
 if(ctx.platform==='mac'){
  await installMac(ctx,active);activeScope(ctx);
  firstLauncher=await launch('/usr/bin/open',['-W','-n',scope.appPath,...(publicChannel?['--args',...hostArguments]:[])],launchOptions);
 }else{
  need(!fs.existsSync(scope.appPath)&&!fs.existsSync(scope.profilePath),'Original Windows app/profile must be checkpointed first');
  need(ctx.receipt.windowsSigningPolicy==='unsigned-user-accepted'?ctx.config.allowUnsignedWindows===true:Boolean(ctx.receipt.publisher),'Existing explicit Windows signing policy required');
  require('./customer-windows-signature.cjs').admitWindowsSignature(ctx.installer,ctx.receipt.publisher,ctx.receipt.windowsSigningPolicy==='unsigned-user-accepted');
  trace=await require('./customer-download-windows-process-trace.cjs').start();
  installerLaunch=await launch(ctx.installer,['--no-desktop-shortcut'],launchOptions);need(samePath(installerLaunch.identity.executable,ctx.installer)&&installerLaunch.identity.ppid===process.pid&&hashFile(installerLaunch.identity.executable)===ctx.candidate.installerSha256,'Actual original installer process/bytes required');trace.setRoot(installerLaunch.child.pid);firstLauncher=installerLaunch;
 }
 let first,traceReceipt;
 try{first=await observeRun(ctx,scope,'first',firstLauncher,trace);}finally{if(trace)traceReceipt=await trace.close();}
 if(installerLaunch){const exit=await settled(installerLaunch);need(exit.code===0&&!exit.signal,'Original NSIS installer closure unconfirmed');const roots=traceReceipt.rows.filter(row=>row.pid===installerLaunch.identity.pid);need(roots.length===1,'Actual original NSIS kernel start required');installerObservation={kind:'aglit-native-final-installer-launch-v1',identity:installerLaunch.identity,installerSha256:ctx.candidate.installerSha256,launchedAt:installerLaunch.started,rootStart:roots[0],closedAt:exit.closedAt,exitCode:exit.code};}
 else{const exit=await settled(firstLauncher);need(exit.code===0&&!exit.signal,'Original LaunchServices open did not settle');}
 activeScope(ctx);installed(scope,ctx.receipt);
 const secondLauncher=ctx.platform==='mac'?await launch('/usr/bin/open',['-W','-n',scope.appPath,...(publicChannel?['--args',...hostArguments]:[])],launchOptions):await launch(path.join(scope.appPath,'Aglit AI.exe'),hostArguments,launchOptions);
 const second=await observeRun(ctx,scope,'reopen',secondLauncher);const exit=await settled(secondLauncher);need(exit.code===0&&!exit.signal,'Ordinary original host reopen closure unconfirmed');
 contract.complete(second.journal.rows);const guestRows=second.journal.rows.filter(e=>e.event==='guest'),vendor=guestRows[0].kind==='aglit-customer-native-product-event-v2';
 need(guestRows.every(row=>(row.kind==='aglit-customer-native-product-event-v2')===vendor)&&(!vendor||ctx.platform==='mac'),'Native guest acceptance families differ');
 if(vendor){const binding=installed(scope,ctx.receipt),entry=JSON.parse(fs.readFileSync(path.join(binding.resources,'customer-host-entry.json'),'utf8'));need(hashFile(path.join(binding.resources,'customer-host-entry.json'))===binding.entrySha256&&entry.kind==='aglit-customer-controller-entry-v2'&&entry.setupSource==='official-vendor-image','Signed vendor setup entry required');}
 const dependency=vendor?{vendor:contract.vendorGuest(guestRows[0].payload)}:{factory:ctx.platform==='mac'?require('./customer-download-factory-dependency.cjs').admit(ctx.qualificationDirectory,{archiveSha256:guestRows[0].payload.factoryArchiveSha256,checkpointSha256:guestRows[0].payload.factoryCheckpointSha256}):null};
 const checkedAt=second.closedAt;
 write(path.join(ctx.recordRoot,'events.json'),second.journal.rows);
 const processRows=[first,second].map(({journal,...native})=>native);
 write(path.join(ctx.recordRoot,'native-observation.json'),{kind:vendor?'aglit-native-final-installer-observation-v2':'aglit-native-final-installer-observation-v1',core:ctx.core,coreSha256:ctx.coreSha256,scopeId:scope.scopeId,activeReceiptSha256:active.sha256,nativeJournalSha256:second.journal.sha256,processes:processRows,installerTrace:traceReceipt??null,installerLaunch:installerObservation,...dependency,...(publicChannel?{publicDownloadSha256:ctx.publicDownload.sha256}:{}),checkedAt});
 // The root maintenance owner, not this producer, restores the original profile,
 // app and enrollment. Keep native proof frozen while waiting for its actual result.
 const terminalPath=path.join(rootDirectory(),'receipts',scope.scopeId+'.json');let restored;
 console.log(JSON.stringify({kind:'aglit-native-public-qualification-restore-ready-v1',scopeId:scope.scopeId,nativeEventJournalSha256:second.journal.sha256}));
 if(ctx.family==='original-package-cd'&&ctx.platform==='win'){activeScope(ctx);require('./original-package-qualification.cjs').dispatchWindowsMaintenance(ctx,'restore');}
 for(;;){
  try{fs.lstatSync(terminalPath);}catch(error){if(error.code!=='ENOENT')throw error;await sleep(3000);continue;}
  // Only actual absence is pending. Once present, every native ACL/owner,
  // source, candidate and journal check remains mandatory and fails closed.
  restored=readMaintenance(scope.scopeId);need(restored.receipt.phase==='restored');break;
 }
 need(restored?.receipt.phase==='restored'&&restored.receipt.nativeEventJournalSha256===second.journal.sha256,'Actual original-scope restoration and native journal preservation required');
 need(canonical(restored.receipt.candidate)===canonical(scope.candidate)&&restored.receipt.checkpointSha256===scope.checkpointSha256&&restored.receipt.helperSourceSha256===scope.helperSourceSha256);
 const worker=processIdentity(process.pid);
 write(path.join(ctx.recordRoot,'receipt.json'),{version:vendor?2:1,kind:vendor?'aglit-native-final-installer-acceptance-v2':'aglit-native-final-installer-acceptance-v1',coreSha256:ctx.coreSha256,scopeId:scope.scopeId,observationSha256:hash(privateBytes(path.join(ctx.recordRoot,'native-observation.json'))),eventsSha256:hash(privateBytes(path.join(ctx.recordRoot,'events.json'))),restoredReceiptSha256:restored.sha256,producerSource:ctx.job.sha,producerPid:process.pid,producerBirthDigest:worker.birthDigest,inputSha256:ctx.inputSha256,installerSha256:ctx.candidate.installerSha256,checkedAt});
 await admit(args,physical,publicChannel);
}
function admitInstallerLineage(ctx,observation,receipt,events){
 const trace=observation.installerTrace,installer=observation.installerLaunch;
 closed(trace,['kind','pid','birthDigest','executableSha256','scriptSha256','startedAt','closedAt','rootPid','rows','rowsSha256','closed']);
 closed(installer,['kind','identity','installerSha256','launchedAt','rootStart','closedAt','exitCode']);
 closed(installer.identity,['platform','pid','ppid','birth','executable','owner','birthDigest']);
 const native=installer.identity,birth=Date.parse(native.birth),runs=observation.processes,launches=events.filter(e=>e.event==='launch');
 need(installer.kind==='aglit-native-final-installer-launch-v1'&&native.platform==='win32'&&Number.isSafeInteger(native.pid)&&native.pid>1&&native.ppid===receipt.producerPid&&native.owner===runs[0].identity.owner&&Number.isFinite(birth)&&hash(native.birth)===native.birthDigest&&samePath(native.executable,ctx.installer)&&installer.installerSha256===ctx.candidate.installerSha256&&Number.isSafeInteger(installer.launchedAt)&&installer.launchedAt>=birth&&installer.launchedAt<=launches[0].observedAt&&Number.isSafeInteger(installer.closedAt)&&installer.closedAt>=installer.launchedAt&&installer.closedAt<=launches[1].payload.startedAt&&installer.exitCode===0&&occurrenceClosed(native.pid,native.birthDigest),'Original admitted installer occurrence/closure changed');
 need(trace.kind==='aglit-native-installer-process-trace-v1'&&trace.closed===true&&trace.rootPid===native.pid&&Number.isSafeInteger(trace.startedAt)&&Number.isSafeInteger(trace.closedAt)&&trace.startedAt<=birth&&trace.closedAt>=Date.parse(observation.processes[0].identity.birth)&&trace.closedAt<=observation.processes[0].closedAt&&trace.closedAt-trace.startedAt<=330000&&trace.rowsSha256===hash(canonical(trace.rows))&&trace.scriptSha256===require('./customer-download-windows-process-trace.cjs').sourceSha256&&Number.isSafeInteger(trace.pid)&&trace.pid>1&&/^[a-f0-9]{64}$/.test(trace.birthDigest)&&/^[a-f0-9]{64}$/.test(trace.executableSha256)&&occurrenceClosed(trace.pid,trace.birthDigest));
 need(Array.isArray(trace.rows)&&trace.rows.length>=2&&trace.rows.length<=128&&new Set(trace.rows.map(row=>row.pid)).size===trace.rows.length);
 const lineage=new Map();for(const row of trace.rows){
  closed(row,['kind','pid','parentPid','startedAt']);need(row.kind==='aglit-native-owned-process-start-v1'&&[row.pid,row.parentPid,row.startedAt].every(Number.isSafeInteger)&&row.pid>1&&row.parentPid>0&&row.startedAt>0);
  if(row.pid===native.pid)need(row.parentPid===receipt.producerPid&&Math.abs(row.startedAt-birth)<=1000&&canonical(row)===canonical(installer.rootStart));
  else{const parent=lineage.get(row.parentPid);need(parent&&row.startedAt>=parent.startedAt&&row.startedAt<=trace.closedAt);}
  lineage.set(row.pid,row);
 }
 const first=runs[0].identity,leaf=lineage.get(first.pid);need(lineage.has(native.pid)&&leaf&&leaf.parentPid===first.ppid&&Math.abs(leaf.startedAt-Date.parse(first.birth))<=1000&&leaf.startedAt>=installer.rootStart.startedAt&&leaf.startedAt<=launches[0].payload.startedAt,'Original NSIS-to-first-host native lineage required');
}
async function admit(args,physical=false,publicChannel){
 const ctx=context(args,physical);publicChannel=qualificationChannel(ctx,publicChannel);directory(ctx.recordRoot);
 if(publicChannel)await publicInstaller(ctx,publicChannel);
 const receiptBytes=privateBytes(path.join(ctx.recordRoot,'receipt.json')),r=JSON.parse(receiptBytes);
 closed(r,['version','kind','coreSha256','scopeId','observationSha256','eventsSha256','restoredReceiptSha256','producerSource','producerPid','producerBirthDigest','inputSha256','installerSha256','checkedAt']);
 const vendor=r.version===2;need((r.version===1&&r.kind==='aglit-native-final-installer-acceptance-v1'||vendor&&ctx.platform==='mac'&&r.kind==='aglit-native-final-installer-acceptance-v2')&&r.coreSha256===ctx.coreSha256&&r.producerSource===ctx.job.sha&&r.inputSha256===ctx.inputSha256&&r.installerSha256===ctx.candidate.installerSha256&&Number.isSafeInteger(r.checkedAt)&&r.checkedAt>0&&r.checkedAt<=Date.now()&&Number.isSafeInteger(r.producerPid)&&r.producerPid>1&&/^[a-f0-9]{64}$/.test(r.producerBirthDigest));
 const intent=JSON.parse(privateBytes(path.join(ctx.recordRoot,'intent.json')));closed(intent,['kind','coreSha256','scopeId','activeReceiptSha256','startedAt']);need(intent.kind==='aglit-native-final-installer-acceptance-intent-v1'&&intent.coreSha256===ctx.coreSha256&&intent.scopeId===r.scopeId&&/^[a-f0-9]{64}$/.test(intent.activeReceiptSha256)&&Number.isSafeInteger(intent.startedAt)&&intent.startedAt>0);
 const observationBytes=privateBytes(path.join(ctx.recordRoot,'native-observation.json')),eventsBytes=privateBytes(path.join(ctx.recordRoot,'events.json'));need(hash(observationBytes)===r.observationSha256&&hash(eventsBytes)===r.eventsSha256);
 const observation=JSON.parse(observationBytes),events=JSON.parse(eventsBytes);contract.complete(events);if(publicChannel)contract.completeFresh(events);
 need(events.filter(e=>e.event==='guest').every(row=>(row.kind==='aglit-customer-native-product-event-v2')===vendor),'Receipt and native guest acceptance families differ');
 closed(observation,['kind','core','coreSha256','scopeId','activeReceiptSha256','nativeJournalSha256','processes','installerTrace','installerLaunch',vendor?'vendor':'factory','checkedAt',...(publicChannel?['publicDownloadSha256']:[])]);
 need(observation.kind===(vendor?'aglit-native-final-installer-observation-v2':'aglit-native-final-installer-observation-v1')&&canonical(observation.core)===canonical(ctx.core)&&observation.coreSha256===ctx.coreSha256&&observation.scopeId===r.scopeId&&observation.activeReceiptSha256===intent.activeReceiptSha256&&observation.checkedAt===r.checkedAt);
 if(publicChannel){need(observation.publicDownloadSha256===ctx.publicDownload.sha256&&ctx.publicDownload.collectorPid===r.producerPid&&ctx.publicDownload.collectorBirthDigest===r.producerBirthDigest&&intent.startedAt>=ctx.publicDownload.downloadedAt,'Actual public download must precede this exact original native installer run');}
 const restored=readMaintenance(r.scopeId);need(restored.sha256===r.restoredReceiptSha256&&restored.receipt.phase==='restored'&&restored.receipt.nativeEventJournalSha256===observation.nativeJournalSha256&&restored.receipt.candidate.sourceCommit===ctx.job.sha&&restored.receipt.candidate.sourceTree===ctx.sourceTree&&restored.receipt.candidate.inputSha256===ctx.inputSha256&&restored.receipt.candidate.installerSha256===ctx.candidate.installerSha256&&restored.receipt.coordinator.pid===r.producerPid&&restored.receipt.coordinator.birthDigest===r.producerBirthDigest);
 need(observation.nativeJournalSha256===hash(events.map(e=>canonical(e)+'\n').join(''))&&Array.isArray(observation.processes)&&observation.processes.length===2);
 for(const [index,run]of observation.processes.entries()){
  closed(run,['phase','identity','binding','launchEventSha256','cleanupEventSha256','closedAt']);const launches=events.filter(e=>e.event==='launch'),launch=launches[index],phase=index===0?'first':'reopen';
  closed(run.identity,['platform','pid','ppid','birth','executable','owner','birthDigest']);closed(run.binding,['executable','resources','entrySha256','appAsarSha256','executableSha256']);
  const expectedExecutable=ctx.platform==='mac'?path.join(restored.receipt.appPath,'Contents/MacOS/Aglit AI'):path.join(restored.receipt.appPath,'Aglit AI.exe'),expectedResources=ctx.platform==='mac'?path.join(restored.receipt.appPath,'Contents/Resources'):path.join(restored.receipt.appPath,'resources');
  need(run.identity.platform===process.platform&&Number.isSafeInteger(run.identity.pid)&&run.identity.pid>1&&Number.isSafeInteger(run.identity.ppid)&&run.identity.ppid>0&&typeof run.identity.birth==='string'&&run.identity.birth.length>0&&hash(run.identity.birth)===run.identity.birthDigest&&run.identity.owner===String(restored.receipt.owner.uid??restored.receipt.owner.sid)&&samePath(run.identity.executable,expectedExecutable)&&samePath(run.binding.executable,expectedExecutable)&&samePath(run.binding.resources,expectedResources)&&samePath(launch.payload.appPath,expectedExecutable));
  need(launch.payload.scopeId===r.scopeId&&launch.payload.sourceCommit===ctx.job.sha&&launch.payload.entrySha256===restored.receipt.candidate.entrySha256&&launch.payload.appAsarSha256===restored.receipt.candidate.asarSha256&&launch.payload.executableSha256===restored.receipt.candidate.executableSha256&&run.phase===phase&&launch.payload.phase===phase&&run.launchEventSha256===launch.eventSha256&&run.identity.pid===launch.payload.pid&&run.identity.birthDigest===launch.payload.birthDigest&&run.binding.executableSha256===restored.receipt.candidate.executableSha256&&run.binding.appAsarSha256===restored.receipt.candidate.asarSha256&&run.binding.entrySha256===restored.receipt.candidate.entrySha256&&events.some(e=>e.event==='cleanup'&&e.eventSha256===run.cleanupEventSha256)&&Number.isSafeInteger(run.closedAt)&&run.closedAt>=launch.observedAt&&run.closedAt>=events.find(e=>e.eventSha256===run.cleanupEventSha256).observedAt&&run.closedAt<=r.checkedAt&&launch.payload.startedAt>=intent.startedAt&&launch.payload.startedAt<=launch.observedAt&&(index!==1||run.closedAt===r.checkedAt&&launch.payload.startedAt>=observation.processes[0].closedAt));
  need(occurrenceClosed(run.identity.pid,run.identity.birthDigest),'Original qualification host remains live');
 }
 if(ctx.platform==='mac'){
  need(observation.installerLaunch===null&&observation.installerTrace===null);
  const guest=events.find(e=>e.event==='guest').payload,dependency=vendor?contract.vendorGuest(guest):require('./customer-download-factory-dependency.cjs').admit(ctx.qualificationDirectory,{archiveSha256:guest.factoryArchiveSha256,checkpointSha256:guest.factoryCheckpointSha256});
  need(canonical(dependency)===canonical(vendor?observation.vendor:observation.factory));
 }else{
  admitInstallerLineage(ctx,observation,r,events);

 }
 // Never refresh checkedAt or fabricate an event on read-only recovery.
 return{receiptSha256:hash(receiptBytes),producerSource:r.producerSource,producerPid:r.producerPid,producerBirthDigest:r.producerBirthDigest,inputSha256:r.inputSha256,installerSha256:r.installerSha256,checkedAt:r.checkedAt};
}
module.exports={collect:args=>collect(args),admit:args=>admit(args),collectPhysical:args=>collect(args,true),admitPhysical:args=>admit(args,true),collectPublicPhysical:(args,channel)=>collect(args,true,channel),admitPublicPhysical:(args,channel)=>admit(args,true,channel)};
if(require.main===module){
 const a=process.argv.slice(2);
 Promise.resolve().then(()=>{need(a.length===6&&a[0]==='--public-mode'&&['collect','admit'].includes(a[1])&&a[2]==='--channel'&&['canary','stable'].includes(a[3])&&a[4]==='--context'&&path.isAbsolute(a[5]),'Use --public-mode collect|admit --channel canary|stable --context <original private native context>');const args=JSON.parse(privateBytes(a[5]));return a[1]==='collect'?collect(args,true,a[3]):admit(args,true,a[3]);}).catch(error=>{console.error(error.message);process.exitCode=1;});
}
