#!/usr/bin/env node
'use strict';
// Both package targets share this uploader. No wildcard uploads or generated notes.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { execFileSync, spawnSync } = require('node:child_process');
const {assetNames,releaseAssetNames,updater,parseReceipt,fields,parsePublicationFailure}=require('./github-package-contract.cjs');
const {continuousVersion}=require('./package-release-version.cjs');
const {releaseInputs,affectsRelease}=require('./package-release-inputs.cjs');
const receiptFiles=require('./package-receipt-files.cjs');
// Committed safety deadlines, not transfer predictions. The 128 KiB/s floor is
// below the observed ~0.25 MB/s release upload, not a guaranteed transfer rate.
// Safety ceilings preserve the existing 2 GiB asset envelope; slow work can
// occupy the original release lane longer. These are not ETAs or promised speed.
// No environment or caller-supplied policy can extend an admitted publication.
const uploadPolicy=Object.freeze({bytesPerSecond:128*1024,overheadMs:5*60*1000,minimumAssetMs:30*60*1000,maximumAssetMs:5*60*60*1000,reserveMs:60*60*1000,minimumOwnerMs:3*60*60*1000,maximumOwnerMs:16*60*60*1000});
function publicationBudget(assets){
 const need=value=>{if(!value)throw Error('package-publication-upload-budget');};
 need(Array.isArray(assets)&&assets.length>0&&assets.length<=8);
 const uploads=new Map();let total=uploadPolicy.reserveMs;
 for(const row of assets){
  need(row&&typeof row.name==='string'&&row.name.length>0&&row.name.length<=255&&!uploads.has(row.name)&&Number.isSafeInteger(row.size)&&row.size>0&&row.size<=2*1024**3);
  const timeout=Math.max(uploadPolicy.minimumAssetMs,uploadPolicy.overheadMs+Math.ceil(row.size*1000/uploadPolicy.bytesPerSecond));
  // Never clamp a too-large asset to a deadline below the calculated allowance.
  need(Number.isSafeInteger(timeout)&&timeout<=uploadPolicy.maximumAssetMs);total+=timeout;
  need(Number.isSafeInteger(total)&&total<=uploadPolicy.maximumOwnerMs);uploads.set(row.name,timeout);
 }
 return{uploads,ownerMs:Math.max(uploadPolicy.minimumOwnerMs,total)};
}
const sourcePolicy=['darwin','win32'].includes(process.platform)?require('./package-source-policy.cjs'):null;
const nativePublicationSchema=require('./package-native-publication.schema.json');
const evidenceStamp=s=>[s.dev,s.ino,s.size,s.mode,s.uid,s.gid,s.nlink,s.mtimeNs,s.ctimeNs].map(String).join(':');
const root = path.resolve(__dirname, '../..');
const SOURCE_REPO = 'Aglit-AI/monorepo';
let publicationStage = null;
let nativeWriteAdmission = null;
let nativePublisherRepo = null;
let failurePhase = 'arguments';
const failureContexts = new WeakMap();
const failurePhases = new Set(['arguments','source-admission','repository-admission','staging','candidate-read','candidate-download','candidate-metadata','inspection-source','inspection','publication','platform-pointer']);
const failureOperations = new Set(['unknown','git-status','git-revision','git-source','git-other','github-compare','github-contents','github-blob','github-ref','github-graphql','github-release-lookup','github-api','github-download','github-release-view','github-release-create','github-release-edit','github-release-upload','github-other','inspector','json-api','json-manifest','json-history','json-release','json-receipt','json-pointer']);
const failureCodes = new Set(['ENOENT','EACCES','EPERM','ETIMEDOUT','ENOBUFS','ENOMEM','ECONNRESET','ECONNREFUSED','EAI_AGAIN','ENOTFOUND','EPIPE','ERR_CHILD_PROCESS_STDIO_MAXBUFFER','ABORT_ERR']);
const failureSignals = new Set(['SIGTERM','SIGKILL','SIGABRT','SIGINT','SIGHUP','SIGPIPE']);
function commandOperation(program,args) {
  try {
  if(program==='git')return new Map([['status','git-status'],['rev-parse','git-revision'],['show','git-source']]).get(args[0])??'git-other';
  if(program!=='gh')return 'inspector';
  if(args[0]==='api'){
    if(args[1]==='graphql')return 'github-graphql';
    const route=args.find(value=>typeof value==='string'&&value.startsWith('repos/'))??'';
    for(const [part,operation] of [['/compare/','github-compare'],['/contents/','github-contents'],['/git/blobs/','github-blob'],['/git/ref/','github-ref'],['/releases/','github-release-lookup']])if(route.includes(part))return operation;
    return 'github-api';
  }
  if(args[0]==='release')return new Map([['download','github-download'],['view','github-release-view'],['create','github-release-create'],['edit','github-release-edit'],['upload','github-release-upload']]).get(args[1])??'github-other';
  return 'github-other';
  } catch { return 'unknown'; }
}
function failureDetails(error,operation,details=error) {
  // Inspect only bounded native output privately; never serialize output or messages.
  const text=['stderr','stdout'].map(key=>{const value=details?.[key];return typeof value==='string'?value.slice(0,8192):Buffer.isBuffer(value)?value.subarray(0,8192).toString('utf8'):'';}).join('\n');
  const statuses=[...text.matchAll(/(?:HTTP\/[0-9.]+\s+|\(HTTP\s+)([1-5][0-9]{2})(?=\s|\))/g),
    ...text.matchAll(/^package-publication-coordinator-http-([1-5][0-9]{2})\r?$/gm)].map(match=>Number(match[1]));
  const httpStatus=new Set(statuses).size===1?statuses[0]:null;
  const directCode=details?.code, childCode=details?.error?.code, status=details?.status, signal=details?.signal, name=error?.name;
  const code=failureCodes.has(directCode)?directCode:failureCodes.has(childCode)?childCode:null;
  const names={Error:'error',TypeError:'type-error',SyntaxError:'syntax-error',RangeError:'range-error',SystemError:'system-error'};
  const errorClass=typeof name==='string'&&Object.hasOwn(names,name)?names[name]:'unknown';
  operation=failureOperations.has(operation)?operation:'unknown';
  let reason='unclassified';
  if(operation.startsWith('json-'))reason='json-parse';
  else if(/rate limit exceeded|secondary rate limit|abuse detection/i.test(text))reason='rate-limit';
  else if(httpStatus===401||/bad credentials/i.test(text))reason='authentication';
  else if(httpStatus===403||/resource not accessible by integration/i.test(text))reason='forbidden';
  else if(httpStatus===404)reason='not-found';
  else if(httpStatus!==null)reason='http-error';
  else if(['ETIMEDOUT','ECONNRESET','ECONNREFUSED','EAI_AGAIN','ENOTFOUND','EPIPE'].includes(code)||/failed to connect|error connecting|TLS handshake|dial tcp|connection (?:reset|refused)|no such host/i.test(text))reason='transport';
  return Object.freeze({kind:'aglit-package-release-failure-v1',phase:failurePhases.has(failurePhase)?failurePhase:'arguments',operation,errorClass,code,exitStatus:Number.isSafeInteger(status)&&status>=-1&&status<=255?status:null,signal:failureSignals.has(signal)?signal:null,httpStatus,reason});
}
function rememberFailure(error,operation,details=error) {
  try { if(error!==null&&(typeof error==='object'||typeof error==='function')&&!failureContexts.has(error))failureContexts.set(error,failureDetails(error,operation,details)); } catch {}
  return error;
}
function failureSummary(error) {
  try { return failureContexts.get(error)??failureDetails(error,'unknown'); } catch { return {kind:'aglit-package-release-failure-v1',phase:'arguments',operation:'unknown',errorClass:'unknown',code:null,exitStatus:null,signal:null,httpStatus:null,reason:'unclassified'}; }
}
function parseJson(value,operation) {
  try { return JSON.parse(value); } catch(error) { throw rememberFailure(error,operation); }
}
function need(value, reason) { if (!value) throw Error(reason); }
function nativeOwnerCommand(program,args){return program===process.execPath&&args.length===3&&args[0]===path.join(__dirname,'package-publication-owner.cjs')&&args[1]==='--input';}
function nativeOwnerFailure(program,args,stderr) {
  // Only this frozen local owner emits the bounded category. Never forward
  // arbitrary subprocess output, paths, matched bytes or remote messages.
  if(!nativeOwnerCommand(program,args))return null;
  if(typeof stderr!=='string'||Buffer.byteLength(stderr)>4096)return null;
  const summary=parsePublicationFailure(stderr),lines=stderr.trim().split(/\r?\n/),categories=lines.filter(line=>!line.startsWith('Package release failure: '));
  if(categories.length!==1||lines.length!==(summary?2:1))return null;
  const value=categories[0];
  return /^(?:(?:package|native)-publication-[a-z0-9-]{1,44}|release-source-superseded)$/.test(value)?value:null;
}
const macInspectionStages = new Set(['zip-shape', 'zip-content', 'zip-extract', 'zipped-app-signature', 'dmg-signature', 'dmg-mount',
  'mounted-app-signature', 'mounted-content', 'dmg-unmount', 'native-handler']);
