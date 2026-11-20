
'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {prepareStoreVersion,appId,bundleId}=require('./mac-app-store-upload.cjs');
const candidate={appId,bundleId,version:'5.0.102',build:'32',sourceCommit:'a'.repeat(40),sha256:'b'.repeat(64),file:'/owned/Aglit.pkg'};
const account={issuerId:'11111111-1111-1111-1111-111111111111',keyId:'AAAAAAAAAA'};
function fixture(t,options={}){
 const directory=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'mac-version-'));fs.chmodSync(directory,0o700);
 t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));
 let rows=options.existing?[row(options.existing)]:[],posts=0,checks=0,reads=0;
 function row(releaseType='MANUAL'){return {type:'appStoreVersions',id:'version-1',attributes:{versionString:candidate.version,platform:'MAC_OS',releaseType}};}
 const request=async(route,init)=>{
  if(init){
   posts++;assert.equal(route,'/v1/appStoreVersions');assert.equal(init.method,'POST');
   assert(fs.existsSync(path.join(directory,'version-create-intent.json')),'durable intent before POST');
   assert.deepEqual(JSON.parse(init.body),{data:{type:'appStoreVersions',attributes:{platform:'MAC_OS',versionString:candidate.version,releaseType:'MANUAL'},relationships:{app:{data:{type:'apps',id:appId}}}}});
   if(!options.noEffect)rows=[row()];
   if(options.unknownPost)throw Error('lost response');
   return {data:rows[0]};
  }
  if(route.startsWith('/v1/apps/'+appId+'?'))return {data:{type:'apps',id:appId,attributes:{bundleId:options.wrongApp?'wrong.bundle':bundleId}}};
  assert(route.startsWith('/v1/apps/'+appId+'/appStoreVersions?'));
  const query=new URLSearchParams(route.split('?')[1]);
  assert.equal(query.get('filter[platform]'),'MAC_OS');
  if(query.has('filter[appStoreState]'))return {data:[]};
  assert.equal(query.get('filter[versionString]'),candidate.version);
  reads++;if(options.readFailure)throw Object.assign(Error('Apple500'),{httpStatus:500});
  const data=options.duplicates?[row(),row()]:rows;
  return {data,links:options.paginated?{next:'https://api.appstoreconnect.apple.com/v1/next'}:{},meta:{paging:{total:data.length}}};
 };
 const args={candidate,directory,account,request,verify:async()=>{checks++;if(options.changedCustody)throw Error('changed custody');}};
 return {args,get posts(){return posts},get checks(){return checks},get reads(){return reads},row};
}
test('missing version: fresh app and zero inventory, one durable MANUAL POST and exact readback',async t=>{
 const f=fixture(t);assert.deepEqual(await prepareStoreVersion(f.args),{versionId:'version-1',releaseType:'MANUAL'});
 assert.equal(f.posts,1);assert.equal(f.reads,3);assert(f.checks>=6);
 const intent=JSON.parse(fs.readFileSync(path.join(f.args.directory,'version-create-intent.json')));
 assert.deepEqual(intent.account,account);assert.deepEqual(intent.candidate,candidate);
 assert.equal(JSON.parse(fs.readFileSync(path.join(f.args.directory,'version-prepared.json'))).versionId,'version-1');
 await prepareStoreVersion(f.args);assert.equal(f.posts,1);
});
test('device-owned upload prepares its version without the retired cloud lease callback',async t=>{
 const f=fixture(t);delete f.args.authorize;
 assert.deepEqual(await prepareStoreVersion(f.args),{versionId:'version-1',releaseType:'MANUAL'});
 assert.equal(f.posts,1);
});
for(const hold of ['MANUAL','AFTER_APPROVAL'])test('existing '+hold+' hold is preserved without POST',async t=>{
 const f=fixture(t,{existing:hold});assert.equal((await prepareStoreVersion(f.args)).releaseType,hold);assert.equal(f.posts,0);
 assert(!fs.existsSync(path.join(f.args.directory,'version-create-intent.json')));
});
for(const option of ['readFailure','wrongApp','duplicates','paginated','changedCustody'])test(option+' cannot create intent or POST',async t=>{
 const f=fixture(t,{[option]:true});await assert.rejects(prepareStoreVersion(f.args));assert.equal(f.posts,0);
 assert(!fs.existsSync(path.join(f.args.directory,'version-create-intent.json')));
});
test('unknown successful POST reconciles from readback without replay',async t=>{
 const f=fixture(t,{unknownPost:true});await assert.rejects(prepareStoreVersion(f.args),/unconfirmed/);assert.equal(f.posts,1);
 await prepareStoreVersion(f.args);assert.equal(f.posts,1);
});
test('unknown unsuccessful POST stays status-only even after zero rows',async t=>{
 const f=fixture(t,{unknownPost:true,noEffect:true});await assert.rejects(prepareStoreVersion(f.args));
 await assert.rejects(prepareStoreVersion(f.args));assert.equal(f.posts,1);
});
for(const key of ['account','candidate'])test('changed '+key+' cannot reuse original intent',async t=>{
 const f=fixture(t,{unknownPost:true});await assert.rejects(prepareStoreVersion(f.args));
 const changed=key==='account'?{...account,keyId:'BBBBBBBBBB'}:{...candidate,sourceCommit:'c'.repeat(40)};
 await assert.rejects(prepareStoreVersion({...f.args,[key]:changed}));assert.equal(f.posts,1);
});
test('readback is required; a nominal POST success without a version is not completion',async t=>{
 const f=fixture(t,{noEffect:true});await assert.rejects(prepareStoreVersion(f.args));assert.equal(f.posts,1);
 assert(!fs.existsSync(path.join(f.args.directory,'version-prepared.json')));
 await assert.rejects(prepareStoreVersion(f.args));assert.equal(f.posts,1);
});
test('normal producer prepares only after build-only exit and before upload',()=>{
 const s=fs.readFileSync(path.join(__dirname,'../../packages/host-app/scripts/package-mac-store.cjs'),'utf8');
 const prepared=s.indexOf('await uploader.prepareStoreVersion(');
 assert(prepared>s.indexOf('if(buildOnly){'));assert(prepared<s.indexOf('uploadedBuild=await uploader.upload('));
 assert(!s.includes('AGLIT_PIPELINE_RELEASE_AUTHORIZATION'));
 assert(s.includes("require('./mac-store-review.cjs').appleRequest"));
});

test('an uncertain upload cannot trigger missing-version creation',async t=>{
 const f=fixture(t);
 fs.writeFileSync(path.join(f.args.directory,'upload-intent.json'),JSON.stringify(candidate)+'\n',{mode:0o600});
 await assert.rejects(prepareStoreVersion(f.args));assert.equal(f.posts,0);
 assert(!fs.existsSync(path.join(f.args.directory,'version-create-intent.json')));
});
test('concurrent preparers cross the durable POST fence only once',async t=>{
 const f=fixture(t);const outcomes=await Promise.allSettled([prepareStoreVersion(f.args),prepareStoreVersion(f.args)]);
 assert.equal(f.posts,1);assert(outcomes.some(x=>x.status==='fulfilled'));
});
