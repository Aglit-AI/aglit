#!/usr/bin/env node
'use strict';
// Real native process/retention lifecycle. Only error/race negatives use explicit
// in-memory collaborators; no shipping authority or test toggle is exported.
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const {spawn,execFileSync}=require('node:child_process'),{once}=require('node:events'),Module=require('node:module'),vm=require('node:vm');
const source=path.resolve(__dirname,'../../packages/pipeline-app/src/pipeline-controller-custody.cjs');
if(process.argv[2]==='child'){
 const custody=require(source),retention=process.argv[3]==='controller'?custody.createControllerParentRetention():null;
 (async()=>{
  if(retention)await retention.retain({pid:process.pid});
  process.send({ready:true,pid:process.pid});
  process.on('message',async command=>{if(command==='close'){if(retention)await retention.close();process.exit(0);}if(command==='crash')process.exit(7);});
 })().catch(error=>{console.error(error);process.exit(1);});
}else if(process.argv[2]!=='isolated'){
 const home=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'aglit-dead-controller-')));
 const child=spawn(process.execPath,[__filename,'isolated'],{env:{...process.env,HOME:home},stdio:'inherit'});
 child.on('exit',(code,signal)=>{if(signal||code)process.exitCode=code||1;});
}else{
 (async()=>{
  const custody=require(source),native=require('../../packages/pipeline-app/scripts/package-cd-dispatcher.cjs');
  const directory=path.join(os.homedir(),'.aglit-ai/pipelines/device/controller-parents');
  const cases=[],children=new Set();
  const check=(name,value)=>{if(!value)throw Error(name);cases.push(name);};
  async function child(kind){
   const c=spawn(process.execPath,[__filename,'child',kind],{env:process.env,stdio:['ignore','ignore','inherit','ipc']});children.add(c);
   const [ready]=await once(c,'message');if(!ready.ready)throw Error('Child readiness');return c;
  }
  async function end(c,command){const done=once(c,'exit');c.send(command);await done;children.delete(c);}
  function compile(bytes,overrides={}){
   const module={exports:{}};const actual=Module.createRequire(source);
   const require=name=>name==='../scripts/package-cd-dispatcher.cjs'&&overrides.identity?{nativeProcessIdentity:overrides.identity}:name==='node:fs'&&overrides.fs?overrides.fs:actual(name);
   vm.runInNewContext(bytes,{require,module,exports:module.exports,process:overrides.process||process,Buffer,console},{filename:source});return module.exports;
  }
  try{
   const ordinary=await child('ordinary'),deadPid=ordinary.pid;
   check('actual live noncontroller has no retention',custody.controllerParentRetainsGeneration(deadPid)===false);
   await end(ordinary,'close');
   check('actual exited child has no native birth',!native.nativeProcessIdentity(deadPid).birth);
   const old=execFileSync('git',['show','e7db3d3686c6d9b24ef37e623d82dd4b6a430831:packages/pipeline-app/src/pipeline-controller-custody.cjs'],{cwd:path.dirname(source),encoding:'utf8'});
   check('baseline reproduces exited noncontroller retained',compile(old).controllerParentRetainsGeneration(deadPid)===true);
   check('actual absent parent with absent directory clears only custody guard',custody.controllerParentRetainsGeneration(deadPid)===false);
   const held=await child('controller'),heldPid=held.pid;
   check('actual live controller held record retains',custody.controllerParentRetainsGeneration(heldPid)===true);
   await end(held,'crash');
   check('actual crashed controller held record still retains',custody.controllerParentRetainsGeneration(heldPid)===true);
   const closed=await child('controller'),closedPid=closed.pid;await end(closed,'close');
   check('actual closed controller parent clears custody guard',custody.controllerParentRetainsGeneration(closedPid)===false);
   const birth='historical-different-birth',filename=path.join(directory,deadPid+'-'+crypto.createHash('sha256').update(birth).digest('hex')+'.json');
   fs.writeFileSync(filename,JSON.stringify({version:1,parent:{pid:deadPid,birth},phase:'held',worker:null}),{mode:0o600});
   check('absent reused PID with different historical held birth retains',custody.controllerParentRetainsGeneration(deadPid)===true);
   fs.writeFileSync(filename,JSON.stringify({version:1,parent:{pid:deadPid,birth},phase:'closed'}));
   check('exact hash-bound historical closed record clears guard',custody.controllerParentRetainsGeneration(deadPid)===false);
   fs.writeFileSync(filename,JSON.stringify({version:1,parent:{pid:deadPid,birth:birth+'-changed'},phase:'closed'}));
   check('historical birth hash mismatch retains',custody.controllerParentRetainsGeneration(deadPid)===true);fs.unlinkSync(filename);
   fs.writeFileSync(filename,'{}',{mode:0o600});check('malformed historical record retains',custody.controllerParentRetainsGeneration(deadPid)===true);fs.unlinkSync(filename);
   fs.symlinkSync(path.join(directory,'unrelated'),filename);check('historical symlink retains',custody.controllerParentRetainsGeneration(deadPid)===true);fs.unlinkSync(filename);
   const bytes=fs.readFileSync(source,'utf8');
   check('unknown native probe exception retains',compile(bytes,{identity:()=>{throw Error('native probe failed');}}).controllerParentRetainsGeneration(deadPid)===true);
   const fakeProcess=kill=>({getuid:process.getuid.bind(process),platform:process.platform,kill});
   check('permission-denied native absence probe retains',compile(bytes,{identity:()=>({pid:deadPid,birth:null}),process:fakeProcess(()=>{const e=Error('permission');e.code='EPERM';throw e;})}).controllerParentRetainsGeneration(deadPid)===true);
   check('PID reuse during missing-birth probe retains',compile(bytes,{identity:()=>({pid:deadPid,birth:null}),process:fakeProcess(()=>true)}).controllerParentRetainsGeneration(deadPid)===true);
   const closedRecord=JSON.stringify({version:1,parent:{pid:deadPid,birth},phase:'closed'});
   fs.writeFileSync(filename,closedRecord,{mode:0o600});let directoryReads=0;
   const changingFile={...fs,lstatSync(file){if(file===directory&&++directoryReads===2)fs.writeFileSync(filename,JSON.stringify({version:1,parent:{pid:deadPid,birth},phase:'held',worker:null}));return fs.lstatSync(file);}};
   check('same-name in-place closed to held mutation retains',compile(bytes,{fs:changingFile}).controllerParentRetainsGeneration(deadPid)===true);
   fs.writeFileSync(filename,closedRecord);directoryReads=0;
   const changingDirectory={...fs,lstatSync(file){if(file===directory&&++directoryReads===2)fs.chmodSync(directory,0o755);return fs.lstatSync(file);}};
   check('directory permission mutation during scan retains',compile(bytes,{fs:changingDirectory}).controllerParentRetainsGeneration(deadPid)===true);fs.chmodSync(directory,0o700);fs.unlinkSync(filename);
   fs.writeFileSync(filename,closedRecord,{mode:0o600});let reads=0;
   const swappingPath={...fs,readSync(...args){if(++reads===2){fs.renameSync(filename,filename+'.original');fs.symlinkSync(filename+'.original',filename);}return fs.readSync(...args);}};
   check('named path swapped to symlink during final held read retains',compile(bytes,{fs:swappingPath}).controllerParentRetainsGeneration(deadPid)===true);
   fs.unlinkSync(filename);fs.renameSync(filename+'.original',filename);reads=0;
   const growingFile={...fs,readSync(...args){if(++reads===2)fs.writeFileSync(filename,Buffer.alloc(65536,32));return fs.readSync(...args);}};
   check('oversize mutation during final bounded held read retains',compile(bytes,{fs:growingFile}).controllerParentRetainsGeneration(deadPid)===true);fs.unlinkSync(filename);
   for(const invalidBirth of ['x'.repeat(97),'native\nbirth']){
    const file=path.join(directory,deadPid+'-'+crypto.createHash('sha256').update(invalidBirth).digest('hex')+'.json');
    fs.writeFileSync(file,JSON.stringify({version:1,parent:{pid:deadPid,birth:invalidBirth},phase:'closed'}),{mode:0o600});
    check('invalid historical birth retains '+(invalidBirth.length>96?'length':'control'),custody.controllerParentRetainsGeneration(deadPid)===true);fs.unlinkSync(file);
   }
   check('Windows missing native birth remains conservative',compile(bytes,{identity:()=>({pid:deadPid,birth:null}),process:{...fakeProcess(()=>{throw Error('must not probe');}),platform:'win32'}}).controllerParentRetainsGeneration(deadPid)===true);
   check('Linux missing native birth remains conservative',compile(bytes,{identity:()=>({pid:deadPid,birth:null}),process:{...fakeProcess(()=>{throw Error('must not probe');}),platform:'linux'}}).controllerParentRetainsGeneration(deadPid)===true);
   fs.chmodSync(directory,0o755);check('unprotected historical directory retains',custody.controllerParentRetainsGeneration(deadPid)===true);fs.chmodSync(directory,0o700);
   check('invalid PID never signals process group',custody.controllerParentRetainsGeneration(0)===true);
   console.log(JSON.stringify({passed:cases.length,cases,nativePlatform:process.platform,isolatedHome:os.homedir(),publicReleaseClaim:false},null,2));
  }finally{for(const c of children){c.kill('SIGTERM');await once(c,'exit');}}
 })().catch(error=>{console.error(error);process.exitCode=1;});
}
