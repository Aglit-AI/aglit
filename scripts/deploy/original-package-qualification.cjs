'use strict';
// Original PackageCD receipts are a distinct provenance family. Never manufacture
// a resource-job candidate, producer occurrence, or old byte-verifier receipt.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const files=require('./package-receipt-files.cjs'),builds=require('./package-build-receipt.cjs');
const contract=require('../../packages/host-setup-shared/src/contracts/customer-download-native-acceptance.cjs');
const {processIdentity,hashFile}=require('../../packages/host-setup-shared/src/native/customer-download-process.cjs');
const schema=require('./original-package-qualification.schema.json');
const root=path.resolve(__dirname,'../..'),uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const need=(v,message='Original PackageCD qualification provenance unavailable')=>{if(!v)throw Error(message);};
const same=(a,b)=>contract.canonical(a)===contract.canonical(b);
const buildAssets=receipt=>receipt.assets.map(({name,size,sha256})=>({name,size,sha256}));
const platform=()=>process.platform==='darwin'&&process.arch==='arm64'?'mac':process.platform==='win32'&&process.arch==='x64'?'win':null;
function evidence(file){const original=files.read(file);need(original);return{file,original,value:JSON.parse(original.bytes)};}
function registryEmployee(source,employeeId,nativePlatform,channel){
 const {execFileSync}=require('node:child_process');
 const git=args=>execFileSync('git',['--no-optional-locks','-c','core.fsmonitor=false',...args],{cwd:root,encoding:'utf8',timeout:10000,maxBuffer:1048576,env:{...process.env,GIT_NO_LAZY_FETCH:'1',GIT_TERMINAL_PROMPT:'0',GIT_NO_REPLACE_OBJECTS:'1'}}).trim();
 const registry=JSON.parse(git(['show',source+':packages/pipeline-app/data/managed-device-registry.json']));
 const matches=registry.filter(row=>row.employeeId===employeeId);need(matches.length===1);
 const employee=matches[0],fixed=nativePlatform==='win'?{deviceId:'ecc0ab8810cb1ebf',host:'allens-windows.tailnet.ts.net',hostBinding:'89a8789a-a446-7914-ad3d-d843ae4e4089',owner:'S-1-5-21-1778931381-4266543411-850914771-1001'}:{deviceId:'6274c588cc041450',host:'allens-macbook-pro.tailnet.ts.net',hostBinding:'5945f500-1e21-577a-b356-ac3c6654a236',owner:'501'};
 need(employee.deviceId===fixed.deviceId&&(employee.rolloutHostDns||employee.dns)===fixed.host&&employee.platform===(nativePlatform==='win'?'win':'mac'));
 const plan=require('../../packages/pipeline-app/scripts/package-pipeline-config.cjs').packageConfig(root,'packages/host-app',source);
 const command=channel==='canary'?'deploy:verify-canary':'deploy:verify-production';
 const nodes=plan?.nodes.filter(node=>node.workflow&&node.command===command&&node.platform===process.platform&&node.employeeId===employeeId);
 need(nodes?.length===1,'Frozen Host verification workflow and employee required');
 return{deviceId:employee.deviceId,employeeId,originalHostDns:fixed.host,hostBinding:fixed.hostBinding,owner:fixed.owner,publicKeyFingerprint:employee.deviceIdentity.publicKeyFingerprint,configSha256:plan.sha256,nodeKey:nodes[0].key,sourceTree:git(['rev-parse',source+'^{tree}'])};
}
function nativeInput(built,selected,buildOperation,selector=process.env.AGLIT_PACKAGE_CD_NATIVE_BUILD_INPUT){need(typeof selector==='string'&&path.isAbsolute(selector));
 const descriptor=evidence(selector);let seal;
 if(built.platform==='win'){
  seal=evidence(path.join(root,'.deploy-state','windows-native-inputs-'+selected.original.sha256+'.json'));
  need(seal.value.kind==='aglit-windows-package-build-input-binding-v1'&&seal.value.package==='host-app'&&seal.value.sourceCommit===built.source);
 }else{
  const allocation=buildOperation.value.outputLifecycleVersion===1?require('./package-output-allocation.cjs').releasedDirectory(built.directory,root,built.source):null;
  seal=evidence(path.join(allocation?allocation.allocation.capsule:path.dirname(built.directory),'host-native-inputs.json'));
  need(seal.value.source===built.source);
 }
 need(seal.value.buildReceiptSha256===selected.original.sha256&&seal.value.nativeBuildInputSha256===descriptor.original.sha256);
 return{descriptor,seal};
}
function sourceEvidence(request,retained){
 need(contract.matches(schema,request)&&platform());
 const source=builds.sourceHead(root);need(retained?source===retained.sourceCommit:source===process.env.AGLIT_PACKAGE_CD_SOURCE_COMMIT&&request.employeeId===process.env.AGLIT_PACKAGE_CD_EMPLOYEE_ID);
 if(process.platform==='win32')require('../../packages/pipeline-app/src/original-windows-launch-context.cjs').assertOriginalWindowsLimitedHost();
 // A closed fixed qualifier supplies this channel; other inherited selectors grant nothing.
 need(retained||request.channel===process.env.AGLIT_PACKAGE_CD_QUALIFICATION_CHANNEL);
 const nativePlatform=platform(),employee=registryEmployee(source,request.employeeId,nativePlatform,request.channel);
 const selected=evidence(path.join(root,'.deploy-state/host-app-package.json')),built=selected.value;builds.validateBuild(built,'host-app',nativePlatform);need(built.source===source&&built.continuous===true);
 let capsule;
 if(nativePlatform==='mac'&&fs.existsSync(path.join(path.dirname(built.directory),'allocation-owner.json')))capsule=require('./package-output-allocation.cjs').releasedDirectory(built.directory,root,source).allocation.capsule;
 else{
  const suffix=/^(?:customer|github-build)-([a-f0-9-]{36})$/.exec(path.basename(built.directory))||/^github-build-([a-f0-9-]{36})$/.exec(path.basename(path.dirname(built.directory)));
  need(suffix&&uuid.test(suffix[1]));capsule=path.join(os.homedir(),'.aglit-ai/release-artifacts/.package-operations-host-app',suffix[1]);
 }
 files.directory(capsule,true);const operation=evidence(path.join(capsule,'operation.json')),archived=evidence(path.join(capsule,'built-package-receipt.json')),op=operation.value;
 need(op.kind==='aglit-native-package-build-operation-v1'&&op.version===1&&uuid.test(op.id)&&path.basename(capsule)===op.id&&op.packageName==='host-app'&&op.platform===nativePlatform&&op.sourceRoot===root&&op.source===source&&op.marketingVersion===built.version&&op.stateFile===selected.file&&op.state==='built'&&typeof op.finishedAt==='string'&&op.selectedReceiptPublished===true&&op.builtReceiptSha256===archived.original.sha256&&op.selectedReceiptSha256===selected.original.sha256&&archived.original.bytes.equals(selected.original.bytes)&&op.plannedOutputs.outputDirectory===built.directory,'Actual completed original build capsule required');
 const publication=evidence(request.publicationEvidencePath),pub=publication.value,pubRoot=path.join(os.homedir(),'.aglit-ai/release-artifacts/.package-publication-staging');
 need(publication.file===path.join(pubRoot,pub.id,'operation.json')&&uuid.test(pub.id));files.directory(path.dirname(publication.file),true);
 const repo='Aglit-AI/host-app-release'+(request.channel==='canary'?'-canary':'');
 need(pub.kind==='aglit-package-publication-stage-v1'&&pub.version===1&&pub.packageName==='host-app'&&pub.platform===nativePlatform&&pub.sourceRoot===root&&pub.requestedSource===source&&pub.releaseVersion===built.version&&pub.originalDirectory===built.directory&&same(pub.originalAssets,built.assets)&&['published','cleanup-deferred','cleaned'].includes(pub.state)&&pub.publication?.published===true&&pub.publication.repository===repo&&pub.publication.sourceCommit===source&&pub.publication.version===built.version&&pub.publication.platform===nativePlatform&&/^[a-f0-9]{64}$/.test(pub.publication.publicSnapshotSha256),'Actual completed original publication required');
 const receipt=require('./github-package-contract.cjs').parseReceipt(request.receipt),receiptHash=files.hash(Buffer.from(JSON.stringify(receipt)+'\n'));
 need(receipt.package==='host-app'&&receipt.platform===nativePlatform&&receipt.sourceCommit===source&&receipt.version===built.version&&same(buildAssets(receipt),built.assets)&&pub.assets?.some(row=>row.name==='github-release-'+nativePlatform+'.json'&&row.sha256===receiptHash),'Public receipt differs from original sealed publication');
 const native=nativeInput(built,selected,operation,retained?.evidence[4].file);
 return{source,nativePlatform,employee,selected,built,operation,archived,publication,native,receipt,receiptHash};
}
function assertEvidence(values){for(const value of values)files.unchanged(value.file,value.original);}
function verifyAssets(built){
 files.directory(built.directory);
 const paths=built.assets.map(row=>path.join(built.directory,row.name));
 if(process.platform==='win32'){
  const observed=require('./customer-controller-windows-custody.cjs').admitWindowsArtifactFiles(paths);
  need(observed.length===built.assets.length&&observed.every((row,i)=>row.sha256===built.assets[i].sha256&&row.bytes===built.assets[i].size));
 }else for(let i=0;i<paths.length;i++){
  const stat=fs.lstatSync(paths[i]);need(stat.isFile()&&!stat.isSymbolicLink()&&stat.nlink===1&&stat.uid===process.getuid()&&!(stat.mode&0o022)&&stat.size===built.assets[i].size&&hashFile(paths[i])===built.assets[i].sha256);
 }
}

