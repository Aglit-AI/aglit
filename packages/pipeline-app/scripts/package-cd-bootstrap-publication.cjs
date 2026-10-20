'use strict';
// One explicitly authorized bootstrap through the package's existing build and
// deploy commands. A complete receipt proves the new publication only; it never
// proves that an older native command closed or that its upload failed.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { resolveCloudflareDeployToken } = require('../../../scripts/deploy/cloudflare-deploy-auth.cjs');
const accountId = '8ccd8a0c0c37fbe50594937c55680004';
const bindings = [
  ['wrangler.toml', 'aglit-public-api', 'public-api/public-api-worker.js'],
  ['wrangler-notification.toml', 'aglit-notification-capabilities', 'notification/notification-capability-worker.js'],
  ['wrangler-subdomain-proxy.toml', 'aglit-subdomain-proxy', 'subdomain/subdomain-proxy-worker.js'],
  ['wrangler-third-party-api.toml', 'aglit-3p-api', 'third-party-api/third-party-api-worker.js'],
];
const adapterSha256 = '555934f64210d2b26441573645940af1fbef998db30f5958f9e77be0069812e1';
const sha = /^[a-f0-9]{40}$/;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const fail = () => { throw Error('Bootstrap publication is incomplete or its protected binding changed'); };
const stamp = stat => [stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs, stat.mode, stat.uid, stat.nlink].join(':');
const ordered = value => Array.isArray(value) ? value.map(ordered) : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map(key => [key, ordered(value[key])])) : value;
const equal = (a, b) => JSON.stringify(ordered(a)) === JSON.stringify(ordered(b));
const fingerprint = value => hash(JSON.stringify([value.targetId, value.sourceCommit, value.stage, value.failedAt]));
function closed(value, keys) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== keys.length || Object.keys(value).some(key => !keys.includes(key))) fail();
}
function absolute(file) {
  if (typeof file !== 'string' || !path.isAbsolute(file) || path.normalize(file) !== file || /[\u0000-\u001f]/.test(file)) fail();
  return file;
}
function read(file, maximum, privateFile = false) {
  absolute(file);
  const before = fs.lstatSync(file);
  if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1 || before.size < 1 || before.size > maximum ||
      fs.realpathSync(file) !== file || privateFile && (process.platform === 'win32' || before.uid !== process.getuid() || (before.mode & 0o077))) fail();
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const bytes = fs.readFileSync(fd);
    if (bytes.length !== before.size || stamp(fs.fstatSync(fd)) !== stamp(before) || stamp(fs.lstatSync(file)) !== stamp(before)) fail();
    return bytes;
  } finally { fs.closeSync(fd); }
}
function privateParent(file) {
  absolute(file);
  const parent = path.dirname(file), stat = fs.lstatSync(parent);
  if (process.platform !== 'darwin' || !stat.isDirectory() || stat.isSymbolicLink() || fs.realpathSync(parent) !== parent || stat.uid !== process.getuid() || (stat.mode & 0o077)) fail();
}
function writeNew(file, value) {
  privateParent(file);
  const fd = fs.openSync(file, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
  try { fs.writeFileSync(fd, JSON.stringify(value) + '\n'); fs.fsyncSync(fd); }
  finally { fs.closeSync(fd); }
  const parent = fs.openSync(path.dirname(file),fs.constants.O_RDONLY);
  try { fs.fsyncSync(parent); } finally { fs.closeSync(parent); }
}
function failure(value) {
  closed(value, ['targetId', 'sourceCommit', 'stage', 'failedAt', 'failureFingerprint']);
  if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(value.targetId) || !sha.test(value.sourceCommit) || value.stage !== 'default' ||
      typeof value.failedAt !== 'string' || !Number.isFinite(Date.parse(value.failedAt)) || new Date(value.failedAt).toISOString() !== value.failedAt ||
      Date.parse(value.failedAt) > Date.now() || value.failureFingerprint !== fingerprint(value)) fail();
  return value;
}
function request(value) {
  closed(value, ['directory', 'sourceCommit', 'failedAttempt', 'receiptPath']);
  absolute(value.directory); absolute(value.receiptPath); failure(value.failedAttempt);
  if (!sha.test(value.sourceCommit) || value.sourceCommit === value.failedAttempt.sourceCommit) fail();
  privateParent(value.receiptPath);
  return value;
}
function git(directory, args) {
  return execFileSync('git', ['--no-optional-locks', ...args], {cwd:directory,encoding:'buffer',stdio:['ignore','pipe','pipe'],timeout:10000,maxBuffer:2*1024*1024});
}
function authored(directory, sourceCommit, relative) {
  const bytes = read(path.join(directory, relative), 2*1024*1024);
  if (!git(directory, ['show', sourceCommit + ':' + relative]).equals(bytes)) fail();
  return bytes;
}
function configuredAccount(directory) {
  if (process.env.CLOUDFLARE_ACCOUNT_ID) return process.env.CLOUDFLARE_ACCOUNT_ID;
  for (const name of ['.env.production','.env.local']) {
    const file = path.join(directory,'packages/public-api',name);
    if (!fs.existsSync(file)) continue;
    for (const line of read(file,262144).toString('utf8').split(/\r?\n/)) {
      const match = /^CLOUDFLARE_ACCOUNT_ID\s*=(.*)$/.exec(line.trim());
      if (match) return match[1].trim().replace(/^['"]|['"]$/g,'');
    }
    return undefined;
  }
}
function source(value, built) {
  const {directory, sourceCommit, failedAttempt} = value;
  if (fs.realpathSync(directory) !== directory || git(directory, ['rev-parse','--show-toplevel']).toString().trim() !== directory ||
      git(directory, ['rev-parse','HEAD']).toString().trim() !== sourceCommit || git(directory, ['status','--porcelain','--untracked-files=normal']).length) fail();
  git(directory, ['merge-base','--is-ancestor',failedAttempt.sourceCommit,sourceCommit]);
  const adapter = authored(directory, sourceCommit, 'packages/public-api/infra/scripts/deploy-hybrid.js');
  const manifest = JSON.parse(authored(directory, sourceCommit, 'packages/public-api/package.json'));
  if (hash(adapter) !== adapterSha256 || manifest.name !== '@aglit-ai/public-api' ||
      manifest.scripts?.deploy !== 'pnpm run security-scan && node infra/scripts/deploy-hybrid.js' ||
      manifest.scripts.predeploy !== undefined || manifest.scripts.postdeploy !== undefined ||
      typeof manifest.scripts.build !== 'string' || !manifest.scripts.build.trim()) fail();
  const configured = configuredAccount(directory);
  if (configured && configured !== accountId) fail();
  const workers = bindings.map(([config, name, bundle]) => {
    const bytes = authored(directory, sourceCommit, 'packages/public-api/' + config), top = bytes.toString('utf8').split(/^\s*\[/m)[0];
    if (top.match(/^name\s*=\s*"([^"]+)"\s*(?:#.*)?$/m)?.[1] !== name || top.match(/^account_id\s*=\s*"([^"]+)"\s*(?:#.*)?$/m)?.[1] !== accountId) fail();
    const relative = 'packages/public-api/dist/bundle/' + bundle;
    return {config,name,accountId,configSha256:hash(bytes),bundle:relative,...(built ? {bundleSha256:hash(read(path.join(directory,relative),32*1024*1024))} : {})};
  });
  const uiAssets = [];
  if (built) {
    const root = path.join(directory,'packages/public-api/remote-access-dist');
    for (const entry of ['index.html','chat.html']) read(path.join(root,entry),2*1024*1024);
    const {snapshotRemoteUi} = require('../../public-api/infra/scripts/verify-remote-ui.cjs');
    for (const item of snapshotRemoteUi(root).sort((a,b)=>a.asset.localeCompare(b.asset))) {
      if (!/^assets\/[A-Za-z0-9_.-]+\.(?:js|css)$/.test(item.asset) || hash(read(path.join(root,item.asset),32*1024*1024)) !== item.sha256) fail();
      uiAssets.push(item);
    }
  }
  return {workers,uiAssets,adapterSha256:hash(adapter),manifestSha256:hash(authored(directory,sourceCommit,'packages/public-api/package.json'))};
}
async function bytes(response, maximum) {
  if (!response.ok || !response.body) fail();
  const reader = response.body.getReader(), chunks = []; let size = 0;
  try {
    for (;;) { const part = await reader.read(); if (part.done) break; size += part.value.length; if (size > maximum) fail(); chunks.push(Buffer.from(part.value)); }
  } finally { await reader.cancel().catch(() => {}); }
  return Buffer.concat(chunks);
}
async function provider(name, suffix, token) {
  const response = await fetch('https://api.cloudflare.com/client/v4/accounts/' + accountId + '/workers/scripts/' + name + suffix,
    {method:'GET',headers:{Authorization:'Bearer '+token,Accept:'application/json'},redirect:'error',cache:'no-store',signal:AbortSignal.timeout(12000)});
  const serverTime = Date.parse(response.headers.get('date') || '');
  if (!Number.isFinite(serverTime) || Math.abs(Date.now()-serverTime)>120000) { await response.body?.cancel(); fail(); }
  return response;
}
async function jsonProvider(name, suffix, token) {
  const value = JSON.parse((await bytes(await provider(name,suffix,token),2*1024*1024)).toString('utf8'));
  if (value.success !== true || !Array.isArray(value.errors) || value.errors.length || !value.result) fail();
  return value.result;
}
async function active(worker, token) {
  const result = await jsonProvider(worker.name,'/deployments',token), deployment = result.deployments?.[0];
  if (!uuid.test(deployment?.id || '') || deployment.strategy !== 'percentage' || !Number.isFinite(Date.parse(deployment.created_on)) ||
      Date.parse(deployment.created_on) > Date.now()+120000 ||
      !Array.isArray(deployment.versions) || deployment.versions.length !== 1 || deployment.versions[0].percentage !== 100 || !uuid.test(deployment.versions[0].version_id || '')) fail();
  const versionId = deployment.versions[0].version_id;
  const version = await jsonProvider(worker.name,'/versions/'+versionId,token);
  if (version.id !== versionId || typeof version.resources?.script?.etag !== 'string' || !version.resources.script.etag || !Number.isFinite(Date.parse(version.metadata?.created_on)) || Date.parse(version.metadata.created_on)>Date.now()+120000) fail();
  return {name:worker.name,deploymentId:deployment.id,createdAt:deployment.created_on,versionId,versionCreatedAt:version.metadata.created_on,
    scriptEtag:version.resources.script.etag,resourcesSha256:hash(JSON.stringify(ordered(version.resources)))};
}
async function verifyContent(worker, token, version) {
  // Cloudflare's content API is current-script content. Surround every read
  // with exact active-version observations; reject multi-module ambiguity.
  // https://developers.cloudflare.com/api/resources/workers/subresources/scripts/subresources/content/methods/get/
  const response = await provider(worker.name,'/content/v2',token), type = response.headers.get('content-type') || '';
  const etag = value => typeof value === 'string' ? value.replace(/^W\//,'').replace(/^"|"$/g,'') : '';
  const contentEtag = etag(response.headers.get('etag'));
  const body = await bytes(response,32*1024*1024); let content = body;
  if (/^multipart\/form-data\s*;/i.test(type)) {
    const form = await new Response(body,{headers:{'content-type':type}}).formData(), parts = [...form.values()];
    if (parts.length !== 1 || typeof parts[0] === 'string' || parts[0].size > 32*1024*1024) fail();
    content = Buffer.from(await parts[0].arrayBuffer());
  } else if (!/^(?:application|text)\/(?:javascript|ecmascript)(?:\+module)?(?:\s*;|$)/i.test(type)) fail();
  const contentSha256 = hash(content), versionEtag = etag(version.scriptEtag);
  // /content/v2 has no version selector. Bind its bytes to the active version's
  // documented hashed-script ETag, rather than trusting an uploaded latest body.
  if (contentSha256 !== worker.bundleSha256 || !versionEtag || (versionEtag !== contentSha256 && contentEtag !== versionEtag)) fail();
}
async function verifyAssets(snapshot) {
  const {verifyRemoteUi} = require('../../public-api/infra/scripts/verify-remote-ui.cjs');
  await verifyRemoteUi(snapshot.uiAssets,{read:async url=>{
    if (!/^https:\/\/console\.aglit\.ai\/remote-access\/assets\/[A-Za-z0-9_.-]+\.(?:js|css)$/.test(url)) fail();
    const response = await fetch(url,{redirect:'error',cache:'no-store',signal:AbortSignal.timeout(20000)});
    if (response.status !== 200) { await response.body?.cancel(); fail(); }
    return bytes(response,32*1024*1024);
  }});
}
function token() {
  return resolveCloudflareDeployToken({execute:(command,args,options)=>execFileSync(command,args,{...options,timeout:3000})});
}
async function inspectPublication(snapshot, credential, before, startedAt, completedAt, deployedVersions) {
  const observed = [];
  for (const worker of snapshot.workers) {
    const first = await active(worker,credential);
    if (first.versionId !== deployedVersions.find(item=>item.name===worker.name)?.versionId ||
        Date.parse(first.createdAt) > completedAt+120000 || Date.parse(first.versionCreatedAt) > completedAt+120000) fail();
    if (before && (first.deploymentId === before.find(item=>item.name===worker.name)?.deploymentId || Date.parse(first.createdAt) < startedAt-120000 || Date.parse(first.versionCreatedAt) < startedAt-120000)) fail();
    await verifyContent(worker,credential,first);
    if (!equal(first,await active(worker,credential))) fail();
    observed.push(first);
  }
  await verifyAssets(snapshot);
  for (const worker of snapshot.workers) if (!equal(observed.find(item=>item.name===worker.name),await active(worker,credential))) fail();
  return observed;
}
function deployedVersions(logPath) {
  const text = read(logPath,32*1024*1024,true).toString('utf8').replace(/\x1b\[[0-?]*[ -/]*[@-~]/g,'');
  const lines = text.split(/\r?\n/).filter(line=>line.includes('Current Version ID:'));
  if (lines.length !== bindings.length) fail();
  const versions = lines.map((line,index)=>{
    const match = /^\s*Current Version ID:\s*([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})\s*$/i.exec(line);
    if (!match) fail();
    return {name:bindings[index][1],versionId:match[1]};
  });
  if (new Set(versions.map(value=>value.versionId)).size !== bindings.length) fail();
  return versions;
}
async function command(directory, name, sourceCommit, receiptPath, logPath) {
  const manager = require('../../../scripts/deploy/native-package-manager.cjs').nativePackageManager('pnpm');
  const storage = require('./package-cd-storage.cjs');
  let fd;
  if (logPath) {
    privateParent(logPath);
    fd = fs.openSync(logPath,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_NOFOLLOW,0o600);
  }
  try {
    await storage.run(manager.executable,[...manager.args,'--dir','packages/public-api','run',name],
      {cwd:directory,stdio:fd===undefined?'inherit':['ignore',fd,fd],shell:false,env:{...process.env,AGLIT_PACKAGE_CD_SOURCE_COMMIT:sourceCommit}},
      storage.configuration(directory,path.dirname(receiptPath)));
  } finally {
    if (fd!==undefined) { try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); } }
  }
}
/** Explicit mutation entrypoint. Never retry or resume an existing intent. */
async function runBootstrapPublication(input) {
  const value = request(input), {directory,sourceCommit,receiptPath} = value;
  if (['','.intent','.commands','.deploy.log'].some(suffix=>fs.existsSync(receiptPath+suffix))) fail();
  const initial = source(value,false), startedAt = Date.now(), host = os.hostname(), ownerUid = process.getuid();
  writeNew(receiptPath+'.intent',{kind:'aglit-package-bootstrap-intent-v1',...value,startedAt,host,ownerUid});
  await command(directory,'build',sourceCommit,receiptPath);
  const snapshot = source(value,true);
  if (!equal(snapshot.workers.map(({bundleSha256,...worker})=>worker),initial.workers) || snapshot.adapterSha256 !== initial.adapterSha256 || snapshot.manifestSha256 !== initial.manifestSha256) fail();
  const credential = token(), before = [];
  for (const worker of snapshot.workers) before.push(await active(worker,credential));
  const deployStartedAt = Date.now();
  await command(directory,'deploy',sourceCommit,receiptPath,receiptPath+'.deploy.log');
  const commandsCompletedAt = Date.now(), uploaded = deployedVersions(receiptPath+'.deploy.log');
  if (!equal(source(value,true),snapshot)) fail();
  writeNew(receiptPath+'.commands',{kind:'aglit-package-bootstrap-commands-v1',...value,startedAt,deployStartedAt,commandsCompletedAt,host,ownerUid,snapshot,before,
    canonicalBuildCompleted:true,canonicalDeployCompleted:true,intentSha256:hash(read(receiptPath+'.intent',2*1024*1024,true)),
    deployedVersions:uploaded,deployLogSha256:hash(read(receiptPath+'.deploy.log',32*1024*1024,true))});
  return completeBootstrapPublication(value);
}
function completedCommands(value) {
  const commandBytes = read(value.receiptPath+'.commands',2*1024*1024,true), proof = JSON.parse(commandBytes);
  closed(proof,['kind','directory','sourceCommit','failedAttempt','receiptPath','startedAt','deployStartedAt','commandsCompletedAt','host','ownerUid','snapshot','before','canonicalBuildCompleted','canonicalDeployCompleted','intentSha256','deployedVersions','deployLogSha256']);
  const intentBytes = read(value.receiptPath+'.intent',2*1024*1024,true), intent = JSON.parse(intentBytes);
  closed(intent,['kind','directory','sourceCommit','failedAttempt','receiptPath','startedAt','host','ownerUid']);
  const {kind:_kind,...scope} = intent;
  if (proof.kind !== 'aglit-package-bootstrap-commands-v1' || proof.canonicalBuildCompleted !== true || proof.canonicalDeployCompleted !== true ||
      intent.kind !== 'aglit-package-bootstrap-intent-v1' || !equal(scope,{...value,startedAt:proof.startedAt,host:proof.host,ownerUid:proof.ownerUid}) ||
      proof.intentSha256 !== hash(intentBytes) || proof.host !== os.hostname() || proof.ownerUid !== process.getuid() || !equal(proof.failedAttempt,value.failedAttempt) ||
      proof.deployLogSha256 !== hash(read(value.receiptPath+'.deploy.log',32*1024*1024,true)) || !equal(proof.deployedVersions,deployedVersions(value.receiptPath+'.deploy.log')) ||
      proof.directory !== value.directory || proof.sourceCommit !== value.sourceCommit || proof.receiptPath !== value.receiptPath ||
      ![proof.startedAt,proof.deployStartedAt,proof.commandsCompletedAt].every(Number.isSafeInteger) || proof.startedAt < Date.parse(value.failedAttempt.failedAt) ||
      proof.deployStartedAt < proof.startedAt || proof.commandsCompletedAt < proof.deployStartedAt || proof.commandsCompletedAt > Date.now() ||
      !equal(source(value,true),proof.snapshot) || !Array.isArray(proof.before) || proof.before.length !== 4) fail();
  return {proof,commandBytes};
}
/** After transient observation failure, finish only the retained successful
 * command checkpoint. This entrypoint never builds or publishes anything. */
async function completeBootstrapPublication(input) {
  const value = request(input), {proof,commandBytes} = completedCommands(value);
  const after = await inspectPublication(proof.snapshot,token(),proof.before,proof.deployStartedAt,proof.commandsCompletedAt,proof.deployedVersions);
  if (!read(value.receiptPath+'.commands',2*1024*1024,true).equals(commandBytes)) fail();
  const {kind:_kind,...binding} = proof;
  const receipt = {kind:'aglit-package-bootstrap-publication-v1',...binding,after,verifiedAt:Date.now(),commandsSha256:hash(commandBytes)};
  writeNew(value.receiptPath,receipt);
  return {receiptPath:value.receiptPath,receiptSha256:hash(read(value.receiptPath,2*1024*1024,true)),sourceCommit:value.sourceCommit};
}
/** Read-only. Exact newer publication evidence does not grant native closure. */
async function verifyBootstrapPublication(input) {
  const value = request(input), receiptBytes = read(value.receiptPath,2*1024*1024,true), receipt = JSON.parse(receiptBytes);
  closed(receipt,['kind','directory','sourceCommit','failedAttempt','receiptPath','startedAt','deployStartedAt','commandsCompletedAt','verifiedAt','host','ownerUid','snapshot','before','after','canonicalBuildCompleted','canonicalDeployCompleted','intentSha256','commandsSha256','deployedVersions','deployLogSha256']);
  const {proof,commandBytes} = completedCommands(value), {kind:_kind,...binding} = proof;
  const {kind:_receiptKind,after:_after,verifiedAt:_verifiedAt,commandsSha256:_commandsSha256,...receiptBinding} = receipt;
  if (receipt.kind !== 'aglit-package-bootstrap-publication-v1' || !equal(receiptBinding,binding) || receipt.commandsSha256 !== hash(commandBytes) ||
      !Number.isSafeInteger(receipt.verifiedAt) || receipt.verifiedAt < proof.commandsCompletedAt || receipt.verifiedAt > Date.now() ||
      !Array.isArray(receipt.after) || receipt.after.length !== 4) fail();
  const current = await inspectPublication(receipt.snapshot,token(),proof.before,proof.deployStartedAt,proof.commandsCompletedAt,proof.deployedVersions);
  if (!equal(current,receipt.after) || !read(value.receiptPath,2*1024*1024,true).equals(receiptBytes)) fail();
  return {kind:receipt.kind,outcome:'verified-newer-publication',sourceCommit:value.sourceCommit,failedAttempt:value.failedAttempt,
    receiptSha256:hash(receiptBytes),verifiedAt:Date.now(),nativeClosureEstablished:false};
}
module.exports = {runBootstrapPublication,completeBootstrapPublication,verifyBootstrapPublication};
if (require.main === module) {
  const args = process.argv.slice(2);
  if (args.length !== 2 || !['--publish-request','--complete-request','--verify-request'].includes(args[0])) {
    process.stderr.write('Use --publish-request, --complete-request or --verify-request with one private absolute JSON request.\n'); process.exitCode = 2;
  } else {
    Promise.resolve().then(()=>JSON.parse(read(absolute(args[1]),16384,true))).then(value=>args[0]==='--publish-request'?runBootstrapPublication(value):args[0]==='--complete-request'?completeBootstrapPublication(value):verifyBootstrapPublication(value))
      .then(value=>process.stdout.write(JSON.stringify(value)+'\n')).catch(()=>{process.stderr.write('Bootstrap publication is unconfirmed. Preserve the protected intent, source and original processes; do not replay.\n');process.exitCode=1;});
  }
}
