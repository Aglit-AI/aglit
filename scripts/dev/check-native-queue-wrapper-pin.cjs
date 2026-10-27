#!/usr/bin/env node
'use strict';
// Exercise the shipping queue admission with real bounded private files and
// source hashes. Native process/priority observations are explicit doubles;
// no actual lease, worker, signer, application or device is started.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),vm=require('node:vm'),assert=require('node:assert/strict'),{createRequire}=require('node:module');
const sourceRoot=path.resolve(__dirname,'../..'),relative='scripts/vm/mac/customer-factory-qualification/build-supervision.cjs',file=path.join(sourceRoot,relative),text=fs.readFileSync(file,'utf8');
const pins=[...text.match(/const sourcePins = Object.freeze\(\{([\s\S]*?)\}\);/)[1].matchAll(/'([^']+)': '([a-f0-9]{64})'/g)].map(m=>({file:m[1],digest:m[2]}));
const base=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'native-queue-pin-'))),root=path.join(base,'source'),home=path.join(base,'home');
const finite=fs.realpathSync(fs.mkdtempSync('/private/tmp/aglit-work-invocation-')),heavyRoot=path.join(home,'.aglit-ai/deploy/aglit-ai/.deploy-locks'),heavyFile=path.join(heavyRoot,'build.lease/owner.json'),finiteFile=path.join(finite,'aglit-low-resource-'+process.getuid()+'-0.lock/owner.json');
const heavy=7002,low=7003,checks=[];let priority=19,changedBirth=false;
function write(p,b){fs.mkdirSync(path.dirname(p),{recursive:true,mode:0o700});fs.writeFileSync(p,b,{mode:0o600});}
function check(name,run){run();checks.push(name);console.log('PASS '+name);}
function load(old=false){
 const mod={exports:{}},births=new Map(),realRequire=createRequire(file);
 const execFileSync=(program,args)=>{
  if(program==='/usr/bin/getconf'){assert.equal(JSON.stringify(args),JSON.stringify(['DARWIN_USER_TEMP_DIR']));return '/private/tmp';}assert.equal(program,'/bin/ps');const pid=Number(args[args.indexOf('-p')+1]);assert.ok([heavy,low].includes(pid));
  if(args.includes('args='))return process.execPath+' '+path.join(root,pid===heavy?'scripts/deploy/with-heavy-deploy-lease.js':'scripts/dev/low-resource-run.js')+' --';
  assert.equal(JSON.stringify(args.slice(-2)),JSON.stringify(['-o','uid=,ppid=,pgid=,lstart=']));
  const count=(births.get(pid)||0)+1;births.set(pid,count);
  return process.getuid()+' '+(pid===low?heavy:1)+' '+pid+' Sat Oct 24 09:00:'+(changedBirth&&pid===heavy&&count>=3?'01':'00')+' 2026';
 };
 const env={AGLIT_LOW_RESOURCE_ACTIVE:'1',AGLIT_LOW_RESOURCE_LEASE_HELD:'1',AGLIT_HEAVY_DEPLOY_LOCK_ROOT:heavyRoot,AGLIT_HEAVY_DEPLOY_LEASE_OWNER_PID:String(heavy),AGLIT_LOW_RESOURCE_LOCK_ROOT:finite};
 const fakeProcess={platform:process.platform,arch:process.arch,getuid:process.getuid,geteuid:process.geteuid,ppid:low,pid:7004,execPath:process.execPath,versions:process.versions,argv:[process.execPath,path.join(root,'scripts/deploy/package-customer-mac-native-guest-archive.cjs')],env};
 const require_=name=>name==='node:child_process'?{execFileSync,spawn(){throw Error('No process may start');}}:name==='node:os'?{...os,userInfo:()=>({...os.userInfo(),homedir:home}),getPriority:()=>priority}:realRequire(name);
 require_.main=null;
 const code=old?text.replace("'scripts/deploy/with-heavy-deploy-lease.js': 'ef47733af24b32a1abffbdf011899d0c6dfa20a17b37d1e9be90b8cf879dae8a'","'scripts/deploy/with-heavy-deploy-lease.js': '57f73f6fc64b441b6d494314fa5256a59b56393bb2c694b847d5cf14a93fefc2'"):text;
 if(old)assert.notEqual(code,text,'Old-pin reproduction must change the active source pin');
 vm.runInNewContext(code,{require:require_,module:mod,exports:mod.exports,__dirname:path.dirname(path.join(root,relative)),__filename:path.join(root,relative),process:fakeProcess,Buffer,console,setTimeout,clearTimeout,setInterval,clearInterval},{filename:file});return mod.exports.admitCanonicalQueues;
}
try{
 assert.equal(process.platform,'darwin');assert.equal(pins.length,9);fs.mkdirSync(home,{recursive:true,mode:0o700});
 for(const pin of pins)write(path.join(root,pin.file),fs.readFileSync(path.join(sourceRoot,pin.file)));
 write(heavyFile,JSON.stringify({pid:heavy,family:'build',label:'isolated-readonly-fixture'}));write(finiteFile,JSON.stringify({pid:low,family:'finite'}));
 check('old pin reproduces queue refusal with actual current wrapper bytes',()=>assert.throws(()=>load(true)(root),/supervision rejected/));
 check('updated pin admits actual shipping queue function and nine real source files',()=>{const r=load()(root);assert.equal(r.heavyPid,heavy);assert.equal(r.finitePid,low);assert.equal(r.heavyRoot,heavyRoot);});
 const wrapper=path.join(root,'scripts/deploy/with-heavy-deploy-lease.js'),original=fs.readFileSync(wrapper);
 check('changed wrapper bytes still refuse',()=>{try{write(wrapper,Buffer.concat([original,Buffer.from('\n// changed fixture bytes\n')]));assert.throws(()=>load()(root),/supervision rejected/);}finally{write(wrapper,original);}});
 check('aliased wrapper file still refuses',()=>{const kept=wrapper+'.kept';fs.renameSync(wrapper,kept);try{fs.symlinkSync(kept,wrapper);assert.throws(()=>load()(root),/supervision rejected/);}finally{fs.unlinkSync(wrapper);fs.renameSync(kept,wrapper);}});
 check('wrong lease family still refuses',()=>{try{write(heavyFile,JSON.stringify({pid:heavy,family:'other',label:'isolated-readonly-fixture'}));assert.throws(()=>load()(root),/supervision rejected/);}finally{write(heavyFile,JSON.stringify({pid:heavy,family:'build',label:'isolated-readonly-fixture'}));}});
 check('unknown native ancestor still refuses',()=>{try{write(heavyFile,JSON.stringify({pid:7999,family:'build',label:'isolated-readonly-fixture'}));assert.throws(()=>load()(root),/supervision rejected/);}finally{write(heavyFile,JSON.stringify({pid:heavy,family:'build',label:'isolated-readonly-fixture'}));}});
 check('native occurrence change still refuses',()=>{changedBirth=true;try{assert.throws(()=>load()(root),/supervision rejected/);}finally{changedBirth=false;}});
 check('missing low priority still refuses',()=>{priority=0;try{assert.throws(()=>load()(root),/supervision rejected/);}finally{priority=19;}});
 check('shipping source files were not modified by fixture',()=>{for(const pin of pins)assert.equal(require('node:crypto').createHash('sha256').update(fs.readFileSync(path.join(sourceRoot,pin.file))).digest('hex'),pin.digest);});
 console.log(JSON.stringify({passed:checks.length,checks,actualShippingAdmissionFunction:true,realPrivateFilesAndSourceHashes:true,nativeProcessAndPriority:'explicit-fixture-doubles',productionQueueMutation:false,processesSpawned:0,originalDeviceAccess:false}));
}finally{fs.rmSync(base,{recursive:true});fs.rmSync(finite,{recursive:true});}
