'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const {execFileSync} = require('node:child_process');
const publisherId = '7767c08c-ee13-44ac-b013-7a20d8f9511b';
const extensionId = 'bbobmchijgohbkajmidhccpdgmdfinno';
// The existing release service account, pinned without printing its address.
const clientEmailSha256 = 'ff2072793f7677010dde7e2c018c55e68bb3dd7bf36740856e8e4f945fa52b02';
const pinnedClientEmail = value => typeof value === 'string' &&
  crypto.createHash('sha256').update(value).digest('hex') === clientEmailSha256;
const credentialFile = () => path.join(os.homedir(), '.aglit-ai/pipelines/chrome-extension/credentials/service-account.json');
const digest = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
function readRunnerFile() {
  const file = credentialFile(), directory = path.dirname(file);
  for (const [p, directoryExpected] of [[directory, true], [file, false]]) {
    const s = fs.lstatSync(p);
    if (s.isSymbolicLink() || fs.realpathSync(p) !== p || s.uid !== process.getuid() ||
        (s.mode & 0o077) || (directoryExpected ? !s.isDirectory() : !s.isFile() || s.nlink !== 1 || s.size > 65536))
      throw Error('Private runner-owned Chrome credential required');
  }
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}
function readCredential() {
  const {readSecretJson} = require('../dev/deployer-secrets.cjs');
  let key;
  try {
    key = readSecretJson('aglit-chrome-webstore-service-account');
  } catch (error) {
    if (error.code !== 'DEPLOYER_SECRET_NOT_FOUND') throw error;
    key = readRunnerFile();
  }
  if (key.type !== 'service_account' || !pinnedClientEmail(key.client_email) || key.token_uri !== 'https://oauth2.googleapis.com/token' ||
      crypto.createPrivateKey(key.private_key).asymmetricKeyType !== 'rsa') throw Error('Pinned Chrome release service account required');
  return key;
}
// Authentication and item status can be requested again after a transport failure.
async function retryStoreLookup(send) {
  for (let attempt = 0; ; attempt++) {
    try { return await send(); }
    catch (error) {
      if (attempt >= 2 || !(error?.message === 'fetch failed' || error?.name === 'TimeoutError')) throw error;
      await new Promise(resolve => setTimeout(resolve, 1000 * (attempt + 1)));
    }
  }
}
async function authenticate(fetcher = fetch, key = readCredential()) {
  if (!pinnedClientEmail(key?.client_email)) throw Error('Pinned Chrome release service account required');
  const now = Math.floor(Date.now() / 1000);
  const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
  const unsigned = encode({alg:'RS256',typ:'JWT'}) + '.' + encode({iss:key.client_email,
    scope:'https://www.googleapis.com/auth/chromewebstore',aud:'https://oauth2.googleapis.com/token',iat:now,exp:now+900});
  const assertion = unsigned + '.' + crypto.sign('RSA-SHA256', Buffer.from(unsigned), key.private_key).toString('base64url');
  const response = await retryStoreLookup(() => fetcher('https://oauth2.googleapis.com/token', {method:'POST',
    body:new URLSearchParams({grant_type:'urn:ietf:params:oauth:grant-type:jwt-bearer',assertion}),signal:AbortSignal.timeout(30000)}));
  const result = await response.json();
  if (!response.ok || typeof result.access_token !== 'string') throw Error('Chrome service account authentication failed (HTTP '+response.status+')');
  return result.access_token;
}
async function verifyCredential(key, fetcher=fetch) {
  const token=await authenticate(fetcher,key);
  const response=await retryStoreLookup(() => fetcher('https://chromewebstore.googleapis.com/v2/publishers/'+publisherId+'/items/'+extensionId+':fetchStatus',
    {headers:{Authorization:'Bearer '+token},signal:AbortSignal.timeout(30000)}));
  if(!response.ok)throw Error('Pinned Store item access unavailable (HTTP '+response.status+')');
  return response.json();
}
function validateCandidate(file) {
  if (!path.isAbsolute(file)) throw Error('Exact absolute candidate path required');
  const c = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (c.extensionId !== extensionId || c.publisherId !== publisherId || !/^[a-f0-9]{40}$/.test(c.sourceCommit || '') ||
      !/^\d+(\.\d+){2,3}$/.test(c.version || '') || !Array.isArray(c.files) || c.files.length === 0 ||
      !path.isAbsolute(c.archive || '') || path.dirname(c.archive) !== path.dirname(file)) throw Error('Pinned source-bound candidate required');
  if (process.env.AGLIT_PIPELINE_SOURCE_COMMIT && (c.sourceState !== 'admitted' || c.sourceCommit !== process.env.AGLIT_PIPELINE_SOURCE_COMMIT))
    throw Error('Candidate differs from admitted Pipeline source');
  const bytes = fs.readFileSync(c.archive);
  if (digest(bytes) !== c.archiveSha256) throw Error('Candidate archive digest mismatch');
  const rows = [...c.files].sort((a,b)=>a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  if (digest(JSON.stringify(rows)) !== c.contentDigest) throw Error('Candidate content digest mismatch');
  const actualPaths = execFileSync('/usr/bin/unzip',['-Z1',c.archive],{encoding:'utf8',maxBuffer:16*1024*1024}).trim().split('\n');
  if (new Set(actualPaths).size !== actualPaths.length || actualPaths.length !== rows.length ||
      actualPaths.some(p=>!rows.some(r=>r.path===p))) throw Error('ZIP inventory differs from candidate');
  for (const row of rows) {
    if (!/^[A-Za-z0-9_./-]+$/.test(row.path) || row.path.startsWith('/') || row.path.split('/').includes('..')) throw Error('Unsafe ZIP entry');
    const b = execFileSync('/usr/bin/unzip',['-p',c.archive,row.path],{maxBuffer:64*1024*1024});
    if (b.length !== row.bytes || digest(b) !== row.sha256) throw Error('ZIP entry differs from candidate');
  }
  const manifest = JSON.parse(execFileSync('/usr/bin/unzip',['-p',c.archive,'manifest.json'],{encoding:'utf8'}));
  const derived = [...crypto.createHash('sha256').update(Buffer.from(manifest.key,'base64')).digest().subarray(0,16)]
    .map(b=>String.fromCharCode(97+(b>>4),97+(b&15))).join('');
  if (manifest.version !== c.version || derived !== extensionId) throw Error('ZIP version or public identity mismatch');
  return {candidate:c, bytes};
}
const versions = revision => (revision?.distributionChannels || []).map(c=>c.crxVersion);
const compareVersion = (a,b) => {const aa=a.split('.').map(Number),bb=b.split('.').map(Number);for(let i=0;i<4;i++){const d=(aa[i]||0)-(bb[i]||0);if(d)return Math.sign(d);}return 0;};
function decision(candidate, status, prior) {
  const published = versions(status.publishedItemRevisionStatus);
  const submitted = versions(status.submittedItemRevisionStatus);
  const seen = [...published,...submitted];
  if (seen.some(v=>compareVersion(v,candidate.version)>0)) throw Error('Store has a newer version; candidate is superseded');
  if (submitted.includes(candidate.version) && !published.includes(candidate.version) && status.submittedItemRevisionStatus?.state === 'CANCELLED')
    throw Error('This Store version was cancelled; reconcile the matching delivery before retrying');
  if (seen.includes(candidate.version)) {
    if (!prior || prior.archiveSha256 !== candidate.archiveSha256 || prior.contentDigest !== candidate.contentDigest)
      throw Error('Occupied Store version has no matching delivery receipt; inspect before retrying');
    return published.includes(candidate.version) ? 'published' : 'pending';
  }
  if (status.submittedItemRevisionStatus?.state && !['NOT_SUBMITTED','CANCELLED'].includes(status.submittedItemRevisionStatus.state))
    throw Error('Another Store submission is active; preserve it and retry after it closes');
  return 'upload';
}
async function release(file, {fetcher=fetch, token, cache, wait=ms=>new Promise(r=>setTimeout(r,ms))}={}) {
  const {candidate:c,bytes} = validateCandidate(file);
  token ||= await authenticate(fetcher);
  const root = cache || process.env.AGLIT_PIPELINE_CACHE_DIRECTORY || path.join(os.homedir(),'.aglit-ai/pipelines/chrome-extension');
  const delivery = path.join(root,'delivery'); fs.mkdirSync(delivery,{recursive:true,mode:0o700});
  const receiptFile = path.join(delivery,c.version+'.json');
  let prior; try {prior=JSON.parse(fs.readFileSync(receiptFile,'utf8'));} catch(e){if(e.code!=='ENOENT')throw e;}
  const base='https://chromewebstore.googleapis.com/v2/publishers/'+publisherId+'/items/'+extensionId;
  const receipt = {kind:'aglit-chrome-webstore-delivery-v1',sourceCommit:c.sourceCommit,version:c.version,
    contentDigest:c.contentDigest,archiveSha256:c.archiveSha256,publisherId,extensionId,
    publishType:'DEFAULT_PUBLISH',skipReview:false,blockOnWarnings:true};
  const save = fields => {Object.assign(receipt,fields,{observedAt:new Date().toISOString()});
    const tmp=receiptFile+'.'+crypto.randomUUID();fs.writeFileSync(tmp,JSON.stringify(receipt,null,2)+'\n',{flag:'wx',mode:0o600});fs.renameSync(tmp,receiptFile);};
  function finish(state, storeStatus) {
    save({state, storeStatus});
    const saved = JSON.parse(fs.readFileSync(receiptFile, 'utf8'));
    if (!require('node:util').isDeepStrictEqual(saved, receipt) || decision(c, storeStatus, saved) !== state) {
      throw Error('Chrome delivery receipt differs from the verified Store status');
    }
    return saved;
  }
  async function request(suffix,body,upload=false) {
    const url=(upload?base.replace('/v2/','/upload/v2/'):base)+suffix;
    const send=()=>fetcher(url,{method:body===undefined?'GET':'POST',
      headers:{Authorization:'Bearer '+token,...(body===undefined?{}:{'Content-Type':upload?'application/zip':'application/json'})},
      body:body===undefined?undefined:upload?body:JSON.stringify(body),signal:AbortSignal.timeout(60000)});
    const response=body===undefined ? await retryStoreLookup(send) : await send();
    const result=await response.json();if(!response.ok)throw Error('Chrome Web Store request failed (HTTP '+response.status+', '+(result.error?.status||'unknown')+'); inspect saved state before retry');
    return result;
  }
  let status=await request(':fetchStatus');
  const action=decision(c,status,prior);
  if(action!=='upload')return finish(action,status);
  // An earlier uncertain upload/submission must be read, never blindly repeated.
  if(prior?.state && !['upload_succeeded','ready_to_submit'].includes(prior.state))
    throw Error('Prior delivery attempt needs reconciliation; no automatic retry');
  if(!prior){
    save({state:'upload_started',storeStatus:status});
    const uploaded=await request(':upload',bytes,true);save({state:'upload_observed',upload:uploaded});
    let uploadState=uploaded.uploadState;
    for(let attempt=0;uploadState==='UPLOAD_IN_PROGRESS'&&attempt<30;attempt++){
      await wait(2000);status=await request(':fetchStatus');uploadState=status.lastAsyncUploadState||status.uploadState;
    }
    if(uploadState!=='SUCCEEDED')throw Error('Upload not confirmed successful; inspect receipt before retry');
    save({state:'upload_succeeded'});
  }
  // Never repeat a POST after a lost response. Persist intent before transmission.
  save({state:'submission_started'});
  const submitted=await request(':publish',{publishType:'DEFAULT_PUBLISH',skipReview:false,blockOnWarnings:true});
  save({state:'submission_observed',submission:submitted});
  status=await request(':fetchStatus');
  if(![...versions(status.submittedItemRevisionStatus),...versions(status.publishedItemRevisionStatus)].includes(c.version))
    throw Error('Exact submitted version not observed; inspect receipt before retry');
  return finish(versions(status.publishedItemRevisionStatus).includes(c.version)?'published':'pending',status);
}
module.exports={pinnedClientEmail,decision,compareVersion,validateCandidate,release,readCredential,verifyCredential};
if(require.main===module){
  (async()=>{if(process.argv.length!==3)throw Error('Use chrome-webstore-release.cjs ABSOLUTE_PIPELINE_CANDIDATE or --status');
    if(process.argv[2]==='--status'){console.log(JSON.stringify(await verifyCredential(readCredential())));return;}
    const result=await release(process.argv[2]);console.log(JSON.stringify(result));})().catch(error=>{
      console.error(error.code==='ENOENT'?'Chrome runner credential or exact candidate is missing; see the publishing guide.':error.message);process.exitCode=1;});
}
