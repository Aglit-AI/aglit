#!/usr/bin/env node
'use strict';
// Both package targets share this uploader. No wildcard uploads or generated notes.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { execFileSync, spawnSync } = require('node:child_process');
const {assetNames,releaseAssetNames,updater,parseReceipt}=require('./github-package-contract.cjs');
const {continuousVersion}=require('./package-release-version.cjs');
const {releaseInputs,affectsRelease}=require('./package-release-inputs.cjs');
const root = path.resolve(__dirname, '../..');
const SOURCE_REPO = 'Aglit-AI/monorepo';
let publicationStage = null;
let failurePhase = 'arguments';
const failureContexts = new WeakMap();
const failurePhases = new Set(['arguments','source-admission','repository-admission','source-freshness','staging','candidate-read','candidate-download','candidate-metadata','inspection-source','inspection','publication','platform-pointer']);
const failureOperations = new Set(['unknown','git-status','git-revision','git-source','git-other','github-compare','github-contents','github-blob','github-ref','github-graphql','github-release-lookup','github-api','github-download','github-release-view','github-release-create','github-release-edit','github-release-upload','github-workflow','github-other','inspector','json-api','json-manifest','json-history','json-release','json-inputs','json-receipt','json-pointer']);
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
  return args[0]==='workflow'?'github-workflow':'github-other';
  } catch { return 'unknown'; }
}
function failureDetails(error,operation,details=error) {
  // Inspect only bounded native output privately; never serialize output or messages.
  const text=['stderr','stdout'].map(key=>{const value=details?.[key];return typeof value==='string'?value.slice(0,8192):Buffer.isBuffer(value)?value.subarray(0,8192).toString('utf8'):'';}).join('\n');
  const statuses=[...text.matchAll(/(?:HTTP\/[0-9.]+\s+|\(HTTP\s+)([1-5][0-9]{2})(?=\s|\))/g)].map(match=>Number(match[1]));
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
function command(program, args, options = {}) {
  try {
  const nativeOptions = { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 120000, maxBuffer: 4 * 1024**2, ...options };
  if (!publicationStage?.observes(args, nativeOptions)) return execFileSync(program, args, nativeOptions);
  const result = publicationStage.run(program, args, nativeOptions);
  if (result.error || result.signal || result.status !== 0) {
    const error = result.error || Error('publication-command-failed');
    Object.assign(error, { stderr: result.stderr, stdout: result.stdout, status: result.status, signal: result.signal }); throw error;
  }
  return result.stdout;
  } catch(error) { throw rememberFailure(error,commandOperation(program,args)); }
}
function gh(args, options = {}) { return command('gh', args, options); }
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
  need(api(`repos/${repo}`).private === false, 'public-release-repository-required');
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

function sourceBlob(source,relative,maximum) {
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
function latestSourceAdmission(packageName,platform,source){
  failurePhase='source-freshness';
  const head=()=>{
    const value=api(`repos/${SOURCE_REPO}/git/ref/heads/master`,true);
    need(value?.ref==='refs/heads/master'&&value.object?.type==='commit'&&/^[a-f0-9]{40}$/.test(value.object.sha),'release-head-unavailable');return value.object.sha;
  };
  let inputs;
  for(let attempt=0;attempt<3;attempt++){
    const current=head();if(current===source)return;
    const comparison=api(`repos/${SOURCE_REPO}/compare/${source}...${current}`,true);
    // GitHub's first compare page contains at most 300 net changed paths. A
    // capped/unknown inventory cannot prove a queued candidate is still current.
    need(comparison?.status==='ahead'&&comparison.base_commit?.sha===source&&comparison.merge_base_commit?.sha===source&&Array.isArray(comparison.files)&&comparison.files.length<300,'release-diff-unavailable');
    inputs??=releaseInputs(packageName,platform,relative=>parseJson(sourceBlob(source,relative,2*1024**2),'json-inputs'));
    const names=new Set();
    for(const file of comparison.files){
      need(file&&['added','removed','modified','renamed','copied','changed'].includes(file.status)&&/^[a-f0-9]{40}$/.test(file.sha),'release-diff-unavailable');
      need(!names.has(file.filename),'release-diff-unavailable');names.add(file.filename);
      if(file.status==='renamed'){need(typeof file.previous_filename==='string','release-diff-unavailable');names.add(file.previous_filename);}
    }
    // This compares the source and current trees, so a reverted change with no
    // net input difference does not discard an otherwise genuine candidate.
    need(![...names].some(file=>affectsRelease(inputs,file)),'release-source-superseded');
    if(head()===current)return;
  }
  throw Error('release-head-changed');
}
function sourceInspectionInput(source,platform) {
  failurePhase='inspection-source';
  const paths=[
    'packages/desktop-app/api/src/services/tool/shared/tool-git.ts',
    'packages/desktop-app/api/src/remote-access-server.ts',
    'packages/desktop-app/api/src/services/core/telemetry-proxy-service.ts',
    'packages/desktop-app/electron/main.ts',
    'packages/types/schema/api.openapi.yaml',
    'packages/types/schema/public-api.openapi.yaml',
    'packages/desktop-app/api/src/middleware/remote-api-access-security-middleware.ts',
    'packages/desktop-app/api/src/routers/workspaces-router.ts',
    'packages/desktop-app/api/src/services/chat/invitation-email-sender.ts',
    'packages/desktop-app/api/src/services/core/auto-updater-service.ts',
    'packages/desktop-app/api/src/services/provider/model-proxy-token.ts',
    'packages/desktop-app/api/src/services/task/task-email-relay-service.ts',
    'packages/types/src/i18n/translations/en.ts',
    'packages/types/src/social-links.ts',
    'packages/public-api/src/worker/team-access-catalog-shared.ts',
    'packages/desktop-app/src/components/CompanyEmailLoginDialog.tsx',
    'packages/desktop-app/src/components/chat/multi-chat/MiniChatSettingsPopover.tsx',
    'packages/desktop-app/src/components/settings/SettingsDialog.tsx',
    'packages/shared-ui/src/components/UnmanagedEmployeeSetup.tsx',
    'packages/desktop-app/src/components/aglit/RemoteEmployeeSelector.model.ts',
    'packages/desktop-app/src/components/settings/TeamAccessSettings.tsx',
    'packages/sdk/LICENSE',
    'packages/sdk/package.json',
    'packages/sdk/ruby/aglit-ai-sdk-ruby.gemspec',
    'packages/sdk/scripts/publish-go.js',
    'packages/desktop-app/native/windows-audio-capture-helper/WindowsAudioCaptureHelper.csproj',
  ];
  if(platform==='mac') paths.push('packages/sdk/LICENSE','packages/sdk/package.json');
  const owned=Object.fromEntries(paths.map(name=>[name,sourceBlob(source,name,2*1024**2).toString('base64')]));
  const builderPatch=platform==='win'?sourceBlob(source,'patches/app-builder-lib@26.15.3.patch',65536).toString('base64'):null;
  const input=JSON.stringify({kind:'aglit-release-inspection-sources-v2',sourceCommit:source,lock:sourceLock(source).toString('base64'),builderPatch,owned});
  need(Buffer.byteLength(input)<=16*1024**2,'source-lock-proof');
  return input;
}
function inspect(directory, packageName, platform, version, source, policy='signed') {
  const unsigned = windowsSigningPolicy(packageName,platform,policy) === 'unsigned-user-accepted';
  // The inspector and its native subprocesses receive no GitHub/signing tokens.
  const env = Object.fromEntries(['PATH', 'SystemRoot', 'ProgramFiles', 'TEMP', 'TMP', 'TMPDIR', 'LANG', 'LC_ALL', 'AGLIT_NATIVE_ELICITATION_TYPESCRIPT'].filter(k => process.env[k] !== undefined).map(k => [k, process.env[k]]));
  const python = process.platform === 'win32' ? 'python' : 'python3';
  let output;
  try {
    const args=[directory,packageName,platform,version,source,...(unsigned?['--allow-unsigned-windows']:[])], input=sourceInspectionInput(source,platform);
    failurePhase='inspection';
    output = platform==='win' ? require('./windows-release-inspector.cjs').inspectSync('scan-github-release.py',args,{env,input}) :
      command(python,[path.join(__dirname,'scan-github-release.py'),...args],{env,input,stdio:['pipe','pipe','pipe'],timeout:1800000});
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
  need(receipt.kind === 'aglit-github-release-v1' && receipt.package === packageName && receipt.platform === platform && receipt.sourceCommit === source && receipt.version === version && JSON.stringify(receipt.assets.map(a => a.name)) === JSON.stringify(assetNames(version, platform, packageName)), 'closed-inspection-receipt');
  return receipt;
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
function publication(release,receipt,draft=false,prerelease=false) {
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
function publishPlatformPointer(repo,receipt,directory) {
  failurePhase='platform-pointer';
  const {package:packageName,platform}=parseReceipt(receipt),tag=`updates-${platform}`,name=`github-release-${platform}.json`;
  const candidate=path.join(directory,name);
  need(immutableFile(candidate).size<=65536 && fs.readFileSync(candidate,'utf8')===JSON.stringify(receipt)+'\n','platform-pointer-receipt');
  // This runs only in the package-serialized promotion workflow, after public
  // version readback. The only mutable upload is this OS's closed receipt.
  const original=publishedAt(repo,receipt.version);need(original,'platform-pointer-original-unavailable');publication(original,receipt);
  const previous=platformPointer(repo,packageName,platform);
  if(previous){
    const comparison=pointerVersionCompare(previous.receipt.version,receipt.version);
    if(comparison===0)need(JSON.stringify(previous.receipt)===JSON.stringify(receipt),'platform-pointer-version-conflict');
    if(comparison>=0)receipt=previous.receipt; // Resume the desired version; never downgrade it.
    if(!previous.release.draft && JSON.stringify(previous.assetReceipt)===JSON.stringify(receipt))return;
    const current=releaseAt(repo,tag);
    need(current?.body===previous.release.body && candidateSnapshot(current)===candidateSnapshot(previous.release),'platform-pointer-changed');
  }
  const bytes=JSON.stringify(receipt)+'\n';
  const file=path.join(fs.mkdtempSync(path.join(directory,'platform-pointer-')),name);
  fs.writeFileSync(file,bytes,{flag:'wx',mode:0o400});
  if(previous){
    gh(['release','edit',tag,'--repo',repo,'--notes-file',file,'--latest=false']);
  }else{
    gh(['release','create',tag,'--repo',repo,'--draft','--latest=false','--title',`${packageName} ${platform} update pointer`,'--notes-file',file]);
  }
  const planned=platformPointer(repo,packageName,platform);
  need(planned && JSON.stringify(planned.receipt)===JSON.stringify(receipt),'platform-pointer-integrity');
  if(JSON.stringify(planned.assetReceipt)!==JSON.stringify(receipt))gh(['release','upload',tag,file,'--repo',repo,...(planned.assetReceipt?['--clobber']:[])],{timeout:120000});
  const uploaded=platformPointer(repo,packageName,platform);
  need(uploaded && JSON.stringify(uploaded.receipt)===JSON.stringify(receipt) && JSON.stringify(uploaded.assetReceipt)===JSON.stringify(receipt),'platform-pointer-integrity');
  gh(['release','edit',tag,'--repo',repo,'--draft=false','--latest=false']);
  const published=platformPointer(repo,packageName,platform);
  need(published && !published.release.draft && JSON.stringify(published.receipt)===JSON.stringify(receipt) && JSON.stringify(published.assetReceipt)===JSON.stringify(receipt),'platform-pointer-integrity');
}
async function waitForPublication(candidate,receipt,{read=api,delay=ms=>new Promise(resolve=>setTimeout(resolve,ms)),now=Date.now}={}) {
  const deadline=now()+75*60*1000;
  const title=`${receipt.package} ${receipt.platform} ${candidate}`;
  const channel=candidateChannel(candidate,receipt.package,receipt.platform);
  for(;;){
    const result=read(`repos/${SOURCE_REPO}/actions/workflows/package-github-release.yml/runs?event=workflow_dispatch&per_page=100`,true);
    const runs=result.workflow_runs?.filter(run=>run.display_title===title && run.head_branch==='master' && run.event==='workflow_dispatch');
    need(Array.isArray(runs)&&runs.length<=1,'release-workflow-unverifiable');
    if(runs.length && runs[0].status==='completed'){
      need(runs[0].conclusion==='success','release-workflow-failed');
      return publication(read(`repos/${repository(receipt.package,receipt.platform,channel)}/releases/tags/${releaseTag(receipt.package,receipt.version)}`),receipt);
    }
    need(now()<deadline,'release-workflow-timeout');
    await delay(15000);
  }
}
function parse(argv) {
  const packageName = argv.shift(), options = {};
  need(['desktop-app','host-app'].includes(packageName), 'package');
  while (argv.length) {
    const key = argv.shift();
    need(['--platform','--release-dir','--source','--version','--candidate','--mode','--windows-signing-policy','--channel'].includes(key) && !Object.hasOwn(options,key), 'option');
    const value = argv.shift();need(value && !value.startsWith('--'), 'option-value');options[key] = value;
  }
  const platform = options['--platform'];repository(packageName,platform);
  releaseChannel(options['--channel']);
  windowsSigningPolicy(packageName,platform,options['--windows-signing-policy']);
  return {packageName, platform, options};
}
async function stage(packageName, platform, options, wait=false) {
  const policy = windowsSigningPolicy(packageName,platform,options['--windows-signing-policy']);
  const source = options['--source'] ?? command('git',['rev-parse','HEAD']).trim();
  need(!command('git',['status','--porcelain','--untracked-files=no']).trim(), 'clean-source-required');
  const manifest = parseJson(command('git',['show',`${source}:packages/${packageName}/package.json`]),'json-manifest');
  const version = options['--version'] ?? manifest.version;
  sourceAdmission(packageName,version,source);
  const channel = releaseChannel(options['--channel']);
  const repo = repository(packageName,platform,channel);publicRepository(repo);
  const directory = options['--release-dir'] ?? require('./build-github-package.cjs').build(packageName,platform,policy);
  failurePhase='staging';
  need(typeof directory === 'string' && path.isAbsolute(directory) && fs.realpathSync(directory) === directory, 'absolute-release-directory-required');
  // A matching published version needs inspection, never another staging copy.
  const alreadyPublished = publishedAt(repo,version);
  if(alreadyPublished?.assets?.some(asset=>asset.name===`github-release-${platform}.json`)) {
    const receipt = inspect(directory,packageName,platform,version,source,policy); await assertAssets(directory,receipt);
    console.log(JSON.stringify({...publication(alreadyPublished,receipt),repository:repo,reused:true})); return;
  }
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
  const existing=publishedAt(repo,version);
  if(existing?.assets?.some(asset=>asset.name===`github-release-${platform}.json`)){
    const published = publication(existing,receipt); const storage = await staging.complete(published);
    console.error('Publication staging: '+JSON.stringify(storage));
    console.log(JSON.stringify({...published,repository:repo,reused:true}));return;
  }
  // Every byte is inspected before the first GitHub write, including draft assets.
  const candidate = `${channel==='canary'?'canary-':''}candidate-${packageName}-${platform}-${crypto.randomUUID()}`;
  need(api(`repos/${SOURCE_REPO}`).private === true,'private-candidate-repository-required');
  gh(['release','create',candidate,'--repo',SOURCE_REPO,'--draft','--title',`${packageName} verified candidate${policy==='unsigned-user-accepted'?' (unsigned Windows)':''}`,'--notes','Private installer candidate awaiting the independent release workflow.']);
  for (const name of releaseAssetNames(version,platform,packageName)) {
    await assertAssets(stageRoot,receipt);
    timing.measureSync('upload',()=>gh(['release','upload',candidate,path.join(stageRoot,name),'--repo',SOURCE_REPO],{timeout:1800000}));
  }
  const candidateDraft = releaseAt(SOURCE_REPO,candidate);
  need(candidateDraft?.assets?.length === releaseAssetNames(version,platform,packageName).length,'candidate-inventory');
  publication(candidateDraft,receipt,true);
  // Contents-read workflow tokens can fetch a published PRIVATE prerelease;
  // draft visibility requires push authority. This never makes the bytes public.
  gh(['release','edit',candidate,'--repo',SOURCE_REPO,'--draft=false','--prerelease','--latest=false']);
  publication(releaseAt(SOURCE_REPO,candidate),receipt,false,true);
  gh(['workflow','run','package-github-release.yml','--repo',SOURCE_REPO,'--ref','master','-f',`package=${packageName}`,'-f',`platform=${platform}`,'-f',`candidate=${candidate}`,'-f',`source=${source}`,'-f',`version=${version}`,'-f',`windows_signing_policy=${policy}`]);
  const timings=timing.summarize(timingFile);fs.writeFileSync(path.join(workspace,'timing-summary.json'),JSON.stringify({package:packageName,platform,sourceCommit:source,timings},null,2)+'\n',{flag:'wx',mode:0o600});
  staging.pending();
  if(wait){
    console.error(`Awaiting public ${packageName} ${platform} release ${candidate}.`);
    const published=await waitForPublication(candidate,receipt);
    console.error('Publication staging: '+JSON.stringify(await staging.complete(published)));
    console.log(JSON.stringify({...published,candidate,repository:repo,workflowDispatched:true,timings}));
  }else console.log(JSON.stringify({package:packageName,platform,version,candidate,repository:repo,workflowDispatched:true,published:false,timings}));
  } catch(error) { staging.attention(); throw error; }
  finally { publicationStage = previousStage; }
}
async function promote(packageName, platform, options) {
  const policy = windowsSigningPolicy(packageName,platform,options['--windows-signing-policy']);
  const source = options['--source'], version = options['--version'], candidate = options['--candidate'];
  const channel = candidateChannel(candidate,packageName,platform);
  need(options['--channel']===undefined || releaseChannel(options['--channel'])===channel,'candidate-channel');
  sourceAdmission(packageName,version,source);
  const repo = repository(packageName,platform,channel);publicRepository(repo);
  // Only a new public platform needs early freshness. Verification and recovery
  // of an existing platform retain their full inspection and canonical checks.
  if(options['--mode']==='publish'){
    const existing=publishedAt(repo,version);
    if(!Array.isArray(existing?.assets)||!existing.assets.some(asset=>asset?.name===`github-release-${platform}.json`))latestSourceAdmission(packageName,platform,source);
  }
  failurePhase='candidate-read';
  let candidateRepo = SOURCE_REPO;
  let privateCandidate = true;
  let release = releaseAt(candidateRepo,candidate,true);
  // Legacy manually staged public candidates remain usable only after an explicit
  // private-source 404. Permission/network failures never select another authority.
  if (release === null) {
    candidateRepo = repo;privateCandidate = false;
    release = releaseAt(candidateRepo,candidate);
  }
  need(release,'candidate-unavailable');
  const updateName = platform === 'mac' ? 'latest-mac.yml' : 'latest.yml';
  const names = releaseAssetNames(version,platform,packageName);
  need(release.draft === !privateCandidate && release.prerelease === privateCandidate && Array.isArray(release.assets) && JSON.stringify(release.assets.map(a=>a.name).sort()) === JSON.stringify([...names].sort()), 'candidate-inventory');
  const snapshot = candidateSnapshot(release);
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(),'aglit-github-release-'));
  try {
    failurePhase='candidate-download';
    for (const name of names) gh(['release','download',candidate,'--repo',candidateRepo,'--pattern',name,'--dir',temporary],{...(privateCandidate?sourceReadOptions():{}),timeout:1800000});
    failurePhase='candidate-metadata';
    need(immutableFile(path.join(temporary,`github-release-${platform}.json`)).size <= 65536 && immutableFile(path.join(temporary,updateName)).size <= 16384, 'bounded-release-metadata');
    const receipt = inspect(temporary,packageName,platform,version,source,policy);
    need(fs.readFileSync(path.join(temporary,`github-release-${platform}.json`),'utf8') === JSON.stringify(receipt)+'\n', 'candidate-receipt');
    need(fs.readFileSync(path.join(temporary,updateName),'utf8') === updater(receipt), 'updater-integrity');
    await assertAssets(temporary,receipt);
    // Refuse changed/replaced remote assets and never clobber an existing version.
    const current = releaseAt(candidateRepo,candidate,privateCandidate);
    need(current && candidateSnapshot(current) === snapshot, 'candidate-changed');
    const final = publishedAt(repo,version);
    let previous;
    if (final !== null) {
      if(final.assets?.some(asset=>asset.name===`github-release-${platform}.json`)){
        const result=publication(final,receipt);
        if(options['--mode']==='verify'){console.log('Verified exact previously published platform.');return;}
        need(options['--mode']==='publish','mode');publishPlatformPointer(repo,receipt,temporary);console.log(JSON.stringify({...result,reused:true}));return;
      }
      previous = parseJson(gh(['release','view',releaseTag(packageName,version),'--repo',repo,'--json','databaseId,isDraft,isPrerelease,assets']),'json-release');
      const otherNames = releaseAssetNames(version,platform==='mac'?'win':'mac',packageName);
      need(!previous.isDraft && !previous.isPrerelease && JSON.stringify(previous.assets.map(a=>a.name).sort()) === JSON.stringify(otherNames.sort()), 'version-platform-already-exists-or-incomplete');
    }
    if (options['--mode'] === 'verify') { console.log('Verified installer, ZIP, privacy, source and updater.');return; }
    need(options['--mode'] === 'publish','mode');
    // A queued workflow may have spent minutes inspecting bytes. Admit freshness
    // immediately before its first public write, then finish this one serialized
    // platform activation without revoking an in-flight append/promotion.
    latestSourceAdmission(packageName,platform,source);
    failurePhase='publication';
    const unsignedLabel = policy === 'unsigned-user-accepted' ? ' (unsigned Windows)' : '';
    if (previous) {
      // Package-wide workflow concurrency serializes the two OS publishers.
      // Upload the receipt last; readers cannot select an incomplete platform.
      const unchanged = parseJson(gh(['release','view',releaseTag(packageName,version),'--repo',repo,'--json','databaseId,isDraft,isPrerelease,assets']),'json-release');
      need(JSON.stringify(unchanged) === JSON.stringify(previous), 'existing-version-changed');
      for (const name of names) {
        await assertAssets(temporary,receipt);
        gh(['release','upload',releaseTag(packageName,version),path.join(temporary,name),'--repo',repo],{timeout:1800000});
      }
    } else {
      const tag = releaseTag(packageName,version);
      gh(['release','create',tag,'--repo',repo,'--draft','--title',`${packageName} v${version}${unsignedLabel}`,'--notes',`${packageName} installers and updater assets. Platform receipts record source and signing policy.`]);
      for (const name of names) {
        await assertAssets(temporary,receipt);
        gh(['release','upload',tag,path.join(temporary,name),'--repo',repo],{timeout:1800000});
      }
      const draft = releaseAt(repo,tag);
      need(draft.assets?.length === names.length,'publication-unverified');
      publication(draft,receipt,true);
      gh(['release','edit',tag,'--repo',repo,'--draft=false','--latest=true']);
    }
    const published=publication(api(`repos/${repo}/releases/tags/${releaseTag(packageName,version)}`),receipt);
    publishPlatformPointer(repo,receipt,temporary);
    console.log(JSON.stringify(published));
  } finally { fs.rmSync(temporary,{recursive:true,force:true}); }
}
async function main(argv) {
  const {packageName,platform,options} = parse(argv);
  const mode = options['--mode'] ?? 'stage';
  if (mode === 'stage' || mode === 'deploy') await stage(packageName,platform,options,mode === 'deploy');
  else if (['verify','publish'].includes(mode)) await promote(packageName,platform,options);
  else throw Error('mode');
}
function reportFailure(error) {
  process.exitCode=1;
  try { console.error('Package release failure: '+JSON.stringify(failureSummary(error))); } catch {}
  try { const category=/^[a-z-]{1,64}$/.test(error?.message??'')?error.message:null;if(category)console.error('Release check: '+category); } catch {}
  try { console.error('GitHub package release stopped. No unchecked assets may be uploaded or promoted; preserve the candidate and inspect the private build result.'); } catch {}
}
if(require.main===module) main(process.argv.slice(2)).catch(reportFailure);
module.exports={releaseChannel,candidateChannel,repository,releaseTag,assetNames,updater,parse,inspect,publication,waitForPublication};