function reportMacInspectionTimings(output) {
  if (typeof output !== 'string' || output.length > 4096) return;
  try {
    const lines = output.trim().split('\n').filter(Boolean);
    if (lines.length > macInspectionStages.size) return;
    const rows = lines.map(line => JSON.parse(line));
    if (new Set(rows.map(row => row?.stage)).size !== rows.length || rows.some(row =>
      !row || Object.keys(row).sort().join(',') !== 'elapsedMs,phase,stage,startedAtMs,success' ||
      row.phase !== 'mac-native-inspection' || !macInspectionStages.has(row.stage) ||
      !Number.isSafeInteger(row.startedAtMs) || row.startedAtMs <= 0 ||
      !Number.isSafeInteger(row.elapsedMs) || row.elapsedMs < 0 || typeof row.success !== 'boolean')) return;
    for (const row of rows) process.stderr.write(JSON.stringify(row) + '\n');
  } catch { /* Missing telemetry cannot change the native verdict. */ }
}
function command(program, args, { macInspectionTimings = false, ...options } = {}) {
  try {
  const nativeOptions = { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 120000, maxBuffer: 4 * 1024**2, ...options };
  const observed = publicationStage?.observes(args, nativeOptions);
  if (!observed && !macInspectionTimings) return execFileSync(program, args, nativeOptions);
  const result = observed ? publicationStage.run(program, args, nativeOptions) : spawnSync(program, args, nativeOptions);
  if (macInspectionTimings) reportMacInspectionTimings(result.output?.[3]);
  if (result.error || result.signal || result.status !== 0) {
    const error = result.error || Error('publication-command-failed');
    Object.assign(error, { stderr: result.stderr, stdout: result.stdout, status: result.status, signal: result.signal }); throw error;
  }
  return result.stdout;
  } catch(error) {
    const primary=nativeOwnerCommand(program,args)?parsePublicationFailure(error?.stderr):null;
    if(primary)failureContexts.set(error,primary);else rememberFailure(error,commandOperation(program,args));
    const category=nativeOwnerFailure(program,args,error?.stderr);
    if(category){const classified=Error(category);failureContexts.set(classified,failureSummary(error));throw classified;}
    throw error;
  }
}
function gh(args, options = {}) {
  if(nativeWriteAdmission&&args[0]==='release'&&['create','edit','upload'].includes(args[1])){
    nativeWriteAdmission();
    const repo=args[args.indexOf('--repo')+1];
    need(repo===nativePublisherRepo,'company-release-publisher-repository');
    options={...options,env:require('./github-release-publisher.cjs').publicationEnvironment(repo)};
  }
  return command('gh', args, options);
}
function sourceReadOptions() { return process.env.GITHUB_TOKEN ? {env:{...process.env,GH_TOKEN:process.env.GITHUB_TOKEN}} : {}; }
function api(route, source = false) { return parseJson(gh(['api', route], source ? sourceReadOptions() : {}),'json-api'); }
function releaseChannel(value='stable') {
  need(['canary','stable'].includes(value),'release-channel');return value;
}
function repository(packageName, platform, channel='stable') {
  need(['desktop-app', 'host-app'].includes(packageName) && ['mac', 'win'].includes(platform), 'package-platform');
  return `Aglit-AI/${packageName}-release${releaseChannel(channel)==='canary'?'-canary':''}`;
}
function candidateChannel(candidate,packageName,platform) {
  repository(packageName,platform);
  need(new RegExp(`^(canary-)?candidate-${packageName}-${platform}-[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$`).test(candidate??''),'candidate-tag');
  return candidate.startsWith('canary-')?'canary':'stable';
}
function releaseTag(packageName,version) {
  need(['desktop-app','host-app'].includes(packageName) && /^\d+\.\d+\.\d+$/.test(version),'package-version');
  return `v${version}`;
}
function windowsSigningPolicy(packageName,platform,value='signed') {
  need(['signed','unsigned-user-accepted'].includes(value) &&
    (value === 'signed' || platform === 'win'), 'windows-signing-policy');
  return value;
}
function sourceAdmission(packageName, version, source) {
  failurePhase='source-admission';
  need(/^\d+\.\d+\.\d+$/.test(version) && /^[a-f0-9]{40}$/.test(source), 'source-version');
  need(!command('git',['status','--porcelain','--untracked-files=normal']).trim(), 'clean-release-tooling-required');
  const comparison = api(`repos/${SOURCE_REPO}/compare/${source}...master`,true);
  need(['ahead', 'identical'].includes(comparison.status), 'reviewed-master-source-required');
  const tooling = command('git',['rev-parse','HEAD']).trim();
  if (tooling !== source) {
    const policy = api(`repos/${SOURCE_REPO}/compare/${tooling}...master`,true);
    need(['ahead','identical'].includes(policy.status), 'reviewed-master-tooling-required');
  }
  const file = api(`repos/${SOURCE_REPO}/contents/packages/${packageName}/package.json?ref=${source}`,true);
  const manifest = parseJson(Buffer.from(file.content, 'base64').toString(),'json-manifest');
  need(manifest.name === '@aglit-ai/' + packageName && (manifest.version === version || continuousVersion(manifest.version,sourceCommitCount(source)) === version), 'source-package-version');
}
function sourceCommitCount(source) {
  const query='query($source:GitObjectID!){repository(owner:"Aglit-AI",name:"monorepo"){object(oid:$source){...on Commit{history(first:1){totalCount}}}}}';
  const result=parseJson(gh(['api','graphql','-f','query='+query,'-f','source='+source],process.env.GITHUB_TOKEN?{env:{...process.env,GH_TOKEN:process.env.GITHUB_TOKEN}}:{}),'json-history');
  return result.data?.repository?.object?.history?.totalCount;
}
function publicRepository(repo) {
  failurePhase='repository-admission';
  const value=api(`repos/${repo}`);
  need(value.private===false&&value.archived===false&&value.permissions?.push===true,'public-release-write-authority-required');
}
function releaseAt(repo,tag,source=false) {
  const result=spawnSync('gh',['api','--include',`repos/${repo}/releases/tags/${tag}`],{encoding:'utf8',stdio:'pipe',timeout:30000,maxBuffer:4*1024**2,...(source?sourceReadOptions():{})});
  if(!result.error && result.status===1 && /^HTTP\/\S+\s+404\b/m.test(result.stdout)) {
    // REST by-tag lookup excludes drafts. Resolve their pending tag through
    // GraphQL, then read the exact release ID (the same boundary gh uses).
    const [owner,name]=repo.split('/');
    const query='query($owner:String!,$name:String!,$tag:String!){repository(owner:$owner,name:$name){release(tagName:$tag){databaseId isDraft}}}';
    const found=parseJson(gh(['api','graphql','-f','query='+query,'-f','owner='+owner,'-f','name='+name,'-f','tag='+tag],source?sourceReadOptions():{}),'json-release');
    need(!found.errors && found.data?.repository && Object.hasOwn(found.data.repository,'release'),'existing-version-unverifiable');
    const draft=found.data.repository.release;
    if(draft===null)return null;
    need(draft.isDraft===true && Number.isSafeInteger(draft.databaseId),'existing-version-unverifiable');
    return api(`repos/${repo}/releases/${draft.databaseId}`,source);
  }
  try { need(!result.error && result.status===0,'existing-version-unverifiable'); }
  catch(error) { throw rememberFailure(error,'github-release-lookup',result); }
  return api(`repos/${repo}/releases/tags/${tag}`,source);
}
function publishedAt(repo,version) { return releaseAt(repo,`v${version}`); }
function candidateSnapshot(release) {
  need(Number.isSafeInteger(release.id) && Array.isArray(release.assets),'candidate-inventory');
  return JSON.stringify({id:release.id,draft:release.draft,prerelease:release.prerelease,assets:release.assets.map(asset=>{
    need(Number.isSafeInteger(asset.id) && asset.state==='uploaded','candidate-inventory');
    // Download counters change during our own inspection; immutable asset identity does not.
    return {id:asset.id,name:asset.name,size:asset.size,digest:asset.digest,updatedAt:asset.updated_at};
  }).sort((a,b)=>a.name.localeCompare(b.name))});
}

