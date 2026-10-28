#!/usr/bin/env node
'use strict';
// Exercise the shipping queue admission with real bounded private files and
// frozen Git provenance. Native process/priority observations are explicit
// doubles; only local Git children run, never a worker, signer or device.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),vm=require('node:vm'),assert=require('node:assert/strict'),{execFileSync:actualExec}=require('node:child_process'),{createRequire}=require('node:module');
const sourceRoot=path.resolve(__dirname,'../..'),relative='scripts/vm/mac/customer-factory-qualification/build-supervision.cjs',file=path.join(sourceRoot,relative),text=fs.readFileSync(file,'utf8');
const paths=[...text.match(/const sourcePaths = Object.freeze\(\[([\s\S]*?)\]\);/)[1].matchAll(/'([^']+)'/g)].map(m=>m[1]);
const originals=new Map([...paths,relative].map(name=>[name,fs.readFileSync(path.join(sourceRoot,name))]));
const base=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'native-queue-pin-'))),root=path.join(base,'source'),home=path.join(base,'home');
const finite=fs.realpathSync(fs.mkdtempSync('/private/tmp/aglit-work-invocation-')),heavyRoot=path.join(home,'.aglit-ai/deploy/aglit-ai/.deploy-locks'),heavyFile=path.join(heavyRoot,'build.lease/owner.json'),finiteFile=path.join(finite,'aglit-low-resource-'+process.getuid()+'-0.lock/owner.json');
const heavy=7002,low=7003,checks=[];let priority=19,changedBirth=false;
function write(p,b){fs.mkdirSync(path.dirname(p),{recursive:true,mode:0o700});fs.writeFileSync(p,b,{mode:0o600});}
function check(name,run){run();checks.push(name);console.log('PASS '+name);}
const git=(...args)=>actualExec('/usr/bin/git',['-c','user.name=Local queue observation','-c','user.email=local@example.invalid','-c','core.hooksPath=/dev/null','-c','commit.gpgsign=false','-C',root,...args],{env:{...process.env,GIT_CONFIG_GLOBAL:'/dev/null',GIT_CONFIG_SYSTEM:'/dev/null',GIT_CONFIG_NOSYSTEM:'1',GIT_TERMINAL_PROMPT:'0'},stdio:['ignore','pipe','pipe']});
function commit(){git('add','--',...paths,relative);git('commit','--quiet','-m','Owned frozen queue source');}
function load(foreignOwner=false){
 const mod={exports:{}},births=new Map(),realRequire=createRequire(file);
 const execFileSync=(program,args,options)=>{
  if(program==='/usr/bin/git')return actualExec(program,args,options);
  if(program==='/usr/bin/getconf'){assert.equal(JSON.stringify(args),JSON.stringify(['DARWIN_USER_TEMP_DIR']));return '/private/tmp';}assert.equal(program,'/bin/ps');const pid=Number(args[args.indexOf('-p')+1]);assert.ok([heavy,low].includes(pid));
  if(args.includes('args='))return process.execPath+' '+path.join(root,pid===heavy?'scripts/deploy/with-heavy-deploy-lease.js':'scripts/dev/low-resource-run.js')+' --';
  assert.equal(JSON.stringify(args.slice(-2)),JSON.stringify(['-o','uid=,ppid=,pgid=,lstart=']));
  const count=(births.get(pid)||0)+1;births.set(pid,count);
  return process.getuid()+' '+(pid===low?heavy:1)+' '+pid+' Sat Oct 24 09:00:'+(changedBirth&&pid===heavy&&count>=3?'01':'00')+' 2026';
 };
 const env={AGLIT_LOW_RESOURCE_ACTIVE:'1',AGLIT_LOW_RESOURCE_LEASE_HELD:'1',AGLIT_HEAVY_DEPLOY_LOCK_ROOT:heavyRoot,AGLIT_HEAVY_DEPLOY_LEASE_OWNER_PID:String(heavy),AGLIT_LOW_RESOURCE_LOCK_ROOT:finite};
 const fakeProcess={platform:process.platform,arch:process.arch,getuid:()=>process.getuid()+(foreignOwner?1:0),geteuid:()=>process.geteuid()+(foreignOwner?1:0),ppid:low,pid:7004,execPath:process.execPath,versions:process.versions,argv:[process.execPath,path.join(root,'scripts/deploy/package-customer-mac-native-guest-archive.cjs')],env};
 const require_=name=>name==='node:child_process'?{execFileSync,spawn(){throw Error('No process may start');}}:name==='node:os'?{...os,userInfo:()=>({...os.userInfo(),homedir:home}),getPriority:()=>priority}:realRequire(name);
 require_.main=null;
 vm.runInNewContext(text,{require:require_,module:mod,exports:mod.exports,__dirname:path.dirname(path.join(root,relative)),__filename:path.join(root,relative),process:fakeProcess,Buffer,console,setTimeout,clearTimeout,setInterval,clearInterval},{filename:file});return mod.exports.admitCanonicalQueues;
}
try{
 assert.equal(process.platform,'darwin');assert.equal(paths.length,9);fs.mkdirSync(home,{recursive:true,mode:0o700});
 for(const [name,bytes]of originals)write(path.join(root,name),bytes);
 git('init','--quiet');commit();
 write(heavyFile,JSON.stringify({pid:heavy,family:'build',label:'isolated-readonly-fixture'}));write(finiteFile,JSON.stringify({pid:low,family:'finite'}));
 check('frozen Git admits actual shipping queue function and nine real source files',()=>{const r=load()(root);assert.equal(r.heavyPid,heavy);assert.equal(r.finitePid,low);assert.equal(r.heavyRoot,heavyRoot);});
 const wrapper=path.join(root,'scripts/deploy/with-heavy-deploy-lease.js'),original=fs.readFileSync(wrapper);
 check('changed wrapper bytes still refuse',()=>{try{write(wrapper,Buffer.concat([original,Buffer.from('\n// changed fixture bytes\n')]));assert.throws(()=>load()(root),/supervision rejected/);}finally{write(wrapper,original);}});
 check('aliased wrapper file still refuses',()=>{const kept=wrapper+'.kept';fs.renameSync(wrapper,kept);try{fs.symlinkSync(kept,wrapper);assert.throws(()=>load()(root),/supervision rejected/);}finally{fs.unlinkSync(wrapper);fs.renameSync(kept,wrapper);}});
 check('changed loaded supervision source still refuses',()=>{const helper=path.join(root,relative);try{write(helper,Buffer.concat([originals.get(relative),Buffer.from('\n// changed fixture guard\n')]));assert.throws(()=>load()(root),/supervision rejected/);}finally{write(helper,originals.get(relative));}});
 check('committed helper edit needs no manual hash update and old source snapshot refuses HEAD drift',()=>{const previous=load();previous(root);write(wrapper,Buffer.concat([original,Buffer.from('\n// committed ordinary helper edit\n')]));commit();assert.throws(()=>previous(root),/supervision rejected/);const r=load()(root);assert.equal(r.heavyPid,heavy);});
 check('foreign source owner still refuses',()=>assert.throws(()=>load(true)(root),/supervision rejected/));
 check('missing frozen Git custody still refuses',()=>{const control=path.join(root,'.git'),kept=control+'.kept';fs.renameSync(control,kept);try{assert.throws(()=>load()(root),/supervision rejected/);}finally{fs.renameSync(kept,control);}});
 check('wrong lease family still refuses',()=>{try{write(heavyFile,JSON.stringify({pid:heavy,family:'other',label:'isolated-readonly-fixture'}));assert.throws(()=>load()(root),/supervision rejected/);}finally{write(heavyFile,JSON.stringify({pid:heavy,family:'build',label:'isolated-readonly-fixture'}));}});
 check('unknown native ancestor still refuses',()=>{try{write(heavyFile,JSON.stringify({pid:7999,family:'build',label:'isolated-readonly-fixture'}));assert.throws(()=>load()(root),/supervision rejected/);}finally{write(heavyFile,JSON.stringify({pid:heavy,family:'build',label:'isolated-readonly-fixture'}));}});
 check('native occurrence change still refuses',()=>{changedBirth=true;try{assert.throws(()=>load()(root),/supervision rejected/);}finally{changedBirth=false;}});
 check('missing low priority still refuses',()=>{priority=0;try{assert.throws(()=>load()(root),/supervision rejected/);}finally{priority=19;}});
 check('shipping source files were not modified by fixture',()=>{for(const [name,bytes]of originals)assert(fs.readFileSync(path.join(sourceRoot,name)).equals(bytes));});
 console.log(JSON.stringify({passed:checks.length,checks,actualShippingAdmissionFunction:true,realPrivateFilesAndFrozenGit:true,nativeProcessAndPriority:'explicit-fixture-doubles',productionQueueMutation:false,processesSpawned:'local Git only',originalDeviceAccess:false}));
}finally{fs.rmSync(base,{recursive:true});fs.rmSync(finite,{recursive:true});}