async function begin(request){
 const admitted=sourceEvidence(request),{source,nativePlatform,employee,built,receipt}=admitted;
 const originals=[admitted.selected,admitted.operation,admitted.archived,admitted.publication,admitted.native.descriptor,admitted.native.seal];
 const held=await files.holdAssets(built.directory,built.assets.map(row=>row.name),32*1024**3);
 try{
  need(same(held.assets,built.assets));
  // This function owns and closes the existing native publisher guardian. The
  // observation records that actual mechanism, never an unobserved child PID.
  const inspected=require('./github-package-release.cjs').inspect(built.directory,'host-app',nativePlatform,built.version,source,receipt.windowsSigningPolicy||'signed');
  need(same(inspected,receipt),'Fresh canonical native byte inspection differs from public receipt');held.assertUnchanged();assertEvidence(originals);
  const coordinator=processIdentity(process.pid),id=crypto.randomUUID();
  const namespace=path.join(os.homedir(),'.aglit-ai/pipelines/host-app/public-qualification');await files.privateDirectory(namespace,true);
  const directory=path.join(namespace,id);files.exclusiveDirectory(directory);
  const qualificationDirectory=path.join(directory,'qualification');files.exclusiveDirectory(qualificationDirectory);
  const operation={version:1,kind:'aglit-original-package-cd-qualification-v1',id,state:'prepared',sourceCommit:source,sourceTree:employee.sourceTree,platform:nativePlatform,channel:request.channel,employee,buildOperationId:admitted.operation.value.id,publicationOperationId:admitted.publication.value.id,coordinator,coordinatorExecutableSha256:hashFile(coordinator.executable),createdAt:Date.now(),qualificationDirectory,build:built,receipt,inspection:{kind:'aglit-original-package-native-inspection-v1',mechanism:'canonical-publisher-inspect-v1',inspectorSourceSha256:hashFile(path.join(root,'scripts/deploy/scan-github-release.py')),guardianSourceSha256:hashFile(path.join(root,'scripts/deploy/windows-release-inspector.cjs')),receiptSha256:admitted.receiptHash,completedAt:Date.now()},evidence:originals.map(row=>({file:row.file,sha256:row.original.sha256}))};
  files.exclusive(path.join(directory,'operation.json'),JSON.stringify(operation)+'\n');
  return{operationPath:path.join(directory,'operation.json'),operationSha256:files.read(path.join(directory,'operation.json')).sha256};
 }finally{held.close();}
}
function read(reference){
 need(reference&&Object.keys(reference).sort().join(',')==='operationPath,operationSha256'&&/^[a-f0-9]{64}$/.test(reference.operationSha256));
 const original=evidence(reference.operationPath),operation=original.value;need(Object.keys(operation).sort().join(',')==='build,buildOperationId,channel,coordinator,coordinatorExecutableSha256,createdAt,employee,evidence,id,inspection,kind,platform,publicationOperationId,qualificationDirectory,receipt,sourceCommit,sourceTree,state,version'&&Array.isArray(operation.evidence)&&operation.evidence.length===6);need(original.original.sha256===reference.operationSha256&&operation.kind==='aglit-original-package-cd-qualification-v1'&&operation.version===1&&operation.state==='prepared'&&uuid.test(operation.id)&&reference.operationPath===path.join(os.homedir(),'.aglit-ai/pipelines/host-app/public-qualification',operation.id,'operation.json'));
 const request={channel:operation.channel,employeeId:operation.employee.employeeId,publicationEvidencePath:operation.evidence.find(row=>row.file.endsWith(path.join(operation.publicationOperationId,'operation.json')))?.file,receipt:operation.receipt};
 const live=sourceEvidence(request,operation);need(live.operation.value.id===operation.buildOperationId&&live.publication.value.id===operation.publicationOperationId&&same(operation.employee,live.employee));
 for(const row of operation.evidence){const current=evidence(row.file);need(current.original.sha256===row.sha256);}
 verifyAssets(live.built);
 need(operation.inspection.kind==='aglit-original-package-native-inspection-v1'&&operation.inspection.mechanism==='canonical-publisher-inspect-v1'&&operation.inspection.receiptSha256===live.receiptHash&&operation.inspection.inspectorSourceSha256===hashFile(path.join(root,'scripts/deploy/scan-github-release.py'))&&operation.inspection.guardianSourceSha256===hashFile(path.join(root,'scripts/deploy/windows-release-inspector.cjs')));
 const inputSha256=original.original.sha256,candidate={sourceCommit:operation.sourceCommit,sourceTree:operation.sourceTree,versionString:operation.build.version,inputSha256,installerSha256:operation.receipt.assets[0].sha256,installerBytes:operation.receipt.assets[0].size,assets:operation.build.assets};
 const acceptanceRoot=path.join(operation.qualificationDirectory,'customer-download-native-acceptance'),inputRoot=path.join(acceptanceRoot,inputSha256),recordRoot=path.join(inputRoot,candidate.installerSha256);
 const core={sourceCommit:operation.sourceCommit,sourceTree:operation.sourceTree,platform:operation.platform,versionString:candidate.versionString,inputSha256,installerSha256:candidate.installerSha256,installerBytes:candidate.installerBytes,inspectionReceiptSha256:operation.inspection.receiptSha256,assets:candidate.assets};
 return{family:'original-package-cd',channel:operation.channel,root,platform:operation.platform,physical:true,operation,operationReference:reference,qualificationDirectory:operation.qualificationDirectory,outputs:path.dirname(reference.operationPath),recordRoot,acceptanceRoot,inputRoot,sourceTree:operation.sourceTree,job:{id:operation.id,sha:operation.sourceCommit,resourceId:'customer-download-'+operation.platform},inputSha256,releaseDirectory:operation.build.directory,receipt:operation.receipt,candidate,core,coreSha256:contract.hash(contract.canonical(core)),installer:path.join(operation.build.directory,operation.receipt.assets[0].name),config:{allowUnsignedWindows:operation.receipt.windowsSigningPolicy==='unsigned-user-accepted'}};
}
async function finish(reference){
 const ctx=read(reference);
 // Admission verifies actual installer lineage, setup/tools, both cold native
 // occurrences, and original-scope restoration. A caller cannot submit success.
 await require('./pipeline-customer-download-acceptance.cjs').admitPublicPhysical({family:'original-package-cd',reference},ctx.channel);
 const receipt=evidence(path.join(ctx.recordRoot,'receipt.json'));
 need(receipt.value.coreSha256===ctx.coreSha256&&receipt.value.producerSource===ctx.job.sha&&receipt.value.inputSha256===ctx.inputSha256&&receipt.value.installerSha256===ctx.candidate.installerSha256);
 const completion={kind:'aglit-original-package-cd-qualification-complete-v1',version:1,operationSha256:reference.operationSha256,receiptSha256:receipt.original.sha256,coreSha256:ctx.coreSha256,completedAt:Date.now()};
 files.exclusive(path.join(path.dirname(reference.operationPath),'completion.json'),JSON.stringify(completion)+'\n');
 return completion;
}
module.exports={begin,read,finish};