function localSourceBlob(source,relative,maximum,optional=false) {
  need(/^[a-f0-9]{40}$/.test(source)&&typeof relative==='string'&&/^[A-Za-z0-9._@/-]+$/.test(relative)&&
    !relative.startsWith('/')&&!relative.split('/').some(part=>!part||part==='.'||part==='..')&&
    Number.isSafeInteger(maximum)&&maximum>0&&maximum<=4*1024**2,'source-lock-proof');
  const env={...process.env,GIT_NO_REPLACE_OBJECTS:'1',GIT_NO_LAZY_FETCH:'1',GIT_OPTIONAL_LOCKS:'0',GIT_TERMINAL_PROMPT:'0'};
  const options={env,timeout:20000,maxBuffer:6*1024**2};
  const commit=spawnSync('git',['--no-replace-objects','cat-file','-e',source+'^{commit}'],{cwd:root,...options,encoding:'utf8',stdio:['ignore','pipe','pipe']});
  if(commit.status!==0||commit.error)return undefined;
  const entry=command('git',['--no-replace-objects','ls-tree','-z',source,'--',relative],options);
  if(entry===''){need(optional,'source-lock-proof');return null;}
  const match=/^(100644|100755) blob ([a-f0-9]{40})\t([^\0]+)\0$/.exec(entry);
  need(match&&match[3]===relative,'source-lock-proof');
  const size=command('git',['--no-replace-objects','cat-file','-s',match[2]],options).trim();
  need(/^[0-9]{1,8}$/.test(size)&&Number(size)>0&&Number(size)<=maximum,'source-lock-proof');
  const bytes=command('git',['--no-replace-objects','cat-file','blob',match[2]],{...options,encoding:null});
  need(bytes.length===Number(size)&&crypto.createHash('sha1').update(Buffer.from(`blob ${bytes.length}\0`)).update(bytes).digest('hex')===match[2],'source-lock-proof');
  return bytes;
}
function sourceBlob(source,relative,maximum) {
  // Native preparation already materialized this exact reviewed Git tree. Read
  // immutable objects instead of depending on large Contents API responses.
  const local=localSourceBlob(source,relative,maximum);
  if(local!==undefined)return local;
  need(/^[a-f0-9]{40}$/.test(source),'source-lock-proof');
  const info=api(`repos/${SOURCE_REPO}/contents/${relative}?ref=${source}`,true);
  need(info?.type==='file'&&/^[a-f0-9]{40}$/.test(info.sha)&&Number.isSafeInteger(info.size)&&info.size>0&&info.size<=maximum,'source-lock-proof');
  // Contents omits data above 1MiB. The pinned tree entry selects a Git blob;
  // never follow a download URL supplied by a candidate or remote response.
  const blob=api(`repos/${SOURCE_REPO}/git/blobs/${info.sha}`,true);
  need(blob.sha===info.sha&&blob.encoding==='base64'&&blob.size===info.size&&typeof blob.content==='string'&&blob.content.length<=6*1024**2,'source-lock-proof');
  const bytes=Buffer.from(blob.content,'base64');
  need(bytes.length===info.size&&crypto.createHash('sha1').update(Buffer.from(`blob ${bytes.length}\0`)).update(bytes).digest('hex')===info.sha,'source-lock-proof');
  return bytes;
}
function sourceLock(source) {return sourceBlob(source,'pnpm-lock.yaml',4*1024**2);}
function optionalSourceBlob(source,relative,maximum) {
  const local=localSourceBlob(source,relative,maximum,true);
  if(local!==undefined)return local;
  const found=spawnSync('gh',['api','--include',`repos/${SOURCE_REPO}/contents/${relative}?ref=${source}`],
    {encoding:'utf8',stdio:'pipe',timeout:30000,maxBuffer:4*1024**2,...sourceReadOptions()});
  if(!found.error&&found.status===1&&/^HTTP\/\S+\s+404\b/m.test(found.stdout))return null;
  need(!found.error&&found.status===0,'source-lock-proof');
  return sourceBlob(source,relative,maximum);
}
function latestSourceAdmission(packageName,platform,source,admission){
  admission?.assertUnchanged();
  // An admitted native Pipeline already has repository access. Reuse that
  // transport instead of requiring a second GitHub CLI account on every runner.
  if(require('./pipeline-publication-source-admission.cjs').isAdmittedPipelinePublication(admission,packageName,platform,source)){
    const options={env:{...process.env,GIT_NO_REPLACE_OBJECTS:'1',GIT_TERMINAL_PROMPT:'0'},timeout:30000,maxBuffer:65536};
    const git=args=>command('git',['--no-replace-objects',...args],options).trim();
    const origins=git(['remote','get-url','--all','origin']).split('\n');
    need(origins.length===1,'release-head-unavailable');
    const identity=require('../../packages/pipeline-app/src/device-pipeline-repository.cjs').repositoryIdentity(origins[0]);
    if(identity!=='github.com/aglit-ai/monorepo'){
      // Existing deploy-key accounts use SSH Host aliases. Resolve only their
      // configuration; no connection, credential or host-trust change occurs.
      const alias=/^(?:git@([A-Za-z0-9.-]+):|ssh:\/\/git@([A-Za-z0-9.-]+)(?::22)?\/)Aglit-AI\/monorepo(?:\.git)?$/i.exec(origins[0]);
      need(alias,'release-head-unavailable');
      const config=command('ssh',['-G',alias[1]||alias[2]],options);
      const values=key=>config.split(/\r?\n/).filter(line=>line.startsWith(key+' ')).map(line=>line.slice(key.length+1));
      need(JSON.stringify(values('hostname'))==='["github.com"]'&&JSON.stringify(values('user'))==='["git"]'&&JSON.stringify(values('port'))==='["22"]','release-head-unavailable');
    }
    const head=()=>{
      const args=['ls-remote','--exit-code','origin','refs/heads/master'];
      let value;
      try {
        value=git(args);
      } catch (error) {
        if (error.code!=='ETIMEDOUT') throw error;
        admission.assertUnchanged();
        value=git(args);
      }
      const match=/^([a-f0-9]{40})\trefs\/heads\/master$/.exec(value);
      need(match,'release-head-unavailable');return match[1];
    };
    for(let attempt=0;attempt<3;attempt++){
      admission.assertUnchanged();const current=head();
      if(current!==source){
        // Fetch immutable objects only; preserve the runner's frozen branch,
        // index, working tree and FETCH_HEAD. Rewritten/unrelated master fails.
        git(['fetch','--no-tags','--no-auto-maintenance','--no-recurse-submodules','--no-write-fetch-head','--refmap=','origin',current]);
        let base;
        try{base=git(['merge-base',source,current]);}
        catch(error){if(error.status===1)throw Error('release-source-superseded');throw error;}
        need(base===source,'release-source-superseded');
      }
      admission.assertUnchanged();
      if(head()===current){admission.assertUnchanged();return;}
    }
    throw Error('release-head-changed');
  }
  const head=()=>{
    const value=api(`repos/${SOURCE_REPO}/git/ref/heads/master`,true);
    need(value?.ref==='refs/heads/master'&&value.object?.type==='commit'&&/^[a-f0-9]{40}$/.test(value.object.sha),'release-head-unavailable');return value.object.sha;
  };
  let inputs;
  for(let attempt=0;attempt<3;attempt++){
    const current=head();if(current===source){admission?.assertUnchanged();return;}
    const comparison=api(`repos/${SOURCE_REPO}/compare/${source}...${current}`,true);
    // GitHub's first compare page contains at most 300 net changed paths. A
    // capped/unknown inventory cannot prove a queued candidate is still current.
    need(comparison?.status==='ahead'&&comparison.base_commit?.sha===source&&comparison.merge_base_commit?.sha===source&&Array.isArray(comparison.files)&&comparison.files.length<300,'release-diff-unavailable');
    inputs??=releaseInputs(packageName,platform,relative=>JSON.parse(sourceBlob(source,relative,2*1024**2)));
    const names=new Set();
    for(const file of comparison.files){
      need(file&&['added','removed','modified','renamed','copied','changed'].includes(file.status)&&/^[a-f0-9]{40}$/.test(file.sha),'release-diff-unavailable');
      need(!names.has(file.filename),'release-diff-unavailable');names.add(file.filename);
      if(file.status==='renamed'){need(typeof file.previous_filename==='string','release-diff-unavailable');names.add(file.previous_filename);}
    }
    // This compares the source and current trees, so a reverted change with no
    // net input difference does not discard an otherwise genuine candidate.
    // These inspection-only files are reloaded from reviewed source by the npm
    // publisher; changing them does not change the retained native app bytes.
    const inspectionOnly=new Set(['scripts/deploy/github-package-release.cjs','scripts/deploy/scan-github-release.py','scripts/deploy/public_technical_literal_provenance.py','scripts/deploy/public_renderer_literal_provenance.py']);
    if(packageName==='desktop-app'&&platform==='mac') {
      // The broad scripts scope also contains the independent CLI scanner and
      // device-only iOS/Android producers. None produces Mac Desktop bytes.
      for(const file of ['scripts/deploy/scan-npm-release.py','scripts/mobile/build-codex-embed.py','scripts/mobile/release-native-inputs.py'])inspectionOnly.add(file);
    }
    need(Boolean(admission)||![...names].some(file=>!inspectionOnly.has(file)&&affectsRelease(inputs,file)),'release-source-superseded');
    admission?.assertUnchanged();
    if(head()===current){admission?.assertUnchanged();return;}
  }
  throw Error('release-head-changed');
}
function sourceInspectionInput(source,platform,environment,signedWindowsDesktop) {
  failurePhase='inspection-source';
  need(environment===undefined||fields(environment,require('./desktop-release-environment.schema.json')),'exact-desktop-environment-required');
  const paths=[
    'packages/desktop-app/api/src/services/tool/shared/tool-git.ts',
    'packages/desktop-app/api/src/remote-access-server.ts',
    'packages/desktop-app/api/src/services/core/telemetry-proxy-service.ts',
    'packages/desktop-app/electron/main.ts',
    'packages/types/schema/api.openapi.yaml',
    'packages/types/schema/runtime-api.openapi.yaml',
    'packages/types/schema/public-api.openapi.yaml',
    'packages/desktop-app/api/src/middleware/remote-api-access-security-middleware.ts',
    'packages/desktop-app/api/src/services/chat/invitation-email-sender.ts',
    'packages/desktop-app/api/src/services/core/auto-updater-service.ts',
    'packages/desktop-app/api/src/services/task/task-email-relay-service.ts',
    'packages/types/src/i18n/translations/en.ts',
    'packages/types/src/social-links.ts',
    'packages/public-api/src/worker/team-access-catalog-shared.ts',
    'packages/pipeline-app/src/pipeline-controller-manifest.cjs',
    'packages/pipeline-app/src/pipeline-controller-source.cjs',
    'packages/host-app/electron/customer-mac-vendor-consumer.ts',
    'scripts/deploy/npm-runtime-readiness.cjs',
    'packages/pipeline-app/src/device-pipeline-controls.cjs',
    'scripts/deploy/npm-runtime-contract.cjs',
    'packages/runtime-ui/src/components/CompanyEmailLoginDialog.tsx',
    'packages/runtime-ui/src/components/settings/SettingsDialog.tsx',
    'packages/shared-ui/src/components/UnmanagedEmployeeSetup.tsx',
    'packages/runtime-ui/src/components/aglit/RemoteEmployeeSelector.model.ts',
    'packages/runtime-ui/src/components/settings/TeamAccessSettings.tsx',
    'packages/sdk/LICENSE',
    'packages/sdk/package.json',
    'packages/sdk/ruby/aglit-ai-sdk-ruby.gemspec',
    'packages/sdk/scripts/publish-go.js',
    'packages/sdk/scripts/deploy.js',
    'packages/desktop-app/native/windows-audio-capture-helper/WindowsAudioCaptureHelper.csproj',
  ];
  if(platform==='mac') paths.push('packages/sdk/LICENSE','packages/sdk/package.json','assets/icons/icon.icns','packages/desktop-app/resources/assets/icons/aglit-trayTemplate@2x.png');
  if(platform==='win') paths.push('assets/icons/icon.ico','packages/desktop-app/resources/assets/icons/aglit-trayTemplate@2x.png');
  const owned=Object.fromEntries(paths.map(name=>[name,sourceBlob(source,name,2*1024**2).toString('base64')]));
  for(const name of ['scripts/deploy/desktop-release-environment.schema.json', 'packages/root-workspace/src/tools/custom_web_microsoft_365/actions/generated/impl.ts', 'packages/root-workspace/src/tools/custom_web_gmail/actions/generated/impl.ts','packages/root-workspace/skills/aglit-connect-devices/references/connection-guide.md', 'packages/root-workspace/skills/agentic-dev-swarm/SKILL.md','packages/desktop-app/api/src/routers/workspaces-router.ts','packages/runtime-ui/src/components/chat/multi-chat/MiniChatSettingsPopover.tsx', 'packages/runtime-ui/src/components/chat/dialog/SessionParticipantsTab.tsx','packages/runtime-ui/src/management/pipelines/remote-browser.mts', 'packages/runtime-ui/src/management/teams/browser.ts', 'packages/desktop-app/api/src/services/provider/model-proxy-token.ts', 'packages/desktop-app/api/src/services/chat/managed-invitation-team.ts', 'packages/chrome-extension/codex-background.js', 'packages/chrome-extension/chunks/sentry-DA6_M-2w.js', ...(platform==='mac'?['packages/desktop-app/scripts/utils/codex-computer-use-release.json']:[]), 'packages/host-setup-shared/src/ui/product-intro-copy.json',
    'packages/host-setup-shared/src/ui/ProductIntroduction.tsx',
    'packages/host-setup-shared/src/ui/subscription-copy.json',
    'packages/desktop-app/src/components/settings/SharedSubscriptionSettings.tsx',
    'packages/runtime-ui/src/components/settings/SharedSubscriptionSettings.tsx']){
    const optional=optionalSourceBlob(source,name,2*1024**2);
    if(optional)owned[name]=optional.toString('base64');
  }
  if(['mac','win'].includes(platform)){
    const name='packages/host-setup-shared/src/contracts/oauth-proxy-release.cjs';
    const contract=optionalSourceBlob(source,name,65536);
    if(contract)owned[name]=contract.toString('base64');
  }
  if (environment && ['dev', 'staging'].includes(environment.environment)) {
    const name = `assets/icons/icon-${environment.environment}.${platform === 'mac' ? 'icns' : 'ico'}`;
    const icon = optionalSourceBlob(source, name, 2 * 1024**2);
    if (icon) owned[name] = icon.toString('base64');
  }
  const builderPatch=platform==='win'?sourceBlob(source,'patches/app-builder-lib@26.15.3.patch',65536).toString('base64'):null;
  let windowsDesktopCliMembers;
  if (signedWindowsDesktop) {
    const opensshPath = 'packages/desktop-app/scripts/windows-openvmm-pins.cjs';
    const opensshPins = optionalSourceBlob(source, opensshPath, 65536);
    if (opensshPins) {
      owned[opensshPath] = opensshPins.toString('base64');
      const cliPins = 'scripts/deploy/customer-cli-bootstrap-vendors.json';
      owned[cliPins] = sourceBlob(source, cliPins, 65536).toString('base64');
      windowsDesktopCliMembers = require('./npm-package-release.cjs').sourceFiles(source, true).sort();
    }
  }
  const privacy=require('./release-privacy-policy.cjs').readPolicy();
  const input=JSON.stringify({kind:'aglit-release-inspection-sources-v3',sourceCommit:source,lock:sourceLock(source).toString('base64'),builderPatch,owned,privacy,...(environment?{aglitDesktopEnvironment:environment}:{}),...(windowsDesktopCliMembers?{windowsDesktopCliMembers}:{})});
  need(Buffer.byteLength(input)<=16*1024**2,'source-lock-proof');
  return input;
}
function inspectOriginal(directory, packageName, platform, version, source, policy='signed', environment) {
  const unsigned = windowsSigningPolicy(packageName,platform,policy) === 'unsigned-user-accepted';
  // The inspector and its native subprocesses receive no GitHub/signing tokens.
  const env = Object.fromEntries(['PATH', 'SystemRoot', 'ProgramFiles', 'TEMP', 'TMP', 'TMPDIR', 'LANG', 'LC_ALL', 'AGLIT_NATIVE_ELICITATION_TYPESCRIPT'].filter(k => process.env[k] !== undefined).map(k => [k, process.env[k]]));
  const python = process.platform === 'win32' ? 'python' : 'python3';
  let output;
  try {
    const args=[directory,packageName,platform,version,source,...(unsigned?['--allow-unsigned-windows']:[])], input=sourceInspectionInput(source,platform,environment,platform==='win' && packageName==='desktop-app' && !unsigned);
    failurePhase='inspection';
    output = platform==='win' ? require('./windows-release-inspector.cjs').inspectSync('scan-github-release.py',args,{env,input}) :
      command(python,[path.join(__dirname,'scan-github-release.py'),...args],{env:{...env,AGLIT_MAC_INSPECTION_TIMING_FD:'3'},input,stdio:['pipe','pipe','pipe','pipe'],timeout:1800000,macInspectionTimings:true});
  } catch (error) {
    // Only the local inspector owns these categories. Never echo a category
    // parsed from GitHub, native tool, or other remote subprocess diagnostics.
    const failure = require('./windows-release-inspector.cjs').parseInspectionFailure(error?.stderr);
    if (failure?.diagnostic) process.stderr.write(failure.diagnostic);
    const closed=Error(failure?.category ?? 'inspection-incomplete');
    try { failureContexts.set(closed,failureContexts.get(error)??failureDetails(error,'inspector')); } catch {}
    throw closed;
  }
  const receipt = parseReceipt(parseJson(output,'json-receipt'));
  need((receipt.windowsSigningPolicy === 'unsigned-user-accepted') === unsigned, 'windows-signing-policy');
  need(receipt.kind === 'aglit-github-release-v1' && receipt.package === packageName && receipt.platform === platform && receipt.sourceCommit === source && receipt.version === version && JSON.stringify(receipt.assets.map(a => a.name)) === JSON.stringify(assetNames(version, platform, packageName,environment)) && JSON.stringify(receipt.aglitDesktopEnvironment)===JSON.stringify(environment), 'closed-inspection-receipt');
  return receipt;
}
function inspect(directory, packageName, platform, version, source, policy='signed', consume, environment) {
  need(consume === undefined || typeof consume === 'function', 'release-inspection-consumer');
  const inspectInput = () => {
    const receipt = inspectOriginal(directory,packageName,platform,version,source,policy,environment);
    const result = consume ? consume(receipt) : receipt;
    need(!result || typeof result.then !== 'function', 'synchronous-release-inspection-consumer');
    return result;
  };
  if (process.platform === 'darwin' && platform === 'mac' && typeof directory === 'string' && path.isAbsolute(directory) && fs.existsSync(path.join(path.dirname(directory),'allocation-owner.json'))) {
    return require('./package-output-use.cjs').withReadSync(directory,'github-existing-publication-input',inspectInput);
  }
  return inspectInput();
}
function immutableFile(file) {
  const st = fs.lstatSync(file);
  need(st.isFile() && !st.isSymbolicLink() && st.nlink === 1 && st.size > 0 && st.size <= 2 * 1024**3, 'regular-release-asset');
  return st;
}
async function digest(file) {
  const before = immutableFile(file), hash = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  const after = immutableFile(file);
  need(['dev','ino','size','mtimeMs','ctimeMs'].every(k => before[k] === after[k]), 'release-asset-changed');
  return hash.digest('hex');
}
async function assertAssets(directory, receipt) {
  for (const asset of receipt.assets) need(await digest(path.join(directory, asset.name)) === asset.sha256, 'release-asset-changed');
}
function assertPublicReleaseMetadata(release) {
  need(release && typeof release === 'object' && Array.isArray(release.assets), 'release-metadata-required');
  const actors=[release.author?.login,...release.assets.map(asset=>asset.uploader?.login)];
  need(actors.every(login=>['github-actions[bot]','aglit-ai-release-publisher[bot]'].includes(login)), 'public-service-publisher-required');
  require('./release-privacy-policy.cjs').assertPrivateIdentityAbsent(JSON.stringify(release));
  const publicMetadata=structuredClone(release);
  // These server-generated actor API URLs contain /users/<login>/, which is
  // also a filesystem profile pattern. Classify only this exact public prefix
  // for the already verified service actor; retain every other byte and rule.
  for(const actor of [publicMetadata.author,...publicMetadata.assets.map(asset=>asset.uploader)]){
    for(const key of ['followers_url','following_url','gists_url','starred_url','subscriptions_url','organizations_url','repos_url','events_url','received_events_url']){
      if(typeof actor[key]!=='string')continue;
      for(const login of [actor.login,encodeURIComponent(actor.login)]){
        const prefix='https://api.github.com/users/'+login+'/';
        if(actor[key].startsWith(prefix))actor[key]='https://api.github.com/public-service/'+login+'/'+actor[key].slice(prefix.length);
      }
    }
  }
  require('./host-release-privacy.cjs').assertPublicHostBytes(Buffer.from(JSON.stringify(publicMetadata)));
}
function assertPublicUploadActor() {
  // Appending to a public release exposes uploader metadata immediately.
  // A private draft can instead qualify its actual uploader before promotion.
  need(nativePublisherRepo,'public-service-publisher-required');
  require('./github-release-publisher.cjs').assertPublicationActor(nativePublisherRepo);
}
function publication(release,receipt,draft=false,prerelease=false) {
  assertPublicReleaseMetadata(release);
  const metadata = Object.fromEntries([
    [receipt.platform==='mac'?'latest-mac.yml':'latest.yml',updater(receipt)],
    [`github-release-${receipt.platform}.json`,JSON.stringify(receipt)+'\n'],
  ].map(([name,bytes])=>[name,{size:Buffer.byteLength(bytes),sha256:crypto.createHash('sha256').update(bytes).digest('hex')}]));
  const expected = {...Object.fromEntries(receipt.assets.map(asset=>[asset.name,asset])),...metadata};
  const other = releaseAssetNames(receipt.version,receipt.platform==='mac'?'win':'mac',receipt.package);
  need(release.draft===draft && release.prerelease===prerelease && Array.isArray(release.assets),'publication-unverified');
  const assets = new Map(release.assets.map(asset=>[asset.name,asset]));
  need(assets.size===release.assets.length && [...assets.keys()].every(name=>Object.hasOwn(expected,name)||other.includes(name)), 'publication-unverified');
  need(other.every(name=>!assets.has(name))||other.every(name=>assets.has(name)), 'publication-unverified');
  for(const [name,asset] of Object.entries(expected))need(assets.get(name)?.size===asset.size && assets.get(name)?.digest==='sha256:'+asset.sha256,'publication-unverified');
  return {published:!draft,url:release.html_url,package:receipt.package,platform:receipt.platform,version:receipt.version,sourceCommit:receipt.sourceCommit};
}
// A closed native inspection can finish an already-public platform append
// without retransmitting its immutable payloads. Unknown or unfinished bytes
// remain a hard stop; this never deletes, replaces or accepts a partial payload.
function publicAppendAssets(release,receipt,admittedAssets) {
  assertPublicReleaseMetadata(release);
  const names=releaseAssetNames(receipt.version,receipt.platform,receipt.package);
  const other=releaseAssetNames(receipt.version,receipt.platform==='mac'?'win':'mac',receipt.package);
  need(release.tag_name===releaseTag(receipt.package,receipt.version)&&release.draft===false&&release.prerelease===false&&Array.isArray(admittedAssets)&&JSON.stringify(admittedAssets.map(a=>a.name))===JSON.stringify(names),'version-platform-already-exists-or-incomplete');
  const expected=new Map(admittedAssets.map(a=>[a.name,a])),assets=new Map(release.assets.map(a=>[a.name,a]));
  need(assets.size===release.assets.length&&new Set(release.assets.map(a=>a.id)).size===assets.size&&release.assets.every(a=>Number.isSafeInteger(a.id)&&a.id>0&&a.state==='uploaded')&&[...assets.keys()].every(name=>expected.has(name)||other.includes(name)),'version-platform-already-exists-or-incomplete');
  const otherCount=other.filter(name=>assets.has(name)).length;
  need(otherCount===0||otherCount===other.length,'version-platform-already-exists-or-incomplete');
  const present=names.filter(name=>assets.has(name));
  // Retain the pre-existing complete-other-platform append. For our platform,
  // all inspected native payloads must already be complete before metadata.
  need(present.length===0?otherCount===other.length:receipt.assets.every(a=>assets.has(a.name))&&present.every((name,index)=>name===names[index]),'version-platform-already-exists-or-incomplete');
  for(const name of present){const a=assets.get(name),e=expected.get(name);need(a.size===e.size&&a.digest==='sha256:'+e.sha256,'version-platform-already-exists-or-incomplete');}
  return new Set(present);
}
function pointerVersionCompare(left,right) {
  const a=left.split('.').map(BigInt),b=right.split('.').map(BigInt);
  for(let i=0;i<3;i++)if(a[i]!==b[i])return a[i]>b[i]?1:-1;
  return 0;
}
function pointerReceipt(repo,packageName,platform,bytes) {
  need(typeof bytes==='string' && Buffer.byteLength(bytes)>0 && Buffer.byteLength(bytes)<=65536,'platform-pointer-receipt');
  const receipt=parseReceipt(parseJson(bytes,'json-pointer'));
  need(receipt.package===packageName && receipt.platform===platform && bytes===JSON.stringify(receipt)+'\n','platform-pointer-receipt');
  const original=publishedAt(repo,receipt.version);need(original,'platform-pointer-original-unavailable');publication(original,receipt);
  return receipt;
}
function platformPointer(repo,packageName,platform) {
  repository(packageName,platform);
  const tag=`updates-${platform}`,name=`github-release-${platform}.json`;
  const release=releaseAt(repo,tag);
  if(release===null)return null;
  need(release.tag_name===tag && typeof release.draft==='boolean' && release.prerelease===false && Array.isArray(release.assets) && release.assets.length<=1,'platform-pointer-inventory');
  // The canonical desired receipt is durable before upload/replacement. Only
  // this validated fixed-tag body permits recovery of a missing metadata asset.
  const receipt=pointerReceipt(repo,packageName,platform,release.body);
  if(release.assets.length===0)return {release,receipt,assetReceipt:null};
  const asset=release.assets[0];
  need(asset.name===name && asset.state==='uploaded' && Number.isSafeInteger(asset.id) && asset.id>0 && Number.isSafeInteger(asset.size) && asset.size>0 && asset.size<=65536,'platform-pointer-inventory');
  // Read only the selected, bounded public JSON asset. No remote URL is authority.
  const bytes=gh(['api',`repos/${repo}/releases/assets/${asset.id}`,'-H','Accept: application/octet-stream'],{maxBuffer:65536,timeout:30000});
  need(Buffer.byteLength(bytes)===asset.size && asset.digest==='sha256:'+crypto.createHash('sha256').update(bytes).digest('hex'),'platform-pointer-integrity');
  const assetReceipt=pointerReceipt(repo,packageName,platform,bytes);
  const comparison=pointerVersionCompare(assetReceipt.version,receipt.version);
  need(comparison<=0 && (comparison!==0 || JSON.stringify(assetReceipt)===JSON.stringify(receipt)),'platform-pointer-version-conflict');
  return {release,receipt,assetReceipt};
}
function publishPlatformPointer(repo,receipt,directory,beforePromotion=()=>{}) {
  failurePhase='platform-pointer';
  const {package:packageName,platform}=parseReceipt(receipt),tag=`updates-${platform}`,name=`github-release-${platform}.json`;
  const candidate=path.join(directory,name);
  need(immutableFile(candidate).size<=65536 && fs.readFileSync(candidate,'utf8')===JSON.stringify(receipt)+'\n','platform-pointer-receipt');
  // The Pipeline package/channel/platform owner serializes this after public
  // version readback. The only mutable upload is this OS's closed receipt.
  const original=publishedAt(repo,receipt.version);need(original,'platform-pointer-original-unavailable');publication(original,receipt);
  const previous=platformPointer(repo,packageName,platform);
  const advancing=!previous||pointerVersionCompare(previous.receipt.version,receipt.version)<0;
  if(previous){
    const comparison=pointerVersionCompare(previous.receipt.version,receipt.version);
    if(comparison===0)need(JSON.stringify(previous.receipt)===JSON.stringify(receipt),'platform-pointer-version-conflict');
    if(comparison>=0)receipt=previous.receipt; // Resume the desired version; never downgrade it.
    if(!previous.release.draft && JSON.stringify(previous.assetReceipt)===JSON.stringify(receipt))return;
    const current=releaseAt(repo,tag);
    need(current?.body===previous.release.body && candidateSnapshot(current)===candidateSnapshot(previous.release),'platform-pointer-changed');
  }
  const bytes=JSON.stringify(receipt)+'\n';
  const file=path.join(fs.mkdtempSync(path.join(path.dirname(directory),'platform-pointer-')),name);
  fs.writeFileSync(file,bytes,{flag:'wx',mode:0o400});
  if(advancing)beforePromotion();
  if(previous){
    gh(['release','edit',tag,'--repo',repo,'--notes-file',file,'--latest=false']);
  }else{
    gh(['release','create',tag,'--repo',repo,'--draft','--latest=false','--title',`Aglit Mini Computer ${platform} update pointer`,'--notes-file',file]);
  }
  const planned=platformPointer(repo,packageName,platform);
  need(planned && JSON.stringify(planned.receipt)===JSON.stringify(receipt),'platform-pointer-integrity');
  assertPublicReleaseMetadata(planned.release);
  if(JSON.stringify(planned.assetReceipt)!==JSON.stringify(receipt)){
    if(!planned.release.draft)assertPublicUploadActor();
    if(advancing)beforePromotion();
    gh(['release','upload',tag,file,'--repo',repo,...(planned.assetReceipt?['--clobber']:[])],{timeout:120000});
  }
  const uploaded=platformPointer(repo,packageName,platform);
  need(uploaded && JSON.stringify(uploaded.receipt)===JSON.stringify(receipt) && JSON.stringify(uploaded.assetReceipt)===JSON.stringify(receipt),'platform-pointer-integrity');
  assertPublicReleaseMetadata(uploaded.release);
  if(advancing)beforePromotion();
  gh(['release','edit',tag,'--repo',repo,'--draft=false','--latest=false']);
  const published=platformPointer(repo,packageName,platform);
  need(published && !published.release.draft && JSON.stringify(published.receipt)===JSON.stringify(receipt) && JSON.stringify(published.assetReceipt)===JSON.stringify(receipt),'platform-pointer-integrity');
}
function parse(argv) {
  const packageName = argv.shift(), options = {};
  need(['desktop-app','host-app'].includes(packageName), 'package');
  while (argv.length) {
    const key = argv.shift();
    need(['--platform','--release-dir','--source','--version','--mode','--windows-signing-policy','--channel','--resume-authority','--resume-release-id','--build-source-root'].includes(key) && !Object.hasOwn(options,key), 'option');
    const value = argv.shift();need(value && !value.startsWith('--'), 'option-value');options[key] = value;
  }
  const platform = options['--platform'];repository(packageName,platform);
  releaseChannel(options['--channel']);
  windowsSigningPolicy(packageName,platform,options['--windows-signing-policy']);
  need(options['--build-source-root']===undefined||platform==='mac'&&path.isAbsolute(options['--build-source-root'])&&['deploy','publish'].includes(options['--mode']??'deploy'),'original-native-build-source-required');
  return {packageName, platform, options};
}
async function stage(packageName, platform, options) {
  need(packageName!=='host-app','host-store-distribution-only');
  if(platform==='mac')command(process.execPath,[path.join(__dirname,'package-publication-owner.cjs'),'--preflight-mac'],{stdio:'pipe',timeout:185000,maxBuffer:4096});
  const policy = windowsSigningPolicy(packageName,platform,options['--windows-signing-policy']);
  const source=options['--source'],version=options['--version'],directory=options['--release-dir'];
  need(/^[a-f0-9]{40}$/.test(source??'')&&/^\d+\.\d+\.\d+$/.test(version??'')&&typeof directory==='string'&&path.isAbsolute(directory),'saved-native-build-required');
  need(!command('git',['status','--porcelain','--untracked-files=no']).trim(), 'clean-source-required');
  sourceAdmission(packageName,version,source);
  const channel = releaseChannel(options['--channel']);
  const resuming=Object.hasOwn(options,'--resume-authority')||Object.hasOwn(options,'--resume-release-id');
  if(resuming)need(platform==='win'&&packageName==='desktop-app'&&channel==='canary'&&path.isAbsolute(options['--resume-authority']??'')&&/^[1-9][0-9]{0,15}$/.test(options['--resume-release-id']??'')&&Number.isSafeInteger(Number(options['--resume-release-id'])),'package-publication-resume-options');
  const repo = repository(packageName,platform,channel);publicRepository(repo);
  need(typeof directory === 'string' && path.isAbsolute(directory) && fs.realpathSync(directory) === directory, 'absolute-release-directory-required');
  const buildSourceRoot=options['--build-source-root']??root;
  receiptFiles.directory(buildSourceRoot);
  const builtReceipt=receiptFiles.read(path.join(buildSourceRoot,'.deploy-state',packageName+'-package.json'));
  const policyAdmission=sourcePolicy?.publication(buildSourceRoot,packageName,platform,source,builtReceipt?JSON.parse(builtReceipt.bytes):{});
  need(options['--build-source-root']===undefined||policyAdmission,'original-admitted-build-required');
  const existingPlatform = Boolean(publishedAt(repo,version)?.assets?.some(asset=>asset.name===`github-release-${platform}.json`));
  // Presence skips only this early check; the native writer rechecks the full publication.
  if(!existingPlatform){failurePhase='source-admission';latestSourceAdmission(packageName,platform,source,policyAdmission);}
  if(resuming){
    failurePhase='publication';
    const preflight=await require('./package-publication-owner.cjs').preflightWindowsDraft(options['--resume-authority'],{packageName,platform,channel,source,version});
    console.error('Publication resume preflight: '+JSON.stringify(preflight));
  }
  failurePhase='staging';
  const staging = await require('./package-publication-stage.cjs').prepare({sourceRoot:root,directory,packageName,platform,version,source});
  const {workspace,directory:stageRoot} = staging;
  const previousStage = publicationStage; publicationStage = staging;
  try {
  const timing = require('./release-timings.cjs');
  const buildTiming = path.join(path.dirname(directory),'timings.jsonl');
  const buildRelative = path.relative(root,buildTiming);
  const timingFile = buildRelative.startsWith('release'+path.sep+'github-build-') && fs.existsSync(buildTiming) ? buildTiming : path.join(workspace,'timings.jsonl');
  process.env.AGLIT_GITHUB_RELEASE_TIMINGS=timingFile;
  const receipt = timing.measureSync('privacy',()=>inspect(stageRoot,packageName,platform,version,source,policy));
  const updateName = platform === 'mac' ? 'latest-mac.yml' : 'latest.yml';
  fs.writeFileSync(path.join(stageRoot,updateName),updater(receipt),{flag:'wx',mode:0o400});
  fs.writeFileSync(path.join(stageRoot,`github-release-${platform}.json`),JSON.stringify(receipt)+'\n',{flag:'wx',mode:0o400});
  await assertAssets(stageRoot,receipt); await staging.seal(receipt);
  staging.pending();
  const evidence=receiptFiles.read(staging.evidence);need(evidence,'publication-stage-evidence');
  const operation=JSON.parse(evidence.bytes);
  const uploadBudget=publicationBudget(operation.assets);
  const input={kind:'aglit-native-package-publication-v1',operationId:operation.id,package:packageName,channel,platform,source,version,
    receiptSha256:receiptFiles.hash(Buffer.from(JSON.stringify(receipt)+'\n')),sourceRoot:root,directory:stageRoot,
    stageEvidence:staging.evidence,stageEvidenceSha256:evidence.sha256,receipt,...(policyAdmission?{sourceAdmission:policyAdmission.reference}:{})};
  if(resuming){
    failurePhase='publication';
    const authority=receiptFiles.read(options['--resume-authority']);need(authority,'package-publication-resume-authority');
    const previous=JSON.parse(authority.bytes).binding;need(previous?.packageName===packageName&&previous.platform===platform&&previous.channel===channel&&previous.source===source&&previous.version===version&&previous.receiptSha256===input.receiptSha256,'package-publication-resume-binding');
    const proof=await require('./package-publication-owner.cjs').prepareWindowsDraft(options['--resume-authority'],true,Number(options['--resume-release-id']));
    receiptFiles.unchanged(options['--resume-authority'],authority);
    need(proof.binding.packageName===packageName&&proof.binding.platform===platform&&proof.binding.channel===channel&&proof.binding.source===source&&proof.binding.version===version&&proof.binding.receiptSha256===input.receiptSha256,'package-publication-resume-binding');
    input.resume={authority:{file:options['--resume-authority'],sha256:authority.sha256},releaseId:proof.incompleteDraft.releaseId,snapshotSha256:proof.incompleteDraft.snapshotSha256};
  }
  policyAdmission?.assertUnchanged();
  if(policyAdmission)sourcePolicy.publication(root,packageName,platform,source,receipt,policyAdmission.reference).assertUnchanged();
  const inputPath=path.join(workspace,'publication-input.json');receiptFiles.exclusive(inputPath,JSON.stringify(input)+'\n');
  readPublicationInput(inputPath).close();
  failurePhase='publication';
  const output=command(process.execPath,[path.join(__dirname,'package-publication-owner.cjs'),'--input',inputPath],{timeout:uploadBudget.ownerMs,maxBuffer:65536});
  const published=JSON.parse(output);need(published?.published===true&&published.package===packageName&&published.platform===platform&&published.sourceCommit===source&&published.version===version&&published.repository===repo&&/^[a-f0-9]{64}$/.test(published.publicSnapshotSha256),'publication-readback');
  const timings=timing.summarize(timingFile);fs.writeFileSync(path.join(workspace,'timing-summary.json'),JSON.stringify({package:packageName,platform,sourceCommit:source,timings},null,2)+'\n',{flag:'wx',mode:0o600});
  console.error('Publication staging: '+JSON.stringify(await staging.complete(published)));
  console.log(JSON.stringify({...published,timings}));
  } catch(error) { console.error('Publication staging: '+JSON.stringify(await staging.attention())); throw error; }
  finally { publicationStage = previousStage; }
}
function parsePublicationInput(input){
  const rule=nativePublicationSchema;
  need(input&&typeof input==='object'&&!Array.isArray(input)&&Object.keys(input).length>=rule.required.length&&Object.keys(input).length<=Object.keys(rule.properties).length&&rule.required.every(k=>Object.hasOwn(input,k))&&
    Object.entries(input).every(([k,v])=>k==='receipt'||k==='sourceAdmission'&&Object.hasOwn(rule.properties,k)&&fields(v,require('./package-source-admission.schema.json').$defs.reference)||Object.hasOwn(rule.properties,k)&&fields(v,rule.properties[k])),'native-publication-input');
  parseReceipt(input.receipt);if(input.resume)need(input.platform==='win'&&input.package==='desktop-app'&&input.channel==='canary','package-publication-resume-scope');return input;
}
function readPublicationInput(file,{parent}={}){
  const original=receiptFiles.read(file);need(original,'native-publication-input');
  const input=JSON.parse(original.bytes);
  parsePublicationInput(input);
  const receipt=parseReceipt(input.receipt);
  need(input.sourceRoot===root&&input.package===receipt.package&&input.platform===receipt.platform&&input.source===receipt.sourceCommit&&input.version===receipt.version&&
    receiptFiles.hash(Buffer.from(JSON.stringify(receipt)+'\n'))===input.receiptSha256,'native-publication-receipt');
  const policyAdmission=Object.hasOwn(input,'sourceAdmission')?sourcePolicy?.publication(root,input.package,input.platform,input.source,receipt,input.sourceAdmission):null;
  need(!Object.hasOwn(input,'sourceAdmission')||policyAdmission,'native-publication-source-admission');
  const evidence=receiptFiles.read(input.stageEvidence);need(evidence?.sha256===input.stageEvidenceSha256,'native-publication-stage');
  const stage=JSON.parse(evidence.bytes);
  const capsule=path.join(os.homedir(),'.aglit-ai','pipelines','release-artifacts','.package-publication-staging',input.operationId);
  need(input.stageEvidence===path.join(capsule,'operation.json')&&stage.kind==='aglit-package-publication-stage-v1'&&stage.version===1&&stage.id===input.operationId&&
    stage.state==='publication-pending'&&stage.sourceRoot===root&&stage.packageName===input.package&&stage.platform===input.platform&&stage.requestedSource===input.source&&
    stage.releaseVersion===input.version&&input.directory===stage.output&&stage.workspace===require('./pipeline-storage-paths.cjs').publicationWorkspace(input.package,input.platform,input.operationId)&&
    input.directory===path.join(stage.workspace,'artifacts')&&file===path.join(stage.workspace,'publication-input.json')&&
    Array.isArray(stage.assets)&&JSON.stringify(stage.assets.map(a=>a.name))===JSON.stringify(releaseAssetNames(input.version,input.platform,input.package))&&
    Number.isSafeInteger(stage.owner?.pid)&&stage.owner.pid>1&&(parent===undefined||parent===process.ppid),'native-publication-stage');
  for(const directory of [capsule,stage.workspace,input.directory])receiptFiles.directory(directory,true);
  need((process.platform==='darwin'&&process.arch==='arm64'?'mac':process.platform==='win32'&&process.arch==='x64'?'win':null)===input.platform,'publication-native-platform-required');
  need(JSON.stringify(stage.tooling)===JSON.stringify(require('./package-publication-stage.cjs').tooling()),'native-publication-tooling');
  const directoryIdentity=file=>{const s=fs.lstatSync(file,{bigint:true});need(s.isDirectory()&&!s.isSymbolicLink(),'native-publication-directory');return[s.dev,s.ino,s.mode,s.uid,s.gid,s.birthtimeNs].map(String);};
  const fileIdentity=file=>{const s=fs.lstatSync(file,{bigint:true});need(s.isFile()&&!s.isSymbolicLink(),'native-publication-file');return[s.dev,s.ino,s.mode,s.uid,s.gid,s.nlink,s.size,s.birthtimeNs,s.mtimeNs,s.ctimeNs].map(String);};
  const nativeStage=()=>{
    need(JSON.stringify(directoryIdentity(root))===JSON.stringify(stage.sourceIdentity)&&JSON.stringify(directoryIdentity(stage.workspace))===JSON.stringify(stage.workspaceIdentity)&&JSON.stringify(directoryIdentity(input.directory))===JSON.stringify(stage.outputIdentity),'native-publication-directory-changed');
    need(Array.isArray(stage.outputFiles)&&JSON.stringify(stage.outputFiles.map(row=>row.name))===JSON.stringify(stage.assets.map(row=>row.name))&&stage.outputFiles.every((row,index)=>row.size===stage.assets[index].size&&row.sha256===stage.assets[index].sha256&&JSON.stringify(row.identity)===JSON.stringify(fileIdentity(path.join(input.directory,row.name)))),'native-publication-files-changed');
    need(Array.isArray(stage.nativeChildren)&&stage.nativeChildren.length<=32,'native-publication-inspection-closure');
    if(process.platform==='darwin'){
      need(stage.nativeChildren.length>0&&stage.nativeChildren.every(row=>Number.isSafeInteger(row.pid)&&row.pid>1&&row.status===0&&row.error===false&&row.signal===null&&row.isolatedProcessGroup===true&&row.groupAbsent===true),'native-publication-inspection-closure');
      for(const row of stage.nativeChildren)for(const pid of [row.pid,-row.pid]){try{process.kill(pid,0);throw Error('native-publication-inspection-live');}catch(error){need(error.code==='ESRCH','native-publication-inspection-closure');}}
    }
  };
  let ownerIdentity;
  const nativeOwner=()=>{
    if(process.platform==='win32'){
      require('./package-publication-owner.cjs').assertPublicationAncestor(stage.owner.pid);
      require('./package-publication-owner.cjs').assertPublicationStageRole(stage.owner.pid,input);
      return require('./pipeline-resource-windows-occurrence.cjs').identity(stage.owner.pid);
    }
    let ancestor=process.pid,found=false;
    for(let step=0;step<16&&ancestor>1;step++){
      if(ancestor===stage.owner.pid){found=true;break;}
      const value=command('/bin/ps',['-p',String(ancestor),'-o','ppid='],{timeout:5000,maxBuffer:4096}).trim();
      need(/^[0-9]+$/.test(value)&&Number(value)!==ancestor,'native-publication-owner');ancestor=Number(value);
    }
    need(found,'native-publication-owner');
    const birth=command('/bin/ps',['-p',String(stage.owner.pid),'-o','lstart='],{timeout:5000,maxBuffer:4096}).trim();
    const uid=command('/bin/ps',['-p',String(stage.owner.pid),'-o','uid='],{timeout:5000,maxBuffer:4096}).trim();
    const args=command('/bin/ps',['-p',String(stage.owner.pid),'-o','command='],{timeout:5000,maxBuffer:16384});
    const executable=command('/bin/ps',['-p',String(stage.owner.pid),'-o','comm='],{timeout:5000,maxBuffer:4096}).trim();
    need(birth===stage.owner.birth&&Number(uid)===process.getuid()&&stage.owner.uid===process.getuid()&&fs.realpathSync(executable)===fs.realpathSync(process.execPath)&&args.includes(path.join(root,'scripts/deploy/github-package-release.cjs'))&&!['--native-write','--native-verify','--authorize','--mode verify','--help',' -e ',' --eval '].some(value=>args.includes(value)),'native-publication-owner');
    return{pid:stage.owner.pid,birth,uid};
  };
  const descriptors=[];let closed=false;
  try{
    for(const [name,record]of [[file,original],[input.stageEvidence,evidence]]){
      const fd=fs.openSync(name,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));
      const s=fs.fstatSync(fd,{bigint:true}),stamp=evidenceStamp(s);descriptors.push({fd,name,stamp});need(stamp===record.stamp,'native-publication-input-changed');
    }
    ownerIdentity=nativeOwner();nativeStage();
    const assertUnchanged=()=>{
      need(!closed,'native-publication-input-closed');policyAdmission?.assertUnchanged();
      receiptFiles.unchanged(file,original);receiptFiles.unchanged(input.stageEvidence,evidence);
      for(const row of descriptors)need(evidenceStamp(fs.fstatSync(row.fd,{bigint:true}))===row.stamp,'native-publication-input-changed');
      nativeStage();
      need(JSON.stringify(nativeOwner())===JSON.stringify(ownerIdentity)&&command('git',['rev-parse','HEAD']).trim()===stage.sourceRevision&&!command('git',['status','--porcelain','--untracked-files=normal']).trim()&&JSON.stringify(stage.tooling)===JSON.stringify(require('./package-publication-stage.cjs').tooling()),'native-publication-source-changed');
    };
    const close=()=>{if(!closed){closed=true;for(const row of descriptors)fs.closeSync(row.fd);}};
    publicationBudget(stage.assets);
    assertUnchanged();return{input:Object.freeze(input),stage:Object.freeze(stage),policyAdmission,assertUnchanged,close};
  }catch(error){for(const row of descriptors)fs.closeSync(row.fd);throw error;}
}
function publicationBinding(input){return{packageName:input.package,channel:input.channel,platform:input.platform,source:input.source,version:input.version,receiptSha256:input.receiptSha256,operationId:input.operationId};}
async function verifyNativePublication(inputPath){
  const admitted=readPublicationInput(inputPath),{input,stage}=admitted;let held;
  try{
    held=await receiptFiles.holdAssets(input.directory,releaseAssetNames(input.version,input.platform,input.package),2*1024**3);
    sourceAdmission(input.package,input.version,input.source);admitted.assertUnchanged();
    const receipt=inspect(input.directory,input.package,input.platform,input.version,input.source,input.receipt.windowsSigningPolicy??'signed');
    need(JSON.stringify(receipt)===JSON.stringify(input.receipt),'independent-native-inspection-differs');
    held.assertUnchanged();admitted.assertUnchanged();
    const result={kind:'aglit-native-package-publication-verification-v1',binding:publicationBinding(input),receiptSha256:input.receiptSha256};
    receiptFiles.exclusive(path.join(stage.workspace,'publication-verification-result.json'),JSON.stringify(result)+'\n');
    console.log(JSON.stringify(result));
  }finally{held?.close();admitted.close();}
}
async function publicDownload(url,expected){
  let response;
  for(let attempt=0;attempt<6;attempt++){
    response=await fetch(url,{signal:AbortSignal.timeout(1800000)});
    if(response.ok)break;
    await response.body?.cancel();need(response.status===404&&attempt<5,'public-download-unavailable');
    await new Promise(resolve=>setTimeout(resolve,2000));
  }
  need(response.ok&&response.body,'public-download-unavailable');
  const hash=crypto.createHash('sha256');let count=0;
  for await(const chunk of response.body){count+=chunk.length;need(count<=expected.size,'public-download-size');hash.update(chunk);}
  need(count===expected.size&&hash.digest('hex')===expected.sha256,'public-download-integrity');
  return{name:expected.name,size:count,sha256:expected.sha256};
}
async function writeNativePublication(inputPath,authorityPath){
  const admitted=readPublicationInput(inputPath);
  if(admitted.input.package==='host-app'){admitted.close();throw Error('host-store-distribution-only');}
  return writeAdmittedPublication(admitted,inputPath,authorityPath);
}
// Native admission stays above this orchestration boundary. Kept separate so
// isolated HTTP fixtures can exercise mutations without publication authority.
async function writeAdmittedPublication(admitted,inputPath,authorityPath){
  const {input,stage}=admitted,receipt=parseReceipt(input.receipt);
  const {package:packageName,platform,source,version,directory,channel}=input,repo=repository(packageName,platform,channel),names=releaseAssetNames(version,platform,packageName);
  let held,authorized=false,writerPhase='admission',assetRole=null;
  const previousAdmission=nativeWriteAdmission,previousPublisherRepo=nativePublisherRepo;
  try{
    held=await receiptFiles.holdAssets(directory,names,2*1024**3);
    const roles=platform==='win'?['installer','blockmap','archive','updater','receipt']:['installer','archive','blockmap','updater','receipt'];
    const resumed=input.resume?require('./package-publication-owner.cjs').readWindowsDraftResume(input,authorityPath):null;
    let prefix=resumed?.assets??[],resuming=Boolean(resumed);
    const normalized=a=>({id:a.id,name:a.name,size:a.size,state:a.state,digest:a.digest,createdAt:a.created_at,updatedAt:a.updated_at});
    function checkPrefix(count){
      const release=api('repos/'+repo+'/releases/'+input.resume.releaseId),assets=api('repos/'+repo+'/releases/'+input.resume.releaseId+'/assets?per_page=10');
      need(release.id===resumed.releaseId&&release.tag_name===resumed.tag&&release.draft===true&&release.prerelease===false&&release.published_at===null&&release.created_at===resumed.createdAt&&Array.isArray(release.assets)&&Array.isArray(assets)&&assets.length===count&&release.assets.length===count&&count<=names.length,'package-publication-resume-draft-changed');
      const key=a=>JSON.stringify(normalized(a));need(new Set(assets.map(a=>a.id)).size===count&&JSON.stringify(assets.map(key).sort())===JSON.stringify(release.assets.map(key).sort()),'package-publication-resume-assets-changed');
      assets.sort((a,b)=>names.indexOf(a.name)-names.indexOf(b.name));
      const rows=assets.map((asset,index)=>{const expected=held.assets[index],at=Date.parse(asset.created_at),updated=Date.parse(asset.updated_at);need(expected&&asset.name===names[index]&&Number.isSafeInteger(asset.id)&&asset.id>0&&asset.state==='uploaded'&&asset.size===expected.size&&asset.digest==='sha256:'+expected.sha256&&Number.isFinite(at)&&at>=Date.parse(resumed.createdAt)&&updated>=at&&updated<=Date.now()&&(!prefix[index]||JSON.stringify(normalized(asset))===JSON.stringify(prefix[index])),'package-publication-resume-assets-changed');return normalized(asset);});
      const tag=spawnSync('gh',['api','--include','repos/'+repo+'/git/ref/tags/'+resumed.tag],{encoding:'utf8',timeout:20000,maxBuffer:65536,stdio:'pipe'});need(!tag.error&&tag.status===1&&/^HTTP\/\S+\s+404\b/m.test(tag.stdout),'package-publication-resume-tag-changed');
      return rows;
    }
    if(resuming){const first=checkPrefix(prefix.length),second=checkPrefix(prefix.length);need(JSON.stringify(first)===JSON.stringify(second),'package-publication-resume-draft-changed');prefix=first;}
    need(JSON.stringify(held.assets)===JSON.stringify(stage.assets),'native-publication-assets');
    const uploadBudget=publicationBudget(held.assets);
    need(fs.readFileSync(path.join(directory,`github-release-${platform}.json`),'utf8')===JSON.stringify(receipt)+'\n'&&fs.readFileSync(path.join(directory,platform==='mac'?'latest-mac.yml':'latest.yml'),'utf8')===updater(receipt),'native-publication-metadata');
    writerPhase='source-check';sourceAdmission(packageName,version,source);publicRepository(repo);admitted.assertUnchanged();held.assertUnchanged();
    writerPhase='draft-read';const final=publishedAt(repo,version),alreadyPublished=!resumed&&Boolean(final?.assets?.some(a=>a.name===`github-release-${platform}.json`));
    nativeWriteAdmission=()=>{
      const callerPhase=writerPhase;
      admitted.assertUnchanged();held.assertUnchanged();
      if(resuming)checkPrefix(prefix.length);
      if(authorized)return;
      // Exact immutable reuse can reconcile its monotonic OS pointer. New bytes
      // must still be the latest net relevant source after native inspection.
      writerPhase='source-check';if(!alreadyPublished)latestSourceAdmission(packageName,platform,source,admitted.policyAdmission);
      writerPhase='authorization';const authority=require('./package-publication-owner.cjs').authorizePackagePublication(authorityPath,inputPath,'package-publication-authorize-platform');
      need(authority?.authorized===true,'publication-authorization');authorized=true;
      admitted.assertUnchanged();held.assertUnchanged();writerPhase=callerPhase;
    };
    nativePublisherRepo=repo;
    failurePhase='publication';
    if(alreadyPublished)publication(final,receipt);
    else{
      let previous,existingAssets=new Set();
      if(resumed){need(final?.id===resumed.releaseId&&final.draft===true,'package-publication-resume-draft-changed');}
      else if(final!==null){
        existingAssets=publicAppendAssets(final,receipt,held.assets);
        previous=candidateSnapshot(final);
      }
      const tag=releaseTag(packageName,version);
      if(previous)need(candidateSnapshot(releaseAt(repo,tag))===previous,'existing-version-changed');
      else if(!resumed){writerPhase='draft-create';gh(['release','create',tag,'--repo',repo,'--draft','--title',`Aglit Mini Computer v${version}${receipt.windowsSigningPolicy==='unsigned-user-accepted'?' (unsigned Windows)':''}`,'--notes',`Aglit Mini Computer installers and updater assets. Platform receipts record source and signing policy.`]);}
      assertPublicReleaseMetadata(releaseAt(repo,tag));
      // Keep the platform receipt last: clients cannot admit a partial append.
      for(const [index,name]of names.entries()){
        assetRole=roles[index];writerPhase='asset-verification';admitted.assertUnchanged();held.assertUnchanged();await assertAssets(directory,receipt);
        if(resuming){checkPrefix(prefix.length);if(index<prefix.length)continue;}
        if(previous){
          need(candidateSnapshot(releaseAt(repo,tag))===previous,'existing-version-changed');
          if(existingAssets.has(name))continue;
        }
        if(name===`github-release-${platform}.json`){writerPhase='source-check';latestSourceAdmission(packageName,platform,source,admitted.policyAdmission);}
        // Admission hooks can report their own phase; restore asset-upload
        // immediately before the actual native upload command.
        nativeWriteAdmission();writerPhase='asset-upload';
        if(previous)assertPublicUploadActor();
        gh(['release','upload',tag,path.join(directory,name),'--repo',repo],{timeout:uploadBudget.uploads.get(name)});
        const afterUpload=releaseAt(repo,tag);
        assertPublicReleaseMetadata(afterUpload);
        if(previous){
          const prior=JSON.parse(previous),current=JSON.parse(candidateSnapshot(afterUpload)),beforeAssets=new Map(prior.assets.map(a=>[a.name,a]));
          const expected=held.assets.find(a=>a.name===name),added=current.assets.find(a=>a.name===name);
          need(afterUpload.tag_name===tag&&current.id===prior.id&&current.draft===prior.draft&&current.prerelease===prior.prerelease&&current.assets.length===prior.assets.length+1&&added&&!beforeAssets.has(name)&&!prior.assets.some(a=>a.id===added.id)&&added.size===expected.size&&added.digest==='sha256:'+expected.sha256&&current.assets.every(a=>a.name===name||JSON.stringify(a)===JSON.stringify(beforeAssets.get(a.name))),'existing-version-changed');
          existingAssets.add(name);
          previous=candidateSnapshot(afterUpload);
        }
        if(resuming)prefix=checkPrefix(index+1);
      }
      assetRole=null;
      if(!previous){
        const draft=releaseAt(repo,tag);need(draft?.assets?.length===names.length,'publication-unverified');publication(draft,receipt,true);latestSourceAdmission(packageName,platform,source,admitted.policyAdmission);
        const owner=require('./package-publication-owner.cjs');nativeWriteAdmission();
        writerPhase='authorization';owner.authorizePackagePublication(authorityPath,inputPath,'package-publication-latest-acquire');
        writerPhase='promotion';gh(['release','edit',tag,'--repo',repo,'--draft=false','--latest=true']);resuming=false;
        // A failed/unknown native mutation retains the gate until the existing
        // owner proves its child closed; never release it merely on a timeout.
        owner.authorizePackagePublication(authorityPath,inputPath,'package-publication-latest-release');
      }
    }
    const release=publishedAt(repo,version),published=publication(release,receipt);
    writerPhase='platform-pointer';publishPlatformPointer(repo,receipt,directory,()=>latestSourceAdmission(packageName,platform,source,admitted.policyAdmission));
    writerPhase='public-readback';const readback=[];
    for(const name of names){const row=held.assets.find(a=>a.name===name);readback.push(await publicDownload(`https://github.com/${repo}/releases/download/v${version}/${encodeURIComponent(name)}`,row));}
    const pointer=platformPointer(repo,packageName,platform);need(pointer&&!pointer.release.draft&&pointer.assetReceipt&&pointerVersionCompare(pointer.receipt.version,version)>=0,'platform-pointer-integrity');
    const pointerBytes=Buffer.from(JSON.stringify(pointer.assetReceipt)+'\n');
    await publicDownload(`https://github.com/${repo}/releases/download/updates-${platform}/github-release-${platform}.json`,{name:`github-release-${platform}.json`,size:pointerBytes.length,sha256:receiptFiles.hash(pointerBytes)});
    writerPhase='final-readback';admitted.assertUnchanged();held.assertUnchanged();
    need(candidateSnapshot(publishedAt(repo,version))===candidateSnapshot(release)&&candidateSnapshot(platformPointer(repo,packageName,platform).release)===candidateSnapshot(pointer.release),'public-readback-changed');
    const publicSnapshotSha256=receiptFiles.hash(Buffer.from(JSON.stringify({release:candidateSnapshot(release),pointer:candidateSnapshot(pointer.release),readback})+'\n'));
    nativeWriteAdmission();
    const binding=publicationBinding(input);
    receiptFiles.exclusive(path.join(stage.workspace,'publication-writer-result.json'),JSON.stringify({kind:'aglit-native-package-publication-result-v1',binding,publicSnapshotSha256})+'\n');
  }catch(error){
    // The native wrapper intentionally discards raw output. Preserve only the
    // admitted binding, fixed stage/asset role and closed failure enum first.
    try{receiptFiles.exclusive(path.join(stage.workspace,'publication-writer-failure.json'),JSON.stringify({kind:'aglit-native-package-publication-failure-v1',binding:publicationBinding(input),writerPhase,assetRole,failure:failureSummary(error)})+'\n');}catch{/* Diagnostic failure cannot replace the original error or admit retry. */}
    throw error;
  }finally{nativeWriteAdmission=previousAdmission;nativePublisherRepo=previousPublisherRepo;held?.close();admitted.close();}
}
async function main(argv) {
  if(argv.length===1&&argv[0]==='--help'){console.log('Native Pipeline upload: desktop-app --mode deploy --platform mac|win --release-dir <saved native assets> --source <full reviewed commit> --version <saved version> [--channel canary|stable] [--windows-signing-policy signed|unsigned-user-accepted] [--build-source-root <original admitted Mac build>]. Build and inspect on the original native Pipeline; GitHub only stores verified assets. --mode verify inspects local assets without upload.');return;}
  if(argv[0]==='--native-verify'){need(argv.length===2,'native-publication-input');await verifyNativePublication(argv[1]);return;}
  if(argv[0]==='--native-write'){need(argv.length===3,'native-publication-input');await writeNativePublication(argv[1],argv[2]);return;}
  const {packageName,platform,options} = parse(argv);
  const mode = options['--mode'] ?? 'deploy';
  need(packageName !== 'desktop-app' || mode === 'verify', 'desktop-installation-requires-aglit-cli');
  if (mode === 'deploy' || mode==='publish') await stage(packageName,platform,options);
  else if (mode==='verify'){const source=options['--source'],version=options['--version'];sourceAdmission(packageName,version,source);need(path.isAbsolute(options['--release-dir']??''),'absolute-release-directory-required');if(platform==='win')require('./package-publication-windows-retirement.cjs').readonlyPreflight({sourceRoot:root,directory:options['--release-dir'],packageName,platform,version,source});inspect(options['--release-dir'],packageName,platform,version,source,options['--windows-signing-policy']);}
  else throw Error('mode');
}
function reportFailure(error) {
  process.exitCode=1;
  try { console.error('Package release failure: '+JSON.stringify(failureSummary(error))); } catch {}
  try { const category=/^[a-z-]{1,64}$/.test(error?.message??'')?error.message:null;if(category)console.error('Release check: '+category); } catch {}
  try { console.error('GitHub package release stopped. No unchecked assets may be uploaded or promoted; preserve the native output and publication ownership for inspection.'); } catch {}
}
if(require.main===module) main(process.argv.slice(2)).catch(reportFailure);
module.exports={failureSummary,stage,parsePublicationInput,latestSourceAdmission,nativeOwnerFailure,releaseChannel,candidateChannel,repository,releaseTag,assetNames,updater,parse,inspect,publication,readPublicationInput,verifyNativePublication,writeNativePublication};
