'use strict';
// Original operator credentials stay in memory. One edit changes only the
// selected screenshot groups; tracks are read back before any commit.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const hash=b=>crypto.createHash('sha256').update(b).digest('hex');
function object(v,keys){if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).some(k=>!keys.includes(k)))throw Error('Unknown Play media input');}
function validate(p){
  object(p,['version','appId','locale','artworkDeclarationsComplete','groups']);
  if(p.version!==1||p.appId!=='ai.aglit.mobile'||p.locale!=='en-US'||typeof p.artworkDeclarationsComplete!=='boolean'||!Array.isArray(p.groups)||!p.groups.length||p.groups.length>3)throw Error('Exact approved Play media plan required');
  const groups=new Set();
  for(const g of p.groups){
    object(g,['type','images']);
    if(!['phoneScreenshots','sevenInchScreenshots','tenInchScreenshots'].includes(g.type)||groups.has(g.type)||!Array.isArray(g.images)||g.images.length<2||g.images.length>8)throw Error('Invalid or duplicate Play screenshot group');
    groups.add(g.type);const hashes=new Set();
    for(const i of g.images){object(i,['file','sha256']);if(typeof i.file!=='string'||!/^google-play\/(phone|tablet)\/[a-z0-9-]+\.png$/.test(i.file)||!/^([a-f0-9]{64})$/.test(i.sha256)||hashes.has(i.sha256))throw Error('Distinct bounded PNG sources required');hashes.add(i.sha256);}
  }
  return p;
}
async function run({plan,imageRoot,receipt,mode,request,upload}){
  validate(plan);
  if(!['inspect','save','submit'].includes(mode)||!path.isAbsolute(imageRoot)||!path.isAbsolute(receipt))throw Error('Explicit mode and absolute custody paths required');
  if(mode==='submit'&&!plan.artworkDeclarationsComplete)throw Error('Complete required new-artwork declarations before submission; reuse the saved API gallery');
  const sources=new Map();
  for(const g of plan.groups)for(const i of g.images){
    const f=path.join(imageRoot,i.file),s=fs.lstatSync(f);
    if(!s.isFile()||s.isSymbolicLink()||s.size>8*1024*1024||fs.realpathSync(f)!==f)throw Error('Bounded original media file required');
    const b=fs.readFileSync(f);if(hash(b)!==i.sha256||!b.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex'))||b[25]!==2)throw Error('Reviewed PNG changed or has alpha');sources.set(i.file,b);
  }
  // A completed declaration can resume the same exact gallery/edit.
  const digest=hash(JSON.stringify({...plan,artworkDeclarationsComplete:undefined}));
  let saved=fs.existsSync(receipt)?JSON.parse(fs.readFileSync(receipt)):null;
  if(saved&&saved.digest!==digest)throw Error('Receipt belongs to a different approved pack');
  function persist(){const tmp=receipt+'.next';fs.writeFileSync(tmp,JSON.stringify(saved,null,2),{flag:'wx',mode:0o600});fs.renameSync(tmp,receipt);}
  async function readBack(){
    const e=await request('/edits','POST',{}),route='/edits/'+e.id;
    try{
      const groups={};
      for(const g of plan.groups){const rows=(await request(route+'/listings/'+plan.locale+'/'+g.type)).images||[];if(JSON.stringify(rows.map(i=>i.sha256))!==JSON.stringify(g.images.map(i=>i.sha256)))throw Error('Committed gallery readback differs; preserve known commit');groups[g.type]=rows.map(i=>({id:i.id,sha256:i.sha256}));}
      if(JSON.stringify(await request(route+'/tracks'))!==JSON.stringify(saved.tracks))throw Error('Track readback differs; preserve known commit');
      saved.readback={verifiedAt:new Date().toISOString(),groups};persist();return saved;
    }finally{await request(route,'DELETE');}
  }
  if(saved?.phase==='committed')return readBack();
  if(mode==='inspect'&&!saved)throw Error('Use the existing read-only Play status command or provide a saved edit receipt');
  if(saved?.phase==='commit-intent'&&mode!=='inspect')throw Error('Uncertain commit; read the actual store before any further write');
  if(saved?.phase==='requires-console'&&mode==='save')return saved;
  if(!saved){
    fs.mkdirSync(path.dirname(receipt),{recursive:true,mode:0o700});saved={digest,phase:'create-intent',at:new Date().toISOString(),groups:{}};fs.writeFileSync(receipt,JSON.stringify(saved),{flag:'wx',mode:0o600});
    const e=await request('/edits','POST',{});saved.edit=e.id;saved.phase='editing';persist();
  }
  if(!/^[0-9]{1,32}$/.test(saved.edit||''))throw Error('Unknown prior edit creation; reconcile instead of repeating');
  const edit='/edits/'+saved.edit;
  const tracks=await request(edit+'/tracks');
  if(saved.tracks&&JSON.stringify(saved.tracks)!==JSON.stringify(tracks))throw Error('Track state changed; preserve the edit');
  if(!saved.tracks){saved.tracks=tracks;persist();}
  const observed={};
  for(const g of plan.groups){
    const route=edit+'/listings/'+plan.locale+'/'+g.type;
    let images=(await request(route)).images||[];
    observed[g.type]=images.map(i=>({id:i.id,sha256:i.sha256}));
    if(mode==='inspect')continue;
    const wanted=g.images.map(i=>i.sha256);
    if(JSON.stringify(images.map(i=>i.sha256))===JSON.stringify(wanted)){saved.groups[g.type]={phase:'verified',images:observed[g.type]};persist();continue;}
    const previous=saved.groups[g.type];
    if(previous?.phase==='uncertain')throw Error('Previous group write needs reconciliation; inspect the exact edit before retrying');
    saved.groups[g.type]={phase:'uncertain',operation:'replace',originalImages:observed[g.type]};persist();
    await request(route,'DELETE');
    for(const i of g.images){const result=await upload(route,sources.get(i.file));if(result.image?.sha256!==i.sha256)throw Error('Upload bytes were not confirmed');}
    images=(await request(route)).images||[];
    if(JSON.stringify(images.map(i=>i.sha256))!==JSON.stringify(wanted))throw Error('Saved screenshot order differs');
    saved.groups[g.type]={phase:'verified',images:images.map(i=>({id:i.id,sha256:i.sha256})),originalImages:observed[g.type]};persist();
  }
  if(mode==='inspect')return {edit:saved.edit,phase:saved.phase,groups:observed,writes:false};
  if(JSON.stringify(await request(edit+'/tracks'))!==JSON.stringify(tracks))throw Error('Unrelated track mutation observed');
  await request(edit+':validate','POST');
  saved.phase='commit-intent';persist();
  const query='?changesInReviewBehavior=ERROR_IF_IN_REVIEW'+(mode==='save'?'&changesNotSentForReview=true':'');
  let result;
  try { result=await request(edit+':commit'+query,'POST'); }
  catch(error){
    if(error.status===400&&/changesNotSentForReview must not be set/i.test(error.message)){
      saved.phase='requires-console';saved.requirement='This app does not allow an API save without review. Complete required artwork declarations before --submit; retain the exact uploaded edit and hashes.';persist();return saved;
    }
    throw error;
  }
  saved.phase='committed';saved.review=mode==='save'?'NOT_SENT_FOR_REVIEW':'SUBMITTED';saved.commit={id:result.id,at:new Date().toISOString()};persist();return readBack();
}
module.exports={validate,run};
if(require.main===module)(async()=>{
  const a=process.argv.slice(2);
  if(a.length!==7||!['--inspect','--save','--submit'].includes(a[0])||a[1]!=='--plan'||a[3]!=='--image-root'||a[5]!=='--receipt'||![a[2],a[4],a[6]].every(path.isAbsolute))throw Error('Use --inspect|--save|--submit --plan <absolute JSON> --image-root <absolute images directory> --receipt <absolute JSON>');
  const stat=fs.lstatSync(a[2]);if(!stat.isFile()||stat.isSymbolicLink()||stat.size>131072)throw Error('Bounded regular plan required');
  const plan=validate(JSON.parse(fs.readFileSync(a[2])));
  const account=require('../../../scripts/dev/google-service-account.cjs').resolveGooglePlayAccount({root:path.resolve(__dirname,'..'),preset:'development',readFile:p=>fs.readFileSync(p)});
  const now=Math.floor(Date.now()/1000),b=x=>Buffer.from(JSON.stringify(x)).toString('base64url');
  const input=b({alg:'RS256',typ:'JWT'})+'.'+b({iss:account.client_email,scope:'https://www.googleapis.com/auth/androidpublisher',aud:'https://oauth2.googleapis.com/token',iat:now,exp:now+3600});
  const assertion=input+'.'+crypto.sign('RSA-SHA256',Buffer.from(input),account.private_key).toString('base64url');
  const auth=await fetch('https://oauth2.googleapis.com/token',{method:'POST',body:new URLSearchParams({grant_type:'urn:ietf:params:oauth:grant-type:jwt-bearer',assertion}),signal:AbortSignal.timeout(20000)});const token=await auth.json();if(!auth.ok||!token.access_token)throw Error('Original Google operator credential unavailable');
  async function call(route,method='GET',body,bytes){
    const base=bytes?'https://androidpublisher.googleapis.com/upload/androidpublisher/v3/applications/':'https://androidpublisher.googleapis.com/androidpublisher/v3/applications/';
    const r=await fetch(base+plan.appId+route+(bytes?'?uploadType=media':''),{method,headers:{Authorization:'Bearer '+token.access_token,'Content-Type':bytes?'image/png':'application/json'},body:bytes|| (body?JSON.stringify(body):undefined),signal:AbortSignal.timeout(30000)});
    const t=await r.text();let v;try{v=t?JSON.parse(t):null;}catch{throw Error('Invalid Play response; reconcile the edit');}
    if(!r.ok){const e=Error('Play '+r.status+' '+(v?.error?.status||'request failed')+' '+(v?.error?.message||'')+'; inspect existing edit before retry');e.status=r.status;throw e;}return v;
  }
  const result=await run({plan,imageRoot:a[4],receipt:a[6],mode:a[0].slice(2),request:call,upload:(route,bytes)=>call(route,'POST',null,bytes)});console.log(JSON.stringify(result));
})().catch(e=>{console.error(e.message);process.exitCode=1});
