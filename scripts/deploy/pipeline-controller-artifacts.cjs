'use strict';
// A controller revision is a distinct artifact. It is never an application candidate.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {execFileSync}=require('node:child_process');
const {readCandidate,digestPath}=require('./pipeline-artifacts.cjs');
const service='electron/runtime-generation-supervisor.js';
const sha=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
function runtimeRecord(app){
 const roots=[path.join(app,'Contents/Resources/app.asar.unpacked'),path.join(app,'Contents/Resources/app')];
 const records=roots.flatMap(root=>[root,path.join(root,'dist-electron/desktop-app')])
  .filter(root=>fs.existsSync(path.join(root,'build-info.json'))&&fs.existsSync(path.join(root,service)));
 if(records.length!==1)throw Error('Controller artifact requires one unambiguous unpacked runtime');
 const root=records[0],info=JSON.parse(fs.readFileSync(path.join(root,'build-info.json'),'utf8'));
 if(!Array.isArray(info.files)||typeof info.fingerprint!=='string')throw Error('Controller baseline manifest is unavailable');
 return {root,info};
}
function assembleControllerRevision(options){
 const keys=['baselineDirectory','baselineSource','baselineSha','baselineReceiptDigest','controllerDirectory','controllerSha','controllerReceiptDigest','outputDirectory','signingIdentity','signingKeychain'];
 if(!options||typeof options!=='object'||Object.keys(options).some(k=>!keys.includes(k))||keys.some(k=>typeof options[k]!=='string'))throw Error('Invalid controller assembly inputs');
 for(const k of ['baselineSha','controllerSha'])if(!/^[a-f0-9]{40}$/.test(options[k]))throw Error('Controller assembly requires exact source revisions');
 for(const k of ['baselineReceiptDigest','controllerReceiptDigest'])if(!/^[a-f0-9]{64}$/.test(options[k]))throw Error('Controller assembly requires sealed receipts');
 if(process.platform!=='darwin'||!/^Developer ID Application: [^\r\n]+ \([A-Z0-9]{10}\)$/.test(options.signingIdentity))throw Error('Controller assembly requires the configured Developer ID identity on macOS');
 for(const k of ['baselineDirectory','baselineSource','controllerDirectory','outputDirectory','signingKeychain'])if(!path.isAbsolute(options[k])||/[\r\n]/.test(options[k]))throw Error('Controller assembly paths must be absolute');
 const output=path.resolve(options.outputDirectory);
 for(const key of ['baselineDirectory','baselineSource','controllerDirectory']){
  const input=path.resolve(options[key]);
  if(output===input||output.startsWith(input+path.sep)||input.startsWith(output+path.sep))throw Error('Controller output must be isolated from source artifacts');
 }
 for(const [directory,digest] of [[options.baselineDirectory,options.baselineReceiptDigest],[options.controllerDirectory,options.controllerReceiptDigest]]){
  if(sha(fs.readFileSync(path.join(directory,'receipt.json')))!==digest)throw Error('Controller source receipt changed');
 }
 const baseline=readCandidate(options.baselineDirectory,options.baselineSha,['mac']).mac;
 const controller=readCandidate(options.controllerDirectory,options.controllerSha,['mac']).mac;
 const before=runtimeRecord(baseline.sourceApp),replacement=runtimeRecord(controller.sourceApp);
 if(before.info.gitCommit!==options.baselineSha||replacement.info.gitCommit!==options.controllerSha)throw Error('Controller source manifest revision mismatch');
 const sourceSha=execFileSync('git',['rev-parse','HEAD'],{cwd:options.baselineSource,encoding:'utf8'}).trim();
 if(sourceSha!==options.baselineSha)throw Error('Controller baseline build source changed');
 execFileSync('git',['diff','--quiet','HEAD','--','packages/desktop-app/scripts/write-build-info.js','packages/desktop-app/scripts/utils/electron-dist-paths.js','packages/desktop-app/electron-bootstrap.js'],{cwd:options.baselineSource,stdio:'pipe'});
 const serviceRecords=replacement.info.files.filter(f=>f.path===service);
 if(serviceRecords.length!==1)throw Error('Controller service identity is ambiguous');
 const bytes=fs.readFileSync(path.join(replacement.root,service));
 if(sha(bytes)!==serviceRecords[0].sha256||bytes.length!==serviceRecords[0].bytes)throw Error('Controller service bytes do not match sealed manifest');
 if(fs.existsSync(options.outputDirectory))throw Error('Controller revision already exists; never overwrite sealed artifacts');
 fs.mkdirSync(options.outputDirectory,{recursive:false,mode:0o700});
 const app=path.join(options.outputDirectory,'Aglit AI.app');
 fs.cpSync(baseline.sourceApp,app,{recursive:true,dereference:false,verbatimSymlinks:true,errorOnExist:true,force:false,mode:fs.constants.COPYFILE_FICLONE});
 const assembled=runtimeRecord(app);
 const baselineManifest=path.join(options.outputDirectory,'baseline-build-info.json');
 fs.writeFileSync(baselineManifest,JSON.stringify(before.info),{flag:'wx',mode:0o600});
 // Use the baseline's actual fingerprint algorithm and retained bootstrap source.
 // A no-change rewrite must reproduce every component identity and file record.
 // Older sealed manifests can use a different aggregate-fingerprint recipe;
 // declare that normalization separately instead of claiming the owner changed.
 const dist=path.join(options.outputDirectory,'manifest-work');
 fs.mkdirSync(dist);fs.symlinkSync(assembled.root,path.join(dist,'desktop-app'));
 const env={...process.env,AGLIT_ELECTRON_DIST_DIR:dist,AGLIT_CONTROLLER_SERVICE_REVISION_BASELINE:baselineManifest,AGLIT_DEPLOY_SOURCE_COMMIT:options.baselineSha};
 delete env.PIPELINE_RUNNER_TOKEN;delete env.PIPELINE_BUILD_TOKEN;delete env.PIPELINE_GITHUB_TOKEN;
 const rewrite=()=>execFileSync(process.execPath,[path.join(options.baselineSource,'packages/desktop-app/scripts/write-build-info.js')],{cwd:options.baselineSource,env,stdio:'pipe',timeout:30000});
 rewrite();
 const normalized=runtimeRecord(app).info;
 if(normalized.supervisorFingerprint!==before.info.supervisorFingerprint||normalized.publisherFingerprint!==before.info.publisherFingerprint||JSON.stringify(normalized.files)!==JSON.stringify(before.info.files)||JSON.stringify(normalized.uiBuild)!==JSON.stringify(before.info.uiBuild))throw Error('Baseline component identity cannot be reproduced; controller artifact remains unsealed');
 fs.writeFileSync(path.join(assembled.root,service),bytes);
 rewrite();
 const after=runtimeRecord(app).info;
 const retained=before.info.files.filter(f=>f.path!==service);
 if(after.gitCommit!==options.baselineSha||after.publisherFingerprint!==before.info.publisherFingerprint||JSON.stringify(after.files.filter(f=>f.path!==service))!==JSON.stringify(retained))throw Error('Controller assembly changed a retained artifact identity');
 // Re-seal only the outer application. Never deep-force-sign retained nested code.
 execFileSync('/usr/bin/codesign',['--force','--keychain',options.signingKeychain,'--sign',options.signingIdentity,'--preserve-metadata=entitlements,requirements,flags','--options','runtime','--timestamp=none',app],{stdio:'pipe',timeout:90000});
 execFileSync('/usr/bin/codesign',['--verify','--deep','--strict',app],{stdio:'pipe',timeout:30000});
 for(const record of after.files){
  if(typeof record.path!=='string'||path.isAbsolute(record.path)||record.path.split('/').some(p=>p==='..'||p===''))throw Error('Invalid controller artifact record');
  const artifact=path.join(assembled.root,record.path);
  if(!fs.existsSync(artifact))throw Error('Controller manifest artifact is missing');
  const actual=fs.readFileSync(artifact);
  if(sha(actual)!==record.sha256||actual.length!==record.bytes)throw Error('Signing changed a retained runtime artifact');
 }
 if(runtimeRecord(app).info.fingerprint!==after.fingerprint)throw Error('Signing changed controller manifest identity');
 // Installation remains the baseline application, with separately declared controller provenance.
 const receipt={version:2,kind:'controller-service',baselineRevision:options.baselineSha,controllerRevision:options.controllerSha,
  baselineReceiptDigest:options.baselineReceiptDigest,controllerReceiptDigest:options.controllerReceiptDigest,
  baselineFingerprint:before.info.fingerprint,baselineNormalizedFingerprint:normalized.fingerprint,baselineFingerprintReproduced:normalized.fingerprint===before.info.fingerprint,
  fingerprint:after.fingerprint,supervisorFingerprint:after.supervisorFingerprint,
  service:{path:service,sha256:sha(bytes),bytes:bytes.length},retainedArtifacts:retained,
  signature:{identity:options.signingIdentity,verification:'codesign-deep-strict'},sourceApp:app,digest:digestPath(app),createdAt:Date.now()};
 fs.writeFileSync(path.join(options.outputDirectory,'receipt.json'),JSON.stringify(receipt,null,2),{flag:'wx',mode:0o600});
 return receipt;
}
module.exports={assembleControllerRevision,runtimeRecord};
