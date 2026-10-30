'use strict';
// Submit an already prepared, verified version. Never cancel reviews, attach a
// different build, change release settings, or publish an approved version.
const fs = require('node:fs');
const crypto = require('node:crypto');
const known = {'6754395814':'IOS','6826745396':'MAC_OS'};
function object(v, keys) {
  if (!v || typeof v !== 'object' || Array.isArray(v) || Object.keys(v).some(k => !keys.includes(k))) throw Error('Unknown review-plan input');
}
function id(v) { if (typeof v !== 'string' || !/^[A-Za-z0-9-]{1,100}$/.test(v)) throw Error('Invalid review identity'); }
function validate(p) {
  object(p, ['appId','platform','versionId','version','buildId','build','releaseType','localizations']);
  if (known[p.appId] !== p.platform || !['MANUAL','AFTER_APPROVAL','SCHEDULED'].includes(p.releaseType)) throw Error('Unsupported app or release setting');
  for (const k of ['versionId','buildId','build']) id(p[k]);
  if (typeof p.version !== 'string' || !/^\d+\.\d+\.\d+$/.test(p.version)) throw Error('Exact version required');
  if (!Array.isArray(p.localizations) || !p.localizations.length || p.localizations.length > 100) throw Error('Verified localized gallery required');
  for (const l of p.localizations) {
    object(l,['id','groups']); id(l.id);
    if (!Array.isArray(l.groups) || !l.groups.length || l.groups.length > 20) throw Error('Verified placement groups required');
    for (const g of l.groups) {
      object(g,['group','imageIds']);
      if (typeof g.group !== 'string' || !/^[A-Z0-9_]{1,100}$/.test(g.group)) throw Error('Invalid placement group');
      if (!Array.isArray(g.imageIds) || !g.imageIds.length || g.imageIds.length > 10 || new Set(g.imageIds).size !== g.imageIds.length) throw Error('Ordered distinct images required');
      g.imageIds.forEach(id);
    }
  }
  return p;
}
async function list(request, route) {
  const r = await request(route);
  if (!Array.isArray(r.data) || r.links?.next) throw Error('Review inventory incomplete; preserve existing review');
  return r;
}
async function verify(request, p) {
  const v = (await request('/appStoreVersions/'+p.versionId+'?include=build,app')).data;
  if (v?.attributes?.versionString !== p.version || v.attributes.platform !== p.platform || v.attributes.releaseType !== p.releaseType || v.relationships?.app?.data?.id !== p.appId || v.relationships?.build?.data?.id !== p.buildId) throw Error('Version, build, app or release setting changed');
  const b = (await request('/builds/'+p.buildId)).data;
  if (b?.attributes?.version !== p.build || b.attributes.processingState !== 'VALID' || b.attributes.expired) throw Error('Exact valid processed build required');
  const locales = await list(request,'/appStoreVersions/'+p.versionId+'/appStoreVersionLocalizations?limit=200');
  for (const l of p.localizations) {
    if (!locales.data.some(x=>x.id===l.id)) throw Error('Localization belongs to another version');
    const media = await list(request,'/appStoreVersionLocalizations/'+l.id+'/placements?filter[placementType]=APP_SCREENSHOT&sort=placementGroupPosition&include=image&limit=200');
    const images = new Map((media.included||[]).map(x=>[x.id,x]));
    for (const g of l.groups) {
      const rows = media.data.filter(x=>x.attributes.placementGroup===g.group);
      if (JSON.stringify(rows.map(x=>x.relationships.image.data.id)) !== JSON.stringify(g.imageIds) || rows.some(x=>!['PREPARE_FOR_SUBMISSION','READY_FOR_REVIEW','WAITING_FOR_REVIEW','IN_REVIEW','APPROVED'].includes(images.get(x.relationships.image.data.id)?.attributes?.state))) throw Error('Saved gallery differs from verified plan');
    }
    if (media.data.some(x=>!l.groups.some(g=>g.group===x.attributes.placementGroup))) throw Error('Unreviewed screenshot group present');
  }
  return v;
}
async function submitExactVersion({request,plan,journal}) {
  const p = validate(plan);
  if (typeof request !== 'function' || typeof journal !== 'function') throw Error('Authenticated request and durable mutation journal required');
  const v = await verify(request,p);
  const compliance = require('./apple-subscription-review.cjs');
  if ((await compliance.subscriptionReviewPlan(request,p.appId)).length) throw Error('This app-only command cannot attach paid review items');
  const all = await list(request,'/apps/'+p.appId+'/reviewSubmissions?filter[platform]='+p.platform+'&limit=200');
  let exact;
  for (const s of all.data.filter(x=>x.attributes.state!=='COMPLETE')) {
    const items = await list(request,'/reviewSubmissions/'+s.id+'/items?include=appStoreVersion,subscriptionVersion,subscriptionGroupVersion&limit=200');
    if (!items.data.length) continue; // Preserve unrelated empty draft shells.
    compliance.assertReviewItems(items.data,p.versionId,[]);
    if (exact) throw Error('Multiple active reviews; preserve them');
    exact=s;
  }
  if (exact && ['WAITING_FOR_REVIEW','IN_REVIEW'].includes(exact.attributes.state)) return {submissionId:exact.id,state:exact.attributes.state,versionId:p.versionId,buildId:p.buildId,alreadySubmitted:true};
  if (!['PREPARE_FOR_SUBMISSION','DEVELOPER_REJECTED','REJECTED','METADATA_REJECTED','READY_FOR_REVIEW'].includes(v.attributes.appStoreState) || exact && exact.attributes.state!=='READY_FOR_REVIEW') throw Error('Version is locked; preserve its review');
  if (!exact) {
    exact=(await journal('create-review',()=>request('/reviewSubmissions',{method:'POST',body:JSON.stringify({data:{type:'reviewSubmissions',attributes:{platform:p.platform},relationships:{app:{data:{type:'apps',id:p.appId}}}}})}))).data;
    id(exact.id);
    await journal('attach-version',()=>request('/reviewSubmissionItems',{method:'POST',body:JSON.stringify({data:{type:'reviewSubmissionItems',relationships:{reviewSubmission:{data:{type:'reviewSubmissions',id:exact.id}},appStoreVersion:{data:{type:'appStoreVersions',id:p.versionId}}}}})}));
  }
  const items = await list(request,'/reviewSubmissions/'+exact.id+'/items?include=appStoreVersion,subscriptionVersion,subscriptionGroupVersion&limit=200');
  compliance.assertReviewItems(items.data,p.versionId,[]);
  await verify(request,p);
  await journal('submit-review',()=>request('/reviewSubmissions/'+exact.id,{method:'PATCH',body:JSON.stringify({data:{type:'reviewSubmissions',id:exact.id,attributes:{submitted:true}}})}));
  const observed=(await request('/reviewSubmissions/'+exact.id)).data;
  if (!['WAITING_FOR_REVIEW','IN_REVIEW'].includes(observed?.attributes?.state)) throw Error('Submission outcome needs readback; do not repeat the write');
  await verify(request,p);
  return {submissionId:exact.id,state:observed.attributes.state,versionId:p.versionId,buildId:p.buildId};
}
function fileJournal(directory, plan) {
  const digest=crypto.createHash('sha256').update(JSON.stringify(validate(plan))).digest('hex');
  fs.mkdirSync(directory,{recursive:true,mode:0o700});
  return async (step, write) => {
    const file=require('node:path').join(directory,digest+'-'+step+'.json');
    if (fs.existsSync(file)) {
      const old=JSON.parse(fs.readFileSync(file));
      if (old.phase==='complete') return old.response;
      throw Error('Uncertain previous '+step+'; inspect the store before retrying');
    }
    fs.writeFileSync(file,JSON.stringify({phase:'intent',digest,step,at:new Date().toISOString()}),{flag:'wx',mode:0o600});
    const response=await write();
    // These review responses contain IDs/states, never credentials/upload URLs.
    fs.writeFileSync(file+'.complete',JSON.stringify({phase:'complete',digest,step,response}),{flag:'wx',mode:0o600});
    fs.renameSync(file+'.complete',file);
    return response;
  };
}
module.exports={validate,verify,submitExactVersion,fileJournal};
if (require.main===module) (async()=>{
  const args=process.argv.slice(2);
  if (args.length!==5 || !['--inspect','--submit'].includes(args[0]) || args[1]!=='--plan' || args[3]!=='--journal') throw Error('Use --inspect|--submit --plan <absolute JSON path> --journal <absolute directory>');
  const path=require('node:path');
  if (![args[2],args[4]].every(path.isAbsolute)) throw Error('Absolute plan and journal paths required');
  const stat=fs.lstatSync(args[2]);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size>131072) throw Error('Bounded regular plan file required');
  const plan=validate(JSON.parse(fs.readFileSync(args[2])));
  let {ASC_ISSUER_ID:issuer,ASC_KEY_ID:keyId,ASC_KEY_PATH:keyPath}=process.env;
  let key;
  if (issuer || keyId || keyPath) {
    if (!issuer || !keyId || !keyPath || !path.isAbsolute(keyPath)) throw Error('Complete original operator ASC configuration required');
    key=fs.readFileSync(keyPath);
  } else {
    const saved=require('../dev/deployer-secrets.cjs').readSecretJson('aglit-app-store-connect-api-key-production');
    object(saved,['version','appId','issuerId','keyId','privateKeyPem','role']);
    if (saved.version!==1 || ![saved.issuerId,saved.keyId,saved.privateKeyPem].every(x=>typeof x==='string'&&x.length)) throw Error('Original ASC Keychain configuration unavailable');
    issuer=saved.issuerId;keyId=saved.keyId;key=saved.privateKeyPem;
  }
  async function request(route,init={}) {
    if (!/^\/[A-Za-z0-9/?=&%\[\]_,.-]+$/.test(route)) throw Error('Unexpected Apple API route');
    const now=Math.floor(Date.now()/1000),b=x=>Buffer.from(JSON.stringify(x)).toString('base64url');
    const input=b({alg:'ES256',kid:keyId,typ:'JWT'})+'.'+b({iss:issuer,iat:now,exp:now+600,aud:'appstoreconnect-v1'});
    const jwt=input+'.'+crypto.sign('sha256',Buffer.from(input),{key,dsaEncoding:'ieee-p1363'}).toString('base64url');
    const r=await fetch('https://api.appstoreconnect.apple.com/v1'+route,{...init,headers:{Authorization:'Bearer '+jwt,'Content-Type':'application/json'},signal:AbortSignal.timeout(20000)});
    const value=await r.json();
    if (!r.ok) throw Error('Apple API '+r.status+' '+(value.errors||[]).map(e=>e.code).join(',')+'; reconcile before retrying');
    return value;
  }
  const result=args[0]==='--inspect' ? {versionId:(await verify(request,plan)).id,verified:true,writes:false} : await submitExactVersion({request,plan,journal:fileJournal(args[4],plan)});
  console.log(JSON.stringify(result));
})().catch(e=>{console.error(e.message);process.exitCode=1});
