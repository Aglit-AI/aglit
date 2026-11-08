'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto'),{execFileSync}=require('node:child_process');
const {decision,compareVersion,release,verifyCredential}=require('./chrome-webstore-release.cjs');
const c={version:'1.2.75',archiveSha256:'archive',contentDigest:'content'};
const revision=(state,version)=>({state,distributionChannels:[{crxVersion:version}]});
test('numeric version comparison and supersession do not overwrite newer releases',()=>{
 assert.equal(compareVersion('1.2.100','1.2.75'),1);assert.equal(compareVersion('1.2.75.0','1.2.75'),0);
 assert.throws(()=>decision(c,{publishedItemRevisionStatus:revision('PUBLISHED','1.2.76')}),/superseded/);
});
test('service-account authentication uses a short-lived signed JWT and the pinned item',async()=>{
 const pair=crypto.generateKeyPairSync('rsa',{modulusLength:2048});let calls=0;
 const key={client_email:'allen@aglit.ai',private_key:pair.privateKey.export({type:'pkcs8',format:'pem'})};
 const result=await verifyCredential(key,async(url,options)=>{
  calls++;
  if(calls===1){assert.equal(url,'https://oauth2.googleapis.com/token');
   const jwt=options.body.get('assertion'),[head,payload,signature]=jwt.split('.');
   const claims=JSON.parse(Buffer.from(payload,'base64url'));
   assert.equal(claims.iss,key.client_email);assert.equal(claims.scope,'https://www.googleapis.com/auth/chromewebstore');assert.equal(claims.exp-claims.iat,900);
   assert.equal(crypto.verify('RSA-SHA256',Buffer.from(head+'.'+payload),pair.publicKey,Buffer.from(signature,'base64url')),true);
   return {ok:true,status:200,json:async()=>({access_token:'test-only'})};
  }
  assert.equal(url,'https://chromewebstore.googleapis.com/v2/publishers/7767c08c-ee13-44ac-b013-7a20d8f9511b/items/bbobmchijgohbkajmidhccpdgmdfinno:fetchStatus');
  assert.equal(options.headers.Authorization,'Bearer test-only');return {ok:true,status:200,json:async()=>({itemId:'bbobmchijgohbkajmidhccpdgmdfinno'})};
 });assert.equal(calls,2);assert.equal(result.itemId,'bbobmchijgohbkajmidhccpdgmdfinno');
});
test('active unrelated reviews and occupied versions cannot be overwritten',()=>{
 assert.throws(()=>decision(c,{submittedItemRevisionStatus:revision('PENDING_REVIEW','1.2.74')}),/active/);
 assert.throws(()=>decision(c,{submittedItemRevisionStatus:revision('PENDING_REVIEW','1.2.75')}),/matching delivery receipt/);
 assert.throws(()=>decision(c,{publishedItemRevisionStatus:revision('PUBLISHED','1.2.75')},{...c,archiveSha256:'different'}),/matching delivery receipt/);
 assert.equal(decision(c,{submittedItemRevisionStatus:revision('PENDING_REVIEW','1.2.75')},c),'pending');
 assert.equal(decision(c,{publishedItemRevisionStatus:revision('PUBLISHED','1.2.75')},c),'published');
});
function fixture(){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'chrome-release-')),ext=path.join(root,'extension');fs.mkdirSync(ext);
 const identity=JSON.parse(fs.readFileSync(path.resolve(__dirname,'../../packages/chrome-extension/store-identity.json')));
 const manifest=Buffer.from(JSON.stringify({manifest_version:3,name:'Aglit Browser Use',version:'1.2.75',key:identity.publicKey}));
 fs.writeFileSync(path.join(ext,'manifest.json'),manifest);
 const archive=path.join(root,'candidate.zip');execFileSync('/usr/bin/zip',['-q',archive,'manifest.json'],{cwd:ext});
 const sha=b=>crypto.createHash('sha256').update(b).digest('hex');
 const files=[{path:'manifest.json',bytes:manifest.length,sha256:sha(manifest)}];
 const candidate={version:'1.2.75',sourceCommit:'a'.repeat(40),publisherId:identity.publisherId,extensionId:identity.extensionId,archive,archiveSha256:sha(fs.readFileSync(archive)),files,contentDigest:sha(JSON.stringify(files))};
 const file=path.join(root,'candidate.json');fs.writeFileSync(file,JSON.stringify(candidate));return {root,file,candidate};
}
test('real ZIP validation, async upload, DEFAULT_PUBLISH and idempotent rerun',{skip:process.platform!=='darwin'},async()=>{
 const f=fixture(),calls=[];let submitted=false,uploadPolled=false;
 const fetcher=async(url,opts)=>{calls.push({url,...opts});let result;
  if(url.endsWith(':upload'))result={uploadState:'UPLOAD_IN_PROGRESS'};
  else if(url.endsWith(':publish')){assert.deepEqual(JSON.parse(opts.body),{publishType:'DEFAULT_PUBLISH',skipReview:false,blockOnWarnings:true});submitted=true;result={state:'PENDING_REVIEW'};}
  else {result={publishedItemRevisionStatus:revision('PUBLISHED','1.2.74')};if(submitted)result.submittedItemRevisionStatus=revision('PENDING_REVIEW','1.2.75');else if(calls.some(c=>c.url.endsWith(':upload'))){result.lastAsyncUploadState='SUCCEEDED';uploadPolled=true;}}
  return {ok:true,status:200,json:async()=>result};};
 try{
  const result=await release(f.file,{fetcher,token:'test-only',cache:f.root,wait:async()=>{}});
  assert.equal(result.state,'pending');assert.equal(uploadPolled,true);assert.equal(result.publishType,'DEFAULT_PUBLISH');
  const writes=calls.filter(c=>c.method==='POST').length;await release(f.file,{fetcher,token:'test-only',cache:f.root});
  assert.equal(calls.filter(c=>c.method==='POST').length,writes);
 }finally{fs.rmSync(f.root,{recursive:true,force:true});}
});
test('lost submission response is reconciled before any retry',{skip:process.platform!=='darwin'},async()=>{
 const f=fixture(),calls=[];let submitted=false;
 const fetcher=async(url,opts)=>{calls.push({url,...opts});if(url.endsWith(':publish')){submitted=true;throw Error('simulated lost response');}
  const result=url.endsWith(':upload')?{uploadState:'SUCCEEDED'}:submitted?{submittedItemRevisionStatus:revision('PENDING_REVIEW','1.2.75')}:{};
  return {ok:true,status:200,json:async()=>result};};
 try{await assert.rejects(release(f.file,{fetcher,token:'test-only',cache:f.root}),/lost response/);
  const before=calls.filter(c=>c.method==='POST').length;
  assert.equal((await release(f.file,{fetcher,token:'test-only',cache:f.root})).state,'pending');
  assert.equal(calls.filter(c=>c.method==='POST').length,before);
 }finally{fs.rmSync(f.root,{recursive:true,force:true});}
});
test('tampered package never reaches Store API',{skip:process.platform!=='darwin'},async()=>{
 const f=fixture();let called=false;fs.appendFileSync(f.candidate.archive,'tampered');
 try{await assert.rejects(release(f.file,{token:'test-only',cache:f.root,fetcher:async()=>{called=true;}}),/digest mismatch/);assert.equal(called,false);}
 finally{fs.rmSync(f.root,{recursive:true,force:true});}
});
