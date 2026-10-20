#!/usr/bin/env node
'use strict';
// Native release owner only. Never boots a VM or creates qualification evidence.
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const { createHash, randomUUID } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const c = require('../vm/mac/customer-factory-qualification/build-contract.cjs');
const inputSchema = require('./customer-mac-factory-publication-input.schema.json');
const catalogSchema = require('../../packages/host-app/electron/customer-mac-factory-consumer-v3.schema.json');
const bundleSchema = require('./customer-mac-factory-bundle.schema.json');
const { PART_BYTES, parsePublication, publicationPrefix, partKey } = require('./customer-mac-factory-publication-contract.cjs');
const {bindCheckpoint}=require('./customer-mac-factory-checkpoint.cjs');
const repo = path.resolve(__dirname, '../..');
const need = c.need;
function requireReadOnlyMode(mode) {
  // Clone qualification proves native lifecycle, not absence of private data in
  // the original opaque disk. No canonical exact-archive privacy audit exists.
  if (mode !== 'plan') throw Error('factory-image-privacy-audit-unavailable');
}
function cli(argv) {
  const result = { mode: 'plan' }; const seen = new Set();
  for (let at = 0; at < argv.length; at++) {
    const key = argv[at]; need(['--input','--plan','--local-stage','--stage','--publish'].includes(key) && !seen.has(key)); seen.add(key);
    if (key === '--input') { result.input = argv[++at]; need(typeof result.input === 'string' && path.isAbsolute(result.input) && !/[\0\r\n]/.test(result.input)); }
    else { need(!seen.has('mode')); seen.add('mode'); result.mode = key.slice(2); }
  }
  need(result.input); requireReadOnlyMode(result.mode); return result;
}
function rawFile(custody,item) {
  need(item.size<=1048576); const bytes=Buffer.alloc(item.size+1);let at=0;
  while(at<bytes.length){const count=fs.readSync(item.fd,bytes,at,bytes.length-at,at);if(!count)break;at+=count;}
  need(at===item.size);custody.stable();return bytes.subarray(0,at);
}
async function publish(options) {
  need(options && typeof options==='object' && !Array.isArray(options) && Object.keys(options).sort().join(',')==='input,mode' &&
    ['plan','local-stage','stage','publish'].includes(options.mode) && typeof options.input==='string' && path.isAbsolute(options.input) && !/[\0\r\n]/.test(options.input));
  requireReadOnlyMode(options.mode);
  need(process.platform==='darwin' && process.arch==='arm64' && process.getuid()>0);
  const custody=new c.Custody(); let output;
  try {
    const request=c.parse(custody.small(custody.file(options.input,65536,true)).toString('utf8'));
    c.validate(request,inputSchema,0,inputSchema);
    const candidate=request.candidateDirectory,base=path.join(os.homedir(),'.aglit-ai/purgeable-artifacts');
    need(path.dirname(candidate)===base);custody.directory(base);custody.directory(candidate,true);
    // Require the genuine observation before hashes, credentials, output or cloud writes.
    const observationRaw=custody.small(custody.file(path.join(candidate,'qualification-observation.json'),65536,true));
    const observation=c.parse(observationRaw.toString('utf8'));
    c.validate(observation,inputSchema.$defs.observation,0,inputSchema);
    const completion=c.parse(custody.small(custody.file(path.join(candidate,'qualification-completion.json'),65536,true)).toString('utf8'));
    c.validate(completion,inputSchema.$defs.completion,0,inputSchema);need(completion.observationSha256===c.sha(observationRaw));
    const app=path.join(candidate,'Aglit AI.app'),resources=path.join(app,'Contents/Resources'),profile=path.join(candidate,'native-profile');
    for(const folder of [app,path.join(app,'Contents'),resources,path.join(app,'Contents/MacOS'),profile])custody.directory(folder);
    const buildInput=c.buildInput(custody.small(custody.file(path.join(candidate,'qualification-build-input.json'),65536,true)).toString('utf8'));
    need(buildInput.candidateDirectory===candidate);
    const buildReceipt=c.result(c.parse(custody.small(custody.file(path.join(candidate,'qualification-build-receipt.json'),65536,true)).toString('utf8')),'receipt');
    const source=buildInput.toolingSourceCommit;
    need(buildReceipt.sourceCommit===source && buildReceipt.materialSha256===buildInput.materialSha256 &&
      path.basename(path.dirname(buildReceipt.signedApp))===path.basename(candidate) && path.basename(buildReceipt.signedApp)==='Aglit AI.app');
    const frozen=()=>{need(c.native('/usr/bin/git',['-C',repo,'rev-parse','HEAD'])===source && !c.native('/usr/bin/git',['-C',repo,'status','--porcelain','--untracked-files=normal']));custody.stable();};
    const materialFile=custody.file(path.join(resources,'customer-mac-factory-qualification.json'),65536);
    const materialRaw=custody.small(materialFile),inputSha256=c.sha(materialRaw),material=c.materialInput(materialRaw.toString('utf8'));
    need(material.kind==='aglit-customer-mac-shared-admin-qualification-input-v1' && buildInput.materialSha256===inputSha256);
    const importantBasis=buildReceipt.kind==='aglit-customer-mac-factory-qualification-build-receipt-v2';
    let capacityHelper;
    if(importantBasis){
      need(buildInput.kind==='aglit-customer-mac-factory-qualification-build-input-v2' && completion.kind==='aglit-customer-mac-factory-qualification-completion-v2');
      const required=material.archive.bytes+material.image.diskBytes+32*1024**3,capacity=completion.capacity;
      need(capacity.requiredImportantBytes===required && capacity.observedImportantBytes>=required &&
        buildReceipt.capacityPolicy.requiredImportantBytes===required &&
        Object.entries(buildInput.restoreHelper).every(([key,value])=>capacity.restoreHelper[key]===value && buildReceipt.capacityPolicy.restoreHelper[key]===value));
      capacityHelper=custody.file(path.join(resources,'customer-restore-image'),1048576);
      need(capacityHelper.size===buildInput.restoreHelper.bytes && custody.hash(capacityHelper)===buildInput.restoreHelper.sha256 &&
        buildReceipt.helpers['customer-restore-image'].bytes===capacityHelper.size && buildReceipt.helpers['customer-restore-image'].sha256===buildInput.restoreHelper.sha256);
      c.signedRestoreHelper(capacityHelper.file,buildInput.restoreHelper);
    }else need(buildInput.kind==='aglit-customer-mac-factory-qualification-build-input-v1' && completion.kind==='aglit-customer-mac-factory-qualification-completion-v1');
    const namespace=path.join(profile,'customer-mac-factory-v1',observation.restoreId);
    for(const folder of [path.join(profile,'customer-mac-factory-v1'),namespace,path.join(profile,'customer-local-owner')])custody.directory(folder,true);
    const checkpointRaw=custody.small(custody.file(path.join(namespace,'first-desktop.json'),65536,true));
    const checkpointSha256=c.sha(checkpointRaw);need(checkpointSha256===observation.checkpointSha256);
    const installation=custody.small(custody.file(path.join(profile,'customer-local-owner/installation-id'),37,true)).toString('utf8');need(installation.endsWith('\n') && installation.length===37);
    bindCheckpoint(c.parse(checkpointRaw.toString('utf8')),observation,material,inputSha256,profile,installation.slice(0,-1));
    frozen();
    custody.file(path.join(app,'Contents/Info.plist'),65536);custody.file(path.join(app,'Contents/MacOS/Aglit AI'),256*1024**2);
    const asar=custody.file(path.join(resources,'app.asar'),1024**3),asarSha256=custody.hash(asar);
    need(asarSha256===buildReceipt.asarSha256 && material.archive.sha256===buildReceipt.archiveSha256);
    const helperNames=['customer-tart-channel','customer-mac-vnc-client','customer-guest-desktop-observer','customer-tart-lifetime'];
    const helpers=helperNames.map(name=>{const item=custody.file(path.join(resources,name),1048576);return{name,item,sha256:custody.hash(item)};});
    for(const helper of helpers)need(buildReceipt.helpers[helper.name].sha256===helper.sha256 && buildReceipt.helpers[helper.name].bytes===helper.item.size);
    need(helpers[0].sha256===material.transportHelperSha256 && helpers[1].sha256===material.desktopPayload.vncHelperSha256 &&
      helpers[2].sha256===material.desktopPayload.observerSha256 && helpers[2].item.size===material.desktopPayload.observerBytes &&
      helpers[3].sha256===material.lifetimeHelper.sha256 && helpers[3].item.size===material.lifetimeHelper.bytes);
    const stopped=()=>{
      const state=spawnSync('/bin/ps',['-axo','pid=,command='],{encoding:'utf8',timeout:10000,maxBuffer:1024**2});need(!state.error && state.status===0);
      for(const line of state.stdout.split('\n')){const match=/^\s*(\d+)\s+(.*)$/.exec(line);if(!match||Number(match[1])===process.pid)continue;
        need(![app,profile,observation.vmId,observation.restoreId].some(value=>match[2].includes(value)));}
    };
    const nativeAdmission=()=>{
      frozen();stopped();need(custody.hash(asar)===asarSha256);
      // An orphaned Virtualization provider has no VM identifier in argv.
      // Native holders of these exact files must be absent too.
      for(const vm of ['factory-'+material.manifest.factoryId,observation.vmId])for(const leaf of ['disk.img','config.json','nvram.bin']){
        const file=path.join(namespace,'tart/vms',vm,leaf);custody.directory(path.dirname(file));
        const stat=fs.lstatSync(file);need(stat.isFile()&&!stat.isSymbolicLink()&&stat.uid===process.getuid()&&stat.nlink===1&&fs.realpathSync(file)===file);
        const holders=spawnSync('/usr/sbin/lsof',['-nP','-t','--',file],{encoding:'utf8',timeout:30000,maxBuffer:65536});
        need(!holders.error&&holders.status===1&&!holders.stdout.trim()&&!holders.stderr.trim());
      }
      c.native('/usr/bin/codesign',['--verify','--deep','--strict','--all-architectures','-R',c.publisher,app]);
      c.signedPublisherHelper(path.join(app,'Contents/MacOS/Aglit AI'));
      need(c.native('/usr/libexec/PlistBuddy',['-c','Print :CFBundleIdentifier',path.join(app,'Contents/Info.plist')])==='ai.aglit.desktop');
      need(c.native('/usr/sbin/spctl',['--status'])==='assessments enabled');
      c.native('/usr/sbin/spctl',['--assess','--type','execute',app]);c.native('/usr/bin/xcrun',['stapler','validate',app]);
      for(const helper of helpers){need(custody.hash(helper.item)===helper.sha256);if(helper.name==='customer-tart-lifetime')c.signedCurrentLifetimeHelper(helper.item.file);else c.signedHelper(helper.item.file);}
      if(capacityHelper){need(custody.hash(capacityHelper)===buildInput.restoreHelper.sha256);c.signedRestoreHelper(capacityHelper.file,buildInput.restoreHelper);}
      custody.stable();
    };
    nativeAdmission();
    const archive=custody.file(path.join(candidate,'factory.tvm'),68719476736,true);need(archive.size===material.archive.bytes && custody.hash(archive)===material.archive.sha256);
    // All four references point to the actual complete checkpoint containing these proofs.
    const qualification=Object.fromEntries(Object.keys(catalogSchema.properties.qualification.properties).map(key=>[key,checkpointSha256]));
    const catalog={...material,kind:catalogSchema.properties.kind.const,archive:{...material.archive,url:'https://console.aglit.ai/api/downloads/customer/mac/factories/'+material.archive.sha256+'.tvm'},qualification};
    c.validate(catalog,catalogSchema,0,catalogSchema);
    const catalogRaw=Buffer.from(JSON.stringify(catalog,null,2)+'\n'),catalogSha256=c.sha(catalogRaw);
    const parts=[];const whole=createHash('sha256');
    const storage=['plan','local-stage'].includes(options.mode)?null:await require('./customer-factory-github.cjs').customerFactoryStorage(material.archive.sha256);
    for(let at=0;at<archive.size;at+=PART_BYTES){
      const bytes=Buffer.alloc(Math.min(PART_BYTES,archive.size-at));let read=0;
      while(read<bytes.length){const count=fs.readSync(archive.fd,bytes,read,bytes.length-read,at+read);need(count>0);read+=count;}
      const digest=c.sha(bytes);parts.push({sha256:digest,bytes:bytes.length});whole.update(bytes);custody.stable();stopped();
      if(storage){const key=partKey(material.archive.sha256,parts.length-1);await storage.create(key,bytes,'application/octet-stream');
        const observed=await storage.get(key);need(observed && observed.length===bytes.length && observed.equals(bytes));custody.stable();
        process.stderr.write(JSON.stringify({part:parts.length,parts:Math.ceil(archive.size/PART_BYTES),verified:true})+'\n');}
    }
    need(whole.digest('hex')===material.archive.sha256);nativeAdmission();
    const manifest=parsePublication({kind:'aglit-customer-mac-factory-publication-v1',archiveSha256:material.archive.sha256,archiveBytes:archive.size,catalogSha256,checkpointSha256,partBytes:PART_BYTES,parts},material.archive.sha256);
    if(options.mode==='plan')return{kind:'aglit-customer-mac-factory-publication-plan-v1',state:'native-qualified-inputs-admitted',archiveSha256:material.archive.sha256,archiveBytes:archive.size,catalogSha256,checkpointSha256,parts:parts.length,published:false};
    const manifestRaw=Buffer.from(JSON.stringify(manifest)+'\n');
    output=path.join(base,(options.mode==='local-stage'?'customer-factory-local-stage-':'customer-factory-publication-')+randomUUID());fs.mkdirSync(output,{mode:0o700});custody.directory(output,true);
    const write=(leaf,bytes,mode=0o600)=>{
      const file=path.join(output,leaf),content=Buffer.isBuffer(bytes)?bytes:Buffer.from(bytes);
      const fd=fs.openSync(file,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_NOFOLLOW,mode);
      try{fs.writeFileSync(fd,content);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
      need(custody.hash(custody.file(file,content.length))===c.sha(content));
    };
    write('customer-mac-factory.json',catalogRaw);
    const bundle={kind:'aglit-customer-mac-factory-bundle-v1',sourceCommit:source,catalogSha256,catalogBytes:catalogRaw.length};
    for(const [index,prefix]of ['transportHelper','vncHelper','observer','lifetimeHelper'].entries()){
      const helper=helpers[index],bytes=rawFile(custody,helper.item);write(helper.name,bytes,0o700);bundle[prefix+'Sha256']=helper.sha256;bundle[prefix+'Bytes']=bytes.length;
    }
    c.validate(bundle,bundleSchema,0,bundleSchema);write('customer-mac-factory-bundle.json',JSON.stringify(bundle,null,2)+'\n');write('manifest.json',manifestRaw);
    if(options.mode==='local-stage'){
      // A new APFS clone preserves the actual qualified archive without a large
      // second allocation or a fallback copy. Original inputs remain untouched.
      const localArchive=path.join(output,'factory.tvm');nativeAdmission();custody.stable();
      fs.copyFileSync(archive.file,localArchive,fs.constants.COPYFILE_EXCL|fs.constants.COPYFILE_FICLONE_FORCE);
      fs.chmodSync(localArchive,0o600);
      const copied=custody.file(localArchive,68719476736,true);
      need(copied.size===archive.size&&custody.hash(copied)===material.archive.sha256);
      const sync=fs.openSync(localArchive,fs.constants.O_RDWR|fs.constants.O_NOFOLLOW);
      try{const a=fs.fstatSync(sync),b=fs.fstatSync(copied.fd);need(a.dev===b.dev&&a.ino===b.ino);fs.fsyncSync(sync);}finally{fs.closeSync(sync);}
      custody.stable();nativeAdmission();
    }
    if(options.mode==='publish'){
      nativeAdmission();const key=publicationPrefix(material.archive.sha256)+'/manifest.json';await storage.create(key,manifestRaw,'application/json');
      const observed=await storage.get(key);need(observed && observed.equals(manifestRaw));custody.stable();
      await storage.commit();nativeAdmission();
      // Actual product route and bytes must agree before publication is reported verified.
      const response=await fetch(catalog.archive.url,{redirect:'error',signal:AbortSignal.timeout(3600000)});need(response.ok && response.body);
      let count=0;const digest=createHash('sha256');const reader=response.body.getReader();
      try{for(;;){const next=await reader.read();if(next.done)break;count+=next.value.byteLength;need(count<=archive.size);digest.update(next.value);}}
      finally{await reader.cancel().catch(()=>undefined);reader.releaseLock();}
      need(count===archive.size && digest.digest('hex')===material.archive.sha256);nativeAdmission();
    }
    const receipt={kind:'aglit-customer-mac-factory-publication-receipt-v1',state:options.mode==='publish'?'published-https-bytes-verified':options.mode==='local-stage'?'local-qualified-bundle-prepared':'private-parts-verified',sourceCommit:source,archiveSha256:material.archive.sha256,archiveBytes:archive.size,catalogSha256,checkpointSha256,parts:parts.length,published:options.mode==='publish',publicArchiveUrl:options.mode==='publish'?catalog.archive.url:null,outputDirectory:output};
    write('publication-receipt.json',JSON.stringify(receipt,null,2)+'\n');custody.sync(output);return receipt;
  } finally { custody.close(); }
}
if(require.main===module)Promise.resolve().then(async()=>{
  const args=process.argv.slice(2),options=cli(args);
  if(!process.env.AGLIT_HEAVY_DEPLOY_LEASE_OWNER_PID){
    const child=spawnSync(process.execPath,[path.join(__dirname,'with-heavy-deploy-lease.js'),'--label','customer-mac-factory-publication','--wait-ms','60000','--',process.execPath,path.join(repo,'scripts/dev/low-resource-run.js'),'--',process.execPath,__filename,...args],{stdio:'inherit'});
    need(!child.error&&child.status===0);return;
  }
  const result=await publish(options);process.stdout.write(JSON.stringify(result)+'\n');
}).catch(error=>{process.stderr.write(error?.message==='factory-image-privacy-audit-unavailable'?'Factory image distribution blocked: canonical exact-archive privacy audit unavailable. No upload was started.\n':'Native qualified factory publication stopped; preserve original inputs, draft GitHub assets and any publication record.\n');process.exitCode=1;});
module.exports={publish};