/** Locate only this producer's private publication capsules, then compare the
 * exact public platform receipt. No asset from this namespace is installed. */
async function publishedRequest(channel,employeeId){
 need(['canary','stable'].includes(channel)&&typeof employeeId==='string');
 const selected=evidence(path.join(root,'.deploy-state/host-app-package.json')),built=selected.value;
 builds.validateBuild(built,'host-app',platform());
 const repository='https://github.com/Aglit-AI/host-app-release'+(channel==='canary'?'-canary':'');
 const response=await fetch(repository+'/releases/download/v'+built.version+'/github-release-'+platform()+'.json',{redirect:'follow',signal:AbortSignal.timeout(30000)});
 need(response.ok&&response.body,'Exact published Host receipt unavailable');
 const chunks=[];let size=0;for await(const chunk of response.body){size+=chunk.length;need(size<=65536,'Bounded public Host receipt required');chunks.push(Buffer.from(chunk));}
 const receipt=require('./github-package-contract.cjs').parseReceipt(JSON.parse(Buffer.concat(chunks).toString('utf8')));
 need(receipt.sourceCommit===built.source&&receipt.version===built.version&&receipt.platform===built.platform&&same(buildAssets(receipt),built.assets),'Published Host bytes differ from selected original build');
 const namespace=path.join(os.homedir(),'.aglit-ai/release-artifacts/.package-publication-staging');files.directory(namespace,true);
 const names=fs.readdirSync(namespace);need(names.length<=256,'Use the exact retained publication operation; capsule lookup bound reached');
 const candidates=[];
 for(const name of names){if(!uuid.test(name))continue;const file=path.join(namespace,name,'operation.json'),row=evidence(file).value;
  if(row.packageName==='host-app'&&row.platform===built.platform&&row.requestedSource===built.source&&row.releaseVersion===built.version&&row.originalDirectory===built.directory&&row.publication?.repository==='Aglit-AI/host-app-release'+(channel==='canary'?'-canary':'')&&row.publication?.published===true)candidates.push(file);
 }
 need(candidates.length>0,'Completed original Host publication capsule required');
 // Equivalent repeated publications still undergo sourceEvidence's exact byte
 // and native seal checks. No time-based or filename-based custody inference.
 const request={channel,employeeId,publicationEvidencePath:candidates.sort()[0],receipt};
 sourceEvidence(request);files.unchanged(selected.file,selected.original);return request;
}
async function verifyPublished(channel,employeeId){
 const reference=await begin(await publishedRequest(channel,employeeId));
 // The collector retains this actual process occurrence throughout genuine
 // public download/install, automatic setup, native tools and ordinary reopen.
 await require('./pipeline-customer-download-acceptance.cjs').collectPublicPhysical({family:'original-package-cd',reference},channel);
 return finish(reference);
}
module.exports.publishedRequest=publishedRequest;
module.exports.verifyPublished=verifyPublished;
