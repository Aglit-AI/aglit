#!/usr/bin/env node
'use strict';
// Two closed continuations, no transport/credential provisioning, enrollment or VM operations.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {spawnSync}=require('node:child_process');
const {createRequire}=require('node:module');
const c=require('../build-contract.cjs'),{tooling:t}=require('../build.cjs');
const supervision=require('../build-supervision.cjs');
const rules=require('./retained-notary.schema.json'),signedRules=require('./build-input.schema.json');
const {describeSignedPayload}=require('./signed-payload.cjs');
const recoveryRules=require('./recovery-input.schema.json');
const notarizerCode=Object.freeze({index:'6055527c8f3ccb5546e0703deffc48dfbf35333593c852645012f7d207b1dfd5',notarytool:'58721de46a9053382c70b0a2c367874801d59687396ceda271c555551e80071a'});
const {hasHardenedCodeDirectory}=require('../../../../deploy/customer-mac-factory-bundle.cjs');
const repo=path.resolve(__dirname,'../../../../..'),flag='--confirm-native-preserved-identify-notary';
let phase='qualification-inputs';
const closed=(value,rule)=>{c.validate(value,rule);return value;};
function ancestors(custody,file) {
  const home=os.userInfo().homedir;c.need(file===home||file.startsWith(home+path.sep));custody.directory(home);
  let current=home;for(const name of path.relative(home,file).split(path.sep).filter(Boolean)){current=path.join(current,name);custody.directory(current);}
}
function read(custody,file,expected,existingReceipt=false) {
  ancestors(custody,path.dirname(file));const held=custody.file(file,65536,true);
  if(expected)c.need(custody.hash(held)===expected);if(existingReceipt)c.need(expected);
  const raw=custody.small(held).toString();return {value:existingReceipt?JSON.parse(raw):c.parse(raw),sha256:custody.hash(held)};
}
function signature(app,notarized) {
  c.native('/usr/bin/codesign',['--verify','--deep','--strict','--all-architectures','-R',c.publisher,app]);
  const r=spawnSync('/usr/bin/codesign',['-dv','--verbose=4',app],{timeout:30000,maxBuffer:65536,stdio:['ignore','pipe','pipe']});
  c.need(!r.error&&r.status===0&&hasHardenedCodeDirectory(r.stderr.toString()));
  c.need(c.native('/usr/libexec/PlistBuddy',['-c','Print :CFBundleIdentifier',path.join(app,'Contents/Info.plist')])==='ai.aglit.desktop');
  if(notarized){c.native('/usr/bin/xcrun',['stapler','validate',app],60000);c.need(c.native('/usr/sbin/spctl',['--status'])==='assessments enabled');c.native('/usr/sbin/spctl',['--assess','--type','execute',app]);}
}
function payload(app,signed) {
  const tree=describeSignedPayload(app);c.need(tree.sha256===signed.signedTreeSha256);
  const custody=new c.Custody();try {
    const resources=path.join(app,'Contents/Resources');custody.directory(app);custody.directory(resources);
    const hash=(name,maximum=2*1048576)=>custody.hash(custody.file(path.join(resources,name),maximum));
    c.need(hash('app.asar')===signed.asarSha256&&hash('customer-mac-factory-qualification.json',65536)===signed.materialSha256&&hash('customer-identify-recovery.json',65536)===signed.recoveryInputSha256);
    c.materialInput(custody.small(custody.file(path.join(resources,'customer-mac-factory-qualification.json'),65536)).toString());
    for(const [name,key] of [['customer-tart-channel','transportHelperSha256'],['customer-mac-vnc-client','vncHelperSha256'],['customer-guest-desktop-observer','observerHelperSha256'],['customer-tart-lifetime','lifetimeHelperSha256']]) {
      c.need(hash(name,1048576)===signed.sealedPayload[key]);
      if(name==='customer-tart-lifetime')c.signedCurrentLifetimeHelper(path.join(resources,name));else c.signedHelper(path.join(resources,name));
    }
    for(const [name,key,maximum] of [['Contents/Info.plist','infoPlistSha256',65536],['Contents/MacOS/Aglit AI','executableSha256',256*1024**2],['Contents/_CodeSignature/CodeResources','codeResourcesSha256',16*1024**2]])c.need(custody.hash(custody.file(path.join(app,name),maximum))===signed.sealedPayload[key]);
    custody.stable();return tree;
  }finally{custody.close();}
}
// Inspect central directory BEFORE extracting into an exclusive private directory.
// AppleDouble is bounded transport metadata, never an allowed ordinary app-tree exception.
const inspectZip=String.raw`import zipfile,stat,posixpath,sys,unicodedata
root='Aglit AI.app'; entries={}; links={}; total=0; metadata=0
key=lambda p:unicodedata.normalize('NFD',p).casefold()
with zipfile.ZipFile(sys.argv[1]) as z:
 infos=z.infolist(); assert 0<len(infos)<=20000
 for i in infos:
  n=i.filename; p=n.rstrip('/'); k=key(p)
  assert p and len(p)<=1024 and not any(x in n for x in [':',chr(92),chr(0),chr(13),chr(10)]) and not n.startswith('/') and all(x not in ['.','..',''] for x in p.split('/')) and k not in entries
  mode=i.external_attr>>16; total+=i.file_size; assert total<=2*1024**3+64*1024**2
  assert stat.S_IFMT(mode) in [0,stat.S_IFREG,stat.S_IFDIR,stat.S_IFLNK]
  if p=='__MACOSX' or p.startswith('__MACOSX/'):
   assert (i.is_dir() and stat.S_IFMT(mode) in [0,stat.S_IFDIR]) or (posixpath.basename(p).startswith('._') and stat.S_IFMT(mode) in [0,stat.S_IFREG])
   assert p=='__MACOSX' or p=='__MACOSX/'+root or p.startswith('__MACOSX/'+root+'/')
   metadata+=i.file_size; assert metadata<=64*1024**2
  else:
   assert p==root or p.startswith(root+'/')
   if p==root: assert i.is_dir()
   if stat.S_ISLNK(mode):
    assert 0<i.file_size<=8192; target=z.read(i).decode('utf8')
    assert target and not target.startswith('/') and not any(x in target for x in [':',chr(92),chr(0),chr(13),chr(10)])
    links[k]=target
  entries[k]=(p,i.is_dir())
 # All parents must be actual directories in the archive. In particular, no
 # normalized/case-folded symlink or file ancestor may be extracted through.
 for k,(p,directory) in entries.items():
  for count in range(1,p.count('/')+1):
   parent=key(p.rsplit('/',count)[0]); assert parent in entries and entries[parent][1] and parent not in links
 # Resolve the complete target chain component by component before ditto.
 # A lexical normalization of '..' before expanding a symlink is insufficient.
 for k,target in links.items():
  pending=entries[k][0].split('/')[:-1]+target.split('/'); stack=[]; followed=0
  while pending:
   part=pending.pop(0)
   if part in ['', '.']: continue
   if part=='..': assert len(stack)>1; stack.pop(); continue
   stack.append(part); current=key('/'.join(stack)); assert current in entries
   if current in links:
    followed+=1; assert followed<=64; stack.pop(); pending=links[current].split('/')+pending
   elif pending: assert entries[current][1]
  assert len(stack)>1 and key(stack[0])==key(root)
print('closed-archive-layout')`;
function unpack(custody,archive,hash,bytes,job) {
  c.need(path.dirname(archive)===job);const held=custody.file(archive,3*1024**3,true);c.need(held.size===bytes&&custody.hash(held)===hash);
  c.need(c.native('/usr/bin/python3',['-I','-S','-c',inspectZip,archive])==='closed-archive-layout');
  const space=fs.statfsSync(job);c.need(Number.isSafeInteger(space.bavail*space.bsize)&&space.bavail*space.bsize>=2*1024**3+64*1024**2+16*1024**3);
  const target=path.join(job,'unpacked');fs.mkdirSync(target,{mode:0o700});custody.directory(target,true);
  c.native('/usr/bin/ditto',['-x','-k',archive,target],300000);c.need(fs.readdirSync(target).join(',')==='Aglit AI.app');custody.stable();return path.join(target,'Aglit AI.app');
}
function requireUnlockedExistingStore(keychain) {
  c.need(keychain===path.join(os.userInfo().homedir,'Library/Keychains/login.keychain-db'));
  const check=String.raw`import ctypes as c,os,stat,sys
p=sys.argv[1]; s=os.lstat(p); assert stat.S_ISREG(s.st_mode) and s.st_uid==os.getuid() and s.st_nlink==1 and os.path.realpath(p)==p
S=c.CDLL('/System/Library/Frameworks/Security.framework/Security'); S.SecKeychainSetUserInteractionAllowed.argtypes=[c.c_bool]; assert S.SecKeychainSetUserInteractionAllowed(False)==0
S.SecKeychainOpen.argtypes=[c.c_char_p,c.POINTER(c.c_void_p)]; S.SecKeychainGetStatus.argtypes=[c.c_void_p,c.POINTER(c.c_uint32)]
k=c.c_void_p(); f=c.c_uint32(); assert S.SecKeychainOpen(os.fsencode(p),c.byref(k))==0 and S.SecKeychainGetStatus(k,c.byref(f))==0 and f.value&1
print('existing-store-unlocked')`;
  c.need(c.native('/usr/bin/python3',['-I','-S','-c',check,keychain])==='existing-store-unlocked');
}
function admitPhysicalReturn(custody,app,input,signed,original) {
  // Close transient app-path custody before exclusive rename; original target
  // files remain held by the outer operation. The final tree is re-admitted.
  const resourceCustody=new c.Custody();let recovery;
  try { recovery=closed(read(resourceCustody,path.join(app,'Contents/Resources/customer-identify-recovery.json'),signed.recoveryInputSha256).value,recoveryRules);resourceCustody.stable(); }
  finally { resourceCustody.close(); }
  const originalCandidate=recovery.candidateRoot,profile=path.join(originalCandidate,'native-profile');
  c.need(recovery.toolingSourceCommit===input.sourceCommit&&recovery.materialSha256===signed.materialSha256&&
    recovery.originalAcceptanceReceiptSha256===signed.originalAcceptanceReceiptSha256&&recovery.originalAppAsarSha256===signed.originalAsarSha256&&
    path.dirname(originalCandidate)===path.dirname(input.candidateDirectory)&&originalCandidate!==input.candidateDirectory&&
    path.dirname(input.originalAcceptanceReceiptFile)===originalCandidate&&/^retained-artifact-acceptance-[a-f0-9]{7,40}\.json$/.test(path.basename(input.originalAcceptanceReceiptFile))&&
    original.signedApp===path.join(originalCandidate,'Aglit AI.app')&&original.qualificationExecuted===false&&original.distributionEligible===false);
  const build=path.dirname(input.signedReceiptFile);
  c.need(signed.signedApp===path.join(build,'Aglit AI.app')&&signed.archive.file===path.join(build,'signed-package.zip'));
  const model=c.native('/usr/sbin/sysctl',['-n','hw.model'],3000);
  c.need(/^(?:Mac|MacBookPro|MacBookAir|MacBook|Macmini|MacPro|MacStudio|iMacPro|iMac)\d+,\d+$/.test(model));
  // The same pure local-host-hardware binding, with the native UUID kept only in memory.
  const registry=c.native('/usr/sbin/ioreg',['-rd1','-c','IOPlatformExpertDevice'],3000);
  const matches=[...registry.matchAll(/"IOPlatformUUID"\s*=\s*"([^"]+)"/g)];
  const uuid=matches.length===1?matches[0][1].toLowerCase():'';
  c.need(/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(uuid)&&!/^0{8}-0{4}-0{4}-0{4}-0{12}$/.test(uuid));
  const hostBinding='customer-mac:'+c.sha(Buffer.from('aglit-customer-host-v1\0'+uuid+'\0'+path.resolve(profile)));
  c.need(c.sha(Buffer.from(hostBinding))===recovery.physicalHostBindingSha256);
  const restore=path.join(profile,'customer-mac-factory-v1',recovery.restoreId);
  const operation=read(custody,path.join(restore,'operation.json'),recovery.originalOperationSha256).value,owner=operation.owner;
  c.need(operation.kind==='customer-mac-factory-clone-v1'&&operation.state==='preparing'&&operation.restoreId===recovery.restoreId&&operation.vmId===recovery.vmId&&
    operation.catalogSha256===signed.materialSha256&&operation.runtimeReady===false&&operation.modelAccountsCopied===false&&operation.firstGuiLoginVerified===false&&
    owner?.kind==='customer-local-os-v1'&&owner.uid===process.getuid()&&owner.hostBinding===hostBinding&&typeof owner.installationId==='string');
  const installationFile=path.join(profile,'customer-local-owner/installation-id');ancestors(custody,path.dirname(installationFile));
  const installation=custody.file(installationFile,37,true);c.need(custody.hash(installation)===recovery.installationIdFileSha256&&custody.small(installation).toString()===owner.installationId+'\n');
  const stable={hostBinding:owner.hostBinding,installationId:owner.installationId,kind:owner.kind,uid:owner.uid};
  c.need(c.sha(Buffer.from(JSON.stringify(stable)))===recovery.stableOwnerCanonicalSha256);
  const config=path.join(restore,'tart/vms',recovery.vmId,'config.json');ancestors(custody,path.dirname(config));
  c.need(custody.hash(custody.file(config,65536,true))===recovery.configurationSha256);custody.stable();
}
function options(args) {
  c.need((args.length===2||args.length===4)&&args[0]==='--input'&&path.isAbsolute(args[1])&&!/[\0\r\n]/.test(args[1]));
  c.need(args.length===2||args[2]==='--execute'&&args[3]===flag);return {input:args[1],execute:args.length===4};
}
async function main(args,worker=false) {
  const cli=options(args),custody=new c.Custody();try {
    if(worker)await supervision.assertOwnedWorker({repo,entry:__filename,input:cli.input});
    c.need(process.platform==='darwin'&&process.arch==='arm64'&&process.getuid()>0);
    const loaded=read(custody,cli.input),input=closed(loaded.value,rules),job=input.jobDirectory;
    c.need(path.dirname(cli.input)===job&&path.basename(cli.input)==='continuation-input.json');ancestors(custody,job);custody.directory(job,true);
    const signed=closed(read(custody,input.signedReceiptFile,input.signedReceiptSha256).value,signedRules.$defs.receipt);
    c.need(signed.sourceCommit===input.sourceCommit&&path.basename(input.signedReceiptFile)==='signed-package-receipt.json');
    t.frozen(input.sourceCommit);custody.stable();
    if(!cli.execute)return {kind:'aglit-customer-mac-identify-notary-continuation-plan-v1',sourceCommit:input.sourceCommit,operation:input.operation,inputSha256:loaded.sha256,nativeExecuted:false,distributionEligible:false};
    supervision.admitCanonicalQueues(repo);
    if(!worker)return await supervision.runOwnedWorker({repo,entry:__filename,input:cli.input,deadlineMs:1200000});
    const base=path.join(os.userInfo().homedir,'.aglit-ai/pipelines/artifacts');let receipt,receiptFile;
    if(input.operation==='original-vm-notarize') {
      c.need(path.dirname(job)===base&&/^customer-identify-notary-[a-f0-9-]{36}$/.test(path.basename(job))&&path.basename(input.archiveFile)==='signed-package.zip');
      const precedent=read(custody,input.precedentReceiptFile,input.precedentReceiptSha256,true).value;
      c.need(precedent.kind==='aglit-retained-qualification-notary-receipt-v4'&&precedent.stage==='notarized-retained-artifact-validated'&&precedent.success===true&&precedent.credentialExportOrProfileChange===false&&precedent.compileOrResign===false&&precedent.distributionEligible===false);
      const profile=precedent.existingPublicProfile,keychain=precedent.explicitExistingKeychain;
      c.need(typeof profile==='string'&&/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(profile));
      // Only the own frozen checkout's pinned tool may execute. Input hashes
      // assert the reviewed public implementation; they never select authority.
      const canonical=fs.realpathSync(createRequire(path.join(repo,'packages/desktop-app/package.json')).resolve('@electron/notarize'));
      const moduleFile=input.notarizerModuleFile;
      c.need(moduleFile===canonical&&canonical.startsWith(path.join(repo,'node_modules')+path.sep)&&path.basename(canonical)==='index.js'&&path.basename(path.dirname(canonical))==='lib');
      ancestors(custody,path.dirname(moduleFile));
      c.need(input.notarizerModuleSha256===notarizerCode.index&&input.notarytoolImplementationSha256===notarizerCode.notarytool&&
        custody.hash(custody.file(moduleFile,1048576))===notarizerCode.index&&custody.hash(custody.file(path.join(path.dirname(moduleFile),'notarytool.js'),1048576))===notarizerCode.notarytool);
      const notarizer=t.isolatedTool('@electron/notarize','3.1.1');
      const app=unpack(custody,input.archiveFile,signed.archive.sha256,signed.archive.bytes,job);signature(app,false);c.need(payload(app,signed).ticket===null);
      phase='qualification-notarize';requireUnlockedExistingStore(keychain);custody.stable();t.frozen(input.sourceCommit);
      // Existing v4 service/operator provides its already-approved in-place store context. Never unlock or transport credentials here.
      await notarizer.module.notarize({appPath:app,keychainProfile:profile,keychain,tool:'notarytool'});
      signature(app,true);const tree=payload(app,signed);c.need(tree.ticket&&tree.ticket.bytes>0);custody.stable();
      const returned=path.join(job,'notarized-package.zip');c.need(!fs.existsSync(returned));
      const space=fs.statfsSync(job);c.need(space.bavail*space.bsize>=16*1024**3+tree.bytes+64*1024**2);
      c.native('/usr/bin/ditto',['-c','-k','--sequesterRsrc','--keepParent',app,returned],300000);fs.chmodSync(returned,0o600);
      const afterArchive=fs.statfsSync(job);c.need(afterArchive.bavail*afterArchive.bsize>=16*1024**3);
      const archive=custody.file(returned,3*1024**3,true);c.need(payload(app,signed).sha256===tree.sha256);fs.fsyncSync(archive.fd);
      receipt=closed({kind:'aglit-customer-mac-identify-retained-notary-receipt-v1',sourceCommit:input.sourceCommit,stage:'notarized-retained-artifact-validated',signedReceiptSha256:input.signedReceiptSha256,sourceSignedArchiveSha256:signed.archive.sha256,signedTreeSha256:tree.sha256,stapledTicketSha256:tree.ticket.sha256,precedentReceiptSha256:input.precedentReceiptSha256,returnedArchiveFile:returned,returnedArchiveSha256:custody.hash(archive),returnedArchiveBytes:archive.size,existingPublicProfile:profile,explicitExistingKeychain:keychain,success:true,actualAppleAcceptanceAndStapling:true,strictPublisherGatekeeperPassed:true,nativeExecuted:false,qualificationExecuted:false,distributionEligible:false,credentialOrProfileChange:false,compileOrResign:false},rules.$defs.notaryReceipt);receiptFile=path.join(job,'notary-receipt.json');
    } else {
      c.need(input.operation==='physical-accept'&&path.dirname(input.candidateDirectory)===base&&/^customer-factory-identify-recovery-[a-f0-9-]{36}$/.test(path.basename(input.candidateDirectory))&&path.dirname(job)===input.candidateDirectory&&/^notary-return-[a-f0-9-]{36}$/.test(path.basename(job))&&path.basename(input.archiveFile)==='notarized-package.zip');
      ancestors(custody,input.candidateDirectory);custody.directory(input.candidateDirectory,true);
      c.need(path.dirname(path.dirname(input.signedReceiptFile))===input.candidateDirectory&&/^build-[a-f0-9-]{36}$/.test(path.basename(path.dirname(input.signedReceiptFile))));
      const notary=closed(read(custody,input.notaryReceiptFile,input.notaryReceiptSha256).value,rules.$defs.notaryReceipt);
      c.need(notary.sourceCommit===input.sourceCommit&&notary.signedReceiptSha256===input.signedReceiptSha256&&notary.sourceSignedArchiveSha256===signed.archive.sha256&&notary.signedTreeSha256===signed.signedTreeSha256);
      const original=read(custody,input.originalAcceptanceReceiptFile,signed.originalAcceptanceReceiptSha256,true).value;
      c.need(original.kind==='aglit-retained-qualification-artifact-acceptance-v1'&&original.notarized===true&&original.asarSha256===signed.originalAsarSha256&&original.materialSha256===signed.materialSha256);
      const app=unpack(custody,input.archiveFile,notary.returnedArchiveSha256,notary.returnedArchiveBytes,job);phase='qualification-final-rename';signature(app,true);
      const tree=payload(app,signed);c.need(tree.ticket&&tree.ticket.sha256===notary.stapledTicketSha256);
      admitPhysicalReturn(custody,app,input,signed,original);
      const asar=t.isolatedTool('@electron/asar');c.need(c.sha(asar.module.extractFile(path.join(app,'Contents/Resources/app.asar'),'main.js'))===signed.mainSha256&&c.sha(asar.module.extractFile(path.join(app,'Contents/Resources/app.asar'),'package.json'))===signed.sealedPayload.packageJsonSha256);
      signature(original.signedApp,true);c.need(custody.hash(custody.file(path.join(original.signedApp,'Contents/Resources/app.asar'),2*1048576))===signed.originalAsarSha256);
      const space=fs.statfsSync(job);c.need(space.bavail*space.bsize>=16*1024**3);custody.stable();t.frozen(input.sourceCommit);
      const finalApp=path.join(input.candidateDirectory,'Aglit AI.app');c.need(!fs.existsSync(finalApp));
      c.native('/usr/bin/python3',['-I','-S','-c','import ctypes,sys; l=ctypes.CDLL("/usr/lib/libSystem.B.dylib",use_errno=True); f=l.renamex_np; f.argtypes=[ctypes.c_char_p,ctypes.c_char_p,ctypes.c_uint]; f.restype=ctypes.c_int; sys.exit(0 if f(sys.argv[1].encode(),sys.argv[2].encode(),4)==0 else 1)',app,finalApp]);
      custody.sync(input.candidateDirectory);signature(finalApp,true);c.need(payload(finalApp,signed).sha256===signed.signedTreeSha256);
      receipt=closed({kind:'aglit-customer-mac-identify-recovery-build-receipt-v1',sourceCommit:input.sourceCommit,stage:'physical-notary-acceptance-validated',signedReceiptSha256:input.signedReceiptSha256,notaryReceiptSha256:input.notaryReceiptSha256,returnedArchiveSha256:notary.returnedArchiveSha256,signedTreeSha256:tree.sha256,stapledTicketSha256:tree.ticket.sha256,buildInputSha256:signed.buildInputSha256,recoveryInputSha256:signed.recoveryInputSha256,materialSha256:signed.materialSha256,mainSha256:signed.mainSha256,asarSha256:signed.asarSha256,originalAcceptanceReceiptSha256:signed.originalAcceptanceReceiptSha256,signedApp:finalApp,notarized:true,strictPhysicalAcceptance:true,nativeExecuted:false,qualificationExecuted:false,distributionEligible:false,credentialOrProfileChange:false,compileOrResign:false},rules.$defs.finalReceipt);receiptFile=path.join(job,'final-build-receipt.json');
    }
    custody.stable();t.frozen(input.sourceCommit);const raw=JSON.stringify(receipt,null,2)+'\n';t.writeNew(receiptFile,raw);custody.sync(job);
    return closed({kind:'aglit-customer-mac-identify-notary-continuation-result-v1',sourceCommit:input.sourceCommit,operation:input.operation,receiptFile,receiptSha256:c.sha(Buffer.from(raw)),nativeExecuted:false,distributionEligible:false},rules.$defs.result);
  }finally{custody.close();}
}
async function commandLine(){const args=process.argv.slice(2);if(args.length===5&&args[4]==='--worker'){options(args.slice(0,4));await supervision.sendWorkerResult(await main(args.slice(0,4),true));}else process.stdout.write(JSON.stringify(await main(args))+'\n');}
if(require.main===module)commandLine().catch(async error=>{if(process.argv.at(-1)==='--worker')await supervision.reportBuildFailure(error,phase,'worker');process.stderr.write('Retained identify notary continuation rejected; inputs preserved.\n');process.exitCode=1;});
module.exports={main,options};
