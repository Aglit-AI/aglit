'use strict';
// Continue a saved internal AAB into production. This module has no upload path.
const fs = require('node:fs'), path = require('node:path'), os = require('node:os'), crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const custody = require('./package-receipt-custody.cjs');
const need = (value, message) => { if (!value) throw Error(message); };
const hash = value => crypto.createHash('sha256').update(value).digest('hex');
const app = 'ai.aglit.mobile';
const states = ['creating-edit','inspecting','assigning-track','committing','submitted','attention'];
function git(directory, args) {
  return execFileSync('git', ['--no-optional-locks','-c','core.fsmonitor=false','-c','diff.autoRefreshIndex=false',...args], {cwd:directory,encoding:'utf8',timeout:5000,maxBuffer:2*1024*1024,stdio:['ignore','pipe','pipe'],env:{...process.env,GIT_OPTIONAL_LOCKS:'0',GIT_NO_LAZY_FETCH:'1'}}).trim();
}
function syncDirectory(directory) {
  const fd = fs.openSync(directory, fs.constants.O_RDONLY);
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}
function exclusive(file, bytes) {
  const fd = fs.openSync(file, fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_NOFOLLOW, 0o600);
  try { fs.writeFileSync(fd,bytes); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  syncDirectory(path.dirname(file));
}
function versionCode(value) {
  need(Number.isSafeInteger(value) && value > 0 && value <= 2100000000, 'Play returned an invalid Android version code');
  return String(value);
}
function bundleCode(list, sha256) {
  need(list && Array.isArray(list.bundles) && list.bundles.length <= 2048, 'Play bundle inventory is unavailable; preserve the original upload');
  const matching = list.bundles.filter(bundle => typeof bundle?.sha256 === 'string' && bundle.sha256.toLowerCase() === sha256);
  need(matching.length === 1, 'The exact uploaded AAB is absent or ambiguous; do not upload again');
  return versionCode(matching[0].versionCode);
}
function exactTrack(track, name, code) {
  return track?.track === name && Array.isArray(track.releases) && track.releases.length <= 100 &&
    track.releases.filter(release => release.status === 'completed' && Array.isArray(release.versionCodes) && release.versionCodes.includes(code)).length === 1;
}
function productionBaseline(track, code) {
  const hold = reason => { throw Object.assign(Error('Existing Play production release requires inspection'), {holdReason:reason}); };
  if (track?.track !== 'production' || (track.releases !== undefined && !Array.isArray(track.releases))) hold('production-state');
  const releases=track.releases || [];
  if (!releases.length) return null;
  if (releases.length !== 1 || releases[0]?.status !== 'completed' || !Array.isArray(releases[0].versionCodes) || releases[0].versionCodes.length !== 1) hold('production-state');
  const previous=releases[0].versionCodes[0];
  if (typeof previous !== 'string' || !/^[1-9][0-9]{0,9}$/.test(previous) || Number(previous)>2100000000) hold('production-state');
  if (Number(previous)>Number(code)) hold('production-ahead');
  if (previous===code) hold('production-state');
  return previous;
}
async function json(response, committing=false, inspectingEdit=false) {
  need(response.body, 'Play response is unavailable');
  const reader=response.body.getReader(), chunks=[]; let size=0;
  try {
    for (;;) { const part=await reader.read(); if(part.done)break; size+=part.value.length; need(size<=1024*1024,'Play response exceeds its bound'); chunks.push(Buffer.from(part.value)); }
  } finally { await reader.cancel().catch(()=>{}); }
  let value; try { value=JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw Error('Play response is unavailable'); }
  if (!response.ok) {
    const reasons=value?.error?.details?.map(detail=>detail?.reason) || [], message=String(value?.error?.message || '');
    const holdReason=committing && response.status===400 && value?.error?.status==='FAILED_PRECONDITION' && reasons.includes('CHANGES_ALREADY_IN_REVIEW') ? 'existing-review' :
      /Changes cannot be sent for review automatically|changesNotSentForReview to true/i.test(message) ? 'console-required' : 'provider-unavailable';
    const editAbsent=inspectingEdit && response.status===404 && value?.error?.code===404 &&
      (value.error.status==='NOT_FOUND' || Array.isArray(value.error.errors) && value.error.errors.some(error=>error?.domain==='androidpublisher' && error.reason==='editNotFound'));
    throw Object.assign(Error('Play production continuation is held: '+holdReason+'; preserve its original edit and artifact'), {holdReason,...(editAbsent?{editAbsent:true}:{})});
  }
  return value;
}
/** Google documents bundle SHA256 as the hash of the upload payload, and an edit
 * track consumes its versionCode. Never infer the code from a duplicate error.
 * https://developers.google.com/android-publisher/api-ref/rest/v3/edits.bundles
 * https://developers.google.com/android-publisher/api-ref/rest/v3/edits/commit */
async function continueProduction(input) {
  need(input && typeof input==='object' && !Array.isArray(input) && Object.keys(input).sort().join(',')==='accessToken,artifactPath,packageName,receiptFile','Exact Android continuation inputs required');
  const {receiptFile,artifactPath,packageName,accessToken}=input;
  need(process.platform === 'darwin' && !process.env.AGLIT_PIPELINE_RESOURCE_JOB_ID && !process.env.AGLIT_PIPELINE_RELEASE_AUTHORIZATION, 'Original Mac package-CD continuation required');
  need(packageName===app && typeof accessToken==='string' && accessToken, 'Existing Play package authority required');
  need(typeof receiptFile==='string' && path.isAbsolute(receiptFile) && path.normalize(receiptFile)===receiptFile && path.basename(receiptFile)==='mobile-app-android-package.json' && path.basename(path.dirname(receiptFile))==='.deploy-state', 'Exact Android package receipt required');
  const sourceRoot=path.dirname(path.dirname(receiptFile)), selected=custody.read(receiptFile);
  need(selected,'Saved Android package receipt is unavailable');
  const built=JSON.parse(selected.bytes); custody.validateBuild(built);
  const sourceOwner=fs.lstatSync(sourceRoot), relative=path.relative(path.join(os.homedir(),'.aglit-ai/pipelines/release-artifacts/android'),built.directory);
  need(sourceOwner.isDirectory() && !sourceOwner.isSymbolicLink() && sourceOwner.uid===process.getuid() && !(sourceOwner.mode&0o022) && relative && !relative.startsWith('..') && !path.isAbsolute(relative), 'Original Android source and output custody required');
  need(built.platform==='android' && built.artifact===artifactPath && (process.env.AGLIT_PACKAGE_CD_SOURCE_COMMIT===undefined || process.env.AGLIT_PACKAGE_CD_SOURCE_COMMIT===built.source), 'Selected Android artifact or admitted source differs');
  const binding={packageName:app,source:built.source,version:built.version,sha256:built.sha256,receiptSha256:selected.sha256};
  const verify=async()=>{
    const current=custody.read(receiptFile);
    need(current && current.bytes.equals(selected.bytes) && current.stamp===selected.stamp &&
      fs.realpathSync(sourceRoot)===sourceRoot && git(sourceRoot,['rev-parse','--show-toplevel'])===sourceRoot && git(sourceRoot,['rev-parse','HEAD'])===built.source &&
      !git(sourceRoot,['status','--porcelain','--untracked-files=no']) && await custody.digestArtifact(built.artifact)===built.sha256, 'Saved Android source or AAB changed; preserve the original upload');
    const pkg=JSON.parse(fs.readFileSync(path.join(sourceRoot,'packages/mobile-app/package.json'),'utf8'));
    need(pkg.name==='@aglit-ai/mobile-app', 'Android package identity changed');
    require('../../../scripts/deploy/mobile-release-version.cjs').assertRecordedVersion(sourceRoot,built.source,built.version,{continuous:process.env.AGLIT_PACKAGE_CD_SOURCE_COMMIT===undefined?undefined:true,platform:'android'});
  };
  await verify();
  need(require('./android-package-identity.cjs').readAndroidIdentity(built.artifact).version===built.version,'Saved AAB native version differs');
  need(fs.realpathSync(built.directory)===built.directory && path.dirname(built.artifact)===built.directory,'Original Android output directory required');
  const directory=fs.lstatSync(built.directory);
  need(directory.isDirectory() && !directory.isSymbolicLink() && directory.uid===process.getuid() && !(directory.mode&0o022), 'Original Android output custody required');
  const file=path.join(built.directory,'.aglit-android-package-production.json');
  let expected=custody.read(file), record;
  if (expected) {
    record=JSON.parse(expected.bytes);
    need(record && Object.keys(record).sort().join(',')==='binding,createdAt,editId,productionVersionCode,reason,state,updatedAt,version,versionCode' && record.version===1 && JSON.stringify(record.binding)===JSON.stringify(binding) &&
      states.includes(record.state) && Number.isSafeInteger(record.createdAt) && record.createdAt>0 && Number.isSafeInteger(record.updatedAt) && record.updatedAt>=record.createdAt && record.updatedAt<=Date.now(), 'Original Android production checkpoint differs');
    need((record.state==='submitted' && record.reason===null || record.state==='attention' && record.reason==='existing-review') && typeof record.editId==='string' && /^[A-Za-z0-9_-]{1,200}$/.test(record.editId) && typeof record.versionCode==='string' && versionCode(Number(record.versionCode))===record.versionCode,
      'Android production outcome is unresolved; inspect its original edit without replay');
    need(record.productionVersionCode===null || (typeof record.productionVersionCode==='string' && versionCode(Number(record.productionVersionCode))===record.productionVersionCode && Number(record.productionVersionCode)<Number(record.versionCode)), 'Original Android production baseline differs');
    if(record.state==='submitted')return {versionCode:record.versionCode,reviewState:'submitted'};
  } else {
    record={version:1,binding,state:'creating-edit',editId:null,versionCode:null,productionVersionCode:null,reason:null,createdAt:Date.now(),updatedAt:Date.now()};
    exclusive(file,JSON.stringify(record)+'\n'); expected=custody.read(file);
  }
  function save(next) {
    const current=custody.read(file);
    need(current && current.stamp===expected.stamp && current.bytes.equals(expected.bytes),'Original Android production checkpoint changed');
    const updated={...record,...next,updatedAt:Date.now()}, temporary=file+'.'+crypto.randomUUID();
    exclusive(temporary,JSON.stringify(updated)+'\n');
    const last=custody.read(file);
    need(last && last.stamp===expected.stamp && last.bytes.equals(expected.bytes),'Original Android production checkpoint changed');
    fs.renameSync(temporary,file); syncDirectory(built.directory); record=updated; expected=custody.read(file);
  }
  const base='https://androidpublisher.googleapis.com/androidpublisher/v3/applications/'+app;
  const api=async(suffix,options={},inspectingEdit=false)=>json(await fetch(base+suffix,{...options,headers:{Authorization:'Bearer '+accessToken,'Content-Type':'application/json','Cache-Control':'no-store'},redirect:'error',credentials:'omit',cache:'no-store',signal:AbortSignal.timeout(20000)}),options.method==='POST' && suffix.endsWith(':commit?changesInReviewBehavior=ERROR_IF_IN_REVIEW'),inspectingEdit);
  let resuming=record.state==='attention' && record.reason==='existing-review',rollover;
  let editPath,code;
  if(resuming){
    editPath='/edits/'+record.editId;code=record.versionCode;
    const validEdit=async()=>{
      let edit;try{edit=await api(editPath,{},true);}catch(error){if(error.editAbsent===true)return false;throw error;}
      const expiry=edit?.expiryTimeSeconds;
      need(edit?.id===record.editId && typeof expiry==='string' && /^[1-9][0-9]{0,15}$/.test(expiry) && Number.isSafeInteger(Number(expiry)),
        'Original Play edit identity or expiry is unavailable; preserve its original checkpoint');
      const now=Math.floor(Date.now()/1000);
      if(Number(expiry)<=now)return false;
      need(Number(expiry)>now+30,'Original Play edit is near expiry; preserve it until a fresh recheck');
      return true;
    };
    // ERROR_IF_IN_REVIEW leaves this edit valid. A Console change or another
    // committed edit invalidates it, protecting the retained production baseline.
    // Read failures leave the known no-commit checkpoint untouched for a recheck.
    if(await validEdit()){
      need(bundleCode(await api(editPath+'/bundles'),built.sha256)===code && exactTrack(await api(editPath+'/tracks/internal'),'internal',code),
        'Original Play internal artifact differs; preserve its original edit');
      const production=await api(editPath+'/tracks/production');
      need(exactTrack(production,'production',code) && production.releases.length===1 && production.releases[0].versionCodes.length===1,
        'Original Play production edit differs; preserve its retained baseline');
      await verify();need(await validEdit(),'Original Play edit expired during inspection; recheck its original checkpoint');
    }else{
      // Only the confirmed no-commit existing-review outcome reaches here.
      // Archive it before creating a durable, non-replayable replacement intent.
      await verify();
      const archive=path.join(built.directory,'.aglit-android-review-hold-'+expected.sha256+'.json');
      try{exclusive(archive,expected.bytes);}catch(error){if(error.code!=='EEXIST')throw error;}
      need(custody.read(archive)?.bytes.equals(expected.bytes),'Original Play review hold archive differs');
      rollover={editId:record.editId,versionCode:code,productionVersionCode:record.productionVersionCode};
      save({state:'creating-edit',editId:null,reason:null});
      resuming=false;
    }
  }
  try {
    if(!resuming){
      const edit=await api('/edits',{method:'POST',body:'{}'});
      need(typeof edit?.id==='string' && /^[A-Za-z0-9_-]{1,200}$/.test(edit.id),'Play edit identity is unavailable');
      need(!rollover || edit.id!==rollover.editId,'Replacement Play edit did not receive a new identity');
      save({state:'inspecting',editId:edit.id});
      editPath='/edits/'+edit.id;code=bundleCode(await api(editPath+'/bundles'),built.sha256);
      need(!rollover || code===rollover.versionCode,'Replacement Play edit differs from the retained version code');
      need(exactTrack(await api(editPath+'/tracks/internal'),'internal',code),'Exact uploaded AAB is not in the completed internal track');
      // A later external commit or Console change invalidates this edit.
      const previous=productionBaseline(await api(editPath+'/tracks/production'),code);
      need(!rollover || rollover.productionVersionCode===null || previous!==null && Number(previous)>=Number(rollover.productionVersionCode),
        'Play production baseline regressed; preserve the retained review hold');
      await verify(); save({state:'assigning-track',versionCode:code,productionVersionCode:previous});
      await api(editPath+'/tracks/production',{method:'PUT',body:JSON.stringify({releases:[{name:'v'+built.version+' ('+code+')',status:'completed',versionCodes:[code]}]})});
      const production=await api(editPath+'/tracks/production');
      need(exactTrack(production,'production',code) && production.releases.length===1 && production.releases[0].versionCodes.length===1 && bundleCode(await api(editPath+'/bundles'),built.sha256)===code,'Play production edit differs from the verified AAB');
      await verify();
    }
    save({state:'committing',reason:null});
    // The default cancels an existing review. Explicitly preserve that review;
    // a Console-only submission requirement is a hold, never a fallback upload.
    const committed=await api(editPath+':commit?changesInReviewBehavior=ERROR_IF_IN_REVIEW',{method:'POST'});
    need(committed?.id===record.editId,'Play production commit is unconfirmed; preserve its original edit');
    save({state:'submitted',reason:null});
    return {versionCode:code,reviewState:'submitted'};
  } catch (error) {
    save({state:'attention',reason:error.holdReason || 'unconfirmed'});
    if (error.holdReason === 'existing-review') {
      throw Object.assign(Error('Google Play is reviewing an earlier release. Waiting to submit Android production.'), {code: 'PLAY_REVIEW_PENDING'});
    }
    throw Error('Android production continuation is held; preserve the original edit, checkpoint and AAB. '+(error.holdReason==='console-required'?'Google Play requires Console review submission.':['production-state','production-ahead'].includes(error.holdReason)?'Existing Play production state remains unchanged.':'Inspect the unresolved provider outcome before any retry.'));
  }
}
module.exports={continueProduction};
