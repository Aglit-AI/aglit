'use strict';
// Shipping writer, real held files and spawned GitHub collaborator. Native
// admission/authority, private-identity policy and downloads are explicit doubles.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto'),assert=require('node:assert/strict'),Module=require('node:module'),cp=require('node:child_process');
const root=path.resolve(__dirname,'../..'),file=path.join(root,'scripts/deploy/github-package-release.cjs'),source=fs.readFileSync(file,'utf8'),files=require('../deploy/package-receipt-files.cjs'),contract=require('../deploy/github-package-contract.cjs');
const parent=path.join(os.homedir(),'.aglit-ai/pipelines/maintenance');fs.mkdirSync(parent,{recursive:true,mode:0o700});
const home=fs.mkdtempSync(path.join(parent,'check-public-append-')),stateFile=path.join(home,'github.json'),fake=path.join(home,'gh.cjs'),directory=path.join(home,'assets');
const hash=b=>crypto.createHash('sha256').update(b).digest('hex'),json=v=>JSON.stringify(v)+'\n',actor={login:'aglit-ai-release-publisher[bot]'},version='5.0.1',names=contract.releaseAssetNames(version,'mac','desktop-app');
fs.mkdirSync(directory,{mode:0o700});
const native=contract.assetNames(version,'mac','desktop-app').map((name,i)=>{const b=Buffer.alloc(i+1,120);fs.writeFileSync(path.join(directory,name),b,{mode:0o400});return{name,size:b.length,sha256:hash(b),sha512:crypto.createHash('sha512').update(b).digest('base64')};});
const receipt={kind:'aglit-github-release-v1',package:'desktop-app',platform:'mac',version,sourceCommit:'a'.repeat(40),assets:native};
fs.writeFileSync(path.join(directory,names[3]),contract.updater(receipt),{mode:0o400});fs.writeFileSync(path.join(directory,names[4]),json(receipt),{mode:0o400});
fs.writeFileSync(fake,[
"const fs=require('node:fs'),crypto=require('node:crypto'),a=process.argv.slice(2),f=process.env.FIXTURE_STATE,s=JSON.parse(fs.readFileSync(f));",
"function save(){fs.writeFileSync(f,JSON.stringify(s));}",
"if(a[0]==='api'){",
" const route=a.find(v=>v.startsWith('repos/'));if(!route.includes('/releases/tags/'))throw Error('Unknown fixture read');",
" if(a.includes('--include'))process.stdout.write('HTTP/2 200\\n\\n');process.stdout.write(JSON.stringify(s.release));save();",
"}else if(a[0]==='release'&&a[1]==='upload'){",
" const b=fs.readFileSync(a[3]),name=require('node:path').basename(a[3]);if(s.release.assets.some(v=>v.name===name))throw Error('Duplicate immutable upload');",
" s.calls.push(name);s.release.assets.push({id:1000+s.calls.length,name,size:b.length,digest:'sha256:'+crypto.createHash('sha256').update(b).digest('hex'),state:'uploaded',updated_at:'2026-10-30T00:00:00Z',uploader:{login:'aglit-ai-release-publisher[bot]'}});",
" if(s.changeDuringUpload)s.release.assets[0].digest='sha256:'+'f'.repeat(64);save();",
"}else throw Error('Unknown fixture mutation');"
].join('\n'));
let checks=0;const passed=name=>{checks++;console.log('PASS '+name);};
(async()=>{try{
 const held=await files.holdAssets(directory,names,65536),stage={workspace:home,assets:held.assets};held.close();
 const input={package:'desktop-app',platform:'mac',source:receipt.sourceCommit,version,directory,channel:'stable',receipt};
 const asset=(row,i)=>({id:100+i,name:row.name,size:row.size,digest:'sha256:'+row.sha256,state:'uploaded',updated_at:'2026-10-30T00:00:00Z',uploader:actor});
 const initial=(rows=stage.assets.slice(0,3))=>({release:{id:1,tag_name:'v'+version,draft:false,prerelease:false,author:actor,assets:rows.map(asset),html_url:'https://example.invalid/release'},calls:[],freshness:0,authorization:0,pointer:false});
 const read=()=>JSON.parse(fs.readFileSync(stateFile)),write=s=>fs.writeFileSync(stateFile,json(s),{mode:0o600});
 function load(text){
  const m=new Module(file,module);m.filename=file;m.paths=Module._nodeModulePaths(path.dirname(file));
  m.require=name=>name==='node:child_process'?{...cp,execFileSync(program,args,options){assert.equal(program,'gh');return cp.execFileSync(process.execPath,[fake,...args],{...options,env:{...options.env,FIXTURE_STATE:stateFile}});},spawnSync(program,args,options){assert.equal(program,'gh');return cp.spawnSync(process.execPath,[fake,...args],{...options,env:{...options.env,FIXTURE_STATE:stateFile}});}}:name==='./release-privacy-policy.cjs'?{assertPrivateIdentityAbsent:()=>{}}:name==='./host-release-privacy.cjs'?{assertPublicHostBytes:()=>{}}:name==='./github-release-publisher.cjs'?{publicationEnvironment:()=>({...process.env}),assertPublicationActor:()=>{}}:name==='./package-publication-owner.cjs'?{authorizePackagePublication:()=>{const s=read();s.authorization++;write(s);return{authorized:true};}}:Module.prototype.require.call(m,name);
  const extra=[
"sourceAdmission=()=>{};publicRepository=()=>{};",
"latestSourceAdmission=()=>{const s=JSON.parse(fs.readFileSync(process.env.FIXTURE_STATE));s.freshness++;fs.writeFileSync(process.env.FIXTURE_STATE,JSON.stringify(s));if(s.denyFreshness)throw Error('release-source-superseded');};",
"publicDownload=async(url,expected)=>expected;",
"publishPlatformPointer=(repo,receipt,directory,before)=>{before();const s=JSON.parse(fs.readFileSync(process.env.FIXTURE_STATE));s.pointer=true;fs.writeFileSync(process.env.FIXTURE_STATE,JSON.stringify(s));};",
"platformPointer=()=>({release:{id:2,draft:false,prerelease:false,assets:[]},receipt:JSON.parse(fs.readFileSync(process.env.FIXTURE_RECEIPT)),assetReceipt:JSON.parse(fs.readFileSync(process.env.FIXTURE_RECEIPT))});",
"module.exports.__fixture=writeAdmittedPublication;"
].join('\n');
  m._compile(text+'\n'+extra,file);return m.exports.__fixture;
 }
 const saved={state:process.env.FIXTURE_STATE,receipt:process.env.FIXTURE_RECEIPT};process.env.FIXTURE_STATE=stateFile;process.env.FIXTURE_RECEIPT=path.join(directory,names[4]);
 try{
 const run=async writer=>{for(const name of ['publication-writer-result.json','publication-writer-failure.json'])fs.rmSync(path.join(home,name),{force:true});return writer({input,stage,assertUnchanged(){},close(){}},'fixture-input','fixture-authority');};
 const writer=load(source);
 for(const count of [3,4]){
  write(initial(stage.assets.slice(0,count)));await run(writer);const s=read();assert.deepEqual(s.calls,names.slice(count));assert.ok(s.pointer);assert.equal(s.authorization,1);assert.ok(s.freshness>=3);assert.deepEqual(s.release.assets.slice(0,count),initial(stage.assets.slice(0,count)).release.assets);passed('actual writer reuses '+count+' immutable public assets, selects receipt last, then pointer');
 }
 const other=contract.releaseAssetNames(version,'win','desktop-app').map((name,i)=>({id:200+i,name,size:1,digest:'sha256:'+'b'.repeat(64),state:'uploaded',updated_at:'2026-10-30T00:00:00Z',uploader:actor}));
 const both=initial([]);both.release.assets=other;write(both);await run(writer);assert.deepEqual(read().calls,names);assert.deepEqual(read().release.assets.slice(0,other.length),other);passed('complete other-platform append still uploads every new platform asset');
 for(const [label,change]of [
  ['unfinished payload',s=>s.release.assets[0].state='starter'],
  ['wrong payload digest',s=>s.release.assets[0].digest='sha256:'+'f'.repeat(64)],
  ['wrong payload size',s=>s.release.assets[0].size++],
  ['partial native set',s=>s.release.assets.pop()],
  ['unknown file',s=>s.release.assets.push({...s.release.assets[0],id:500,name:'unknown'})],
  ['duplicate name',s=>s.release.assets.push({...s.release.assets[0],id:500})],
  ['duplicate identity',s=>s.release.assets[1].id=s.release.assets[0].id],
  ['partial other platform',s=>s.release.assets.push(other[0])],
  ['wrong service actor',s=>s.release.assets[0].uploader={login:'fixture-human'}],
  ['wrong release tag',s=>s.release.tag_name='v5.0.2'],
  ['changed source gate',s=>s.denyFreshness=true]
 ]){
  const s=initial();change(s);write(s);await assert.rejects(run(writer));assert.deepEqual(read().calls,[]);assert.equal(read().pointer,false);assert.equal(read().authorization,0);passed(label+' denied before any mutation or authority');
 }
 const race=initial();race.changeDuringUpload=true;write(race);await assert.rejects(run(writer),/existing-version-changed/);assert.deepEqual(read().calls,[names[3]]);assert.equal(read().pointer,false);assert.equal(read().release.assets.some(a=>a.name===names[4]),false);passed('concurrent asset change stops before selecting receipt/pointer');
 console.log(JSON.stringify({passed:checks,actualHeldFiles:true,actualShippingWriter:true,actualSpawnedGitHubCollaborator:true,nativeAdmissionAndAuthorityMocked:true,privateIdentityPolicyMocked:true,livePublication:false}));
 }finally{for(const[k,v]of [['FIXTURE_STATE',saved.state],['FIXTURE_RECEIPT',saved.receipt]]){if(v===undefined)delete process.env[k];else process.env[k]=v;}}
}finally{fs.rmSync(home,{recursive:true,force:true});}})().catch(e=>{console.error(e.stack);process.exitCode=1;});
