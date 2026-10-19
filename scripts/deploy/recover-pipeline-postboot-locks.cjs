#!/usr/bin/env node
'use strict';
// Original Agle only. Archive exact preboot singleton evidence; never adopt a
// job, acknowledge startup, change a selector, or restart a service.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),cp=require('node:child_process');
const hash=b=>crypto.createHash('sha256').update(b).digest('hex');
const native=(exe,args)=>cp.execFileSync(exe,args,{encoding:'utf8',timeout:5000,maxBuffer:2*1024*1024,stdio:['ignore','pipe','pipe'],env:{...process.env,LC_ALL:'C'}}).trim();
const configPath=process.env.AGLIT_PIPELINE_RUNNER_CONFIG;
const root=path.resolve(__dirname,'../..');
function regular(file,max=65536){const s=fs.lstatSync(file);if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||s.uid!==process.getuid()||(s.mode&0o022)||s.size>max||fs.realpathSync(file)!==file)throw Error('Original regular-file custody unavailable');const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);try{if(stamp(fs.fstatSync(fd))!==stamp(s))throw Error('Original held-file custody changed');const b=fs.readFileSync(fd);if(b.length!==s.size||stamp(fs.fstatSync(fd))!==stamp(s)||stamp(fs.lstatSync(file))!==stamp(s))throw Error('Original file changed while read');return{b,s};}finally{fs.closeSync(fd);}}
function stamp(s){return [s.dev,s.ino,s.uid,s.mode,s.size,s.mtimeMs,s.ctimeMs].join(':');}
function absent(pid){try{process.kill(pid,0);}catch(e){if(e.code==='ESRCH')return;throw e;}throw Error('Original preboot PID exists or has been reused');}
function noHolder(file){const r=cp.spawnSync('/usr/sbin/lsof',['-t','--',file],{encoding:'utf8',timeout:5000,maxBuffer:65536});if(r.error||r.status!==1||r.stdout||r.stderr)throw Error('Original preboot evidence has a holder or unknown liveness');}
function inspect(){
 if(process.platform!=='darwin'||process.arch!=='arm64'||process.getuid()!==501||typeof configPath!=='string'||!path.isAbsolute(configPath))throw Error('Original native Agle operator required');
 const cfg=regular(configPath),config=JSON.parse(cfg.b),state=config.stateDirectory;
 if(path.dirname(configPath)!==state)throw Error('Original config/state binding required');
 const sd=fs.lstatSync(state);if(!sd.isDirectory()||sd.isSymbolicLink()||sd.uid!==process.getuid()||(sd.mode&0o077)||fs.realpathSync(state)!==state)throw Error('Original private state required');
 const device='6274c588cc041450',host='allens-macbook-pro.tailnet.ts.net',d=config.devices?.[device];
 if(d?.transport!=='local'||d.physicalHost!==host||d.guestDns!=='agle.tailnet.ts.net'||d.vmName!=='dev-base')throw Error('Original enrolled physical host required');
 const uuid=native('/usr/sbin/ioreg',['-rd1','-c','IOPlatformExpertDevice']).match(/"IOPlatformUUID"\s*=\s*"([^"]+)"/)?.[1];
 if(uuid!=='189CC2C9-A6A2-5CFA-9C9F-BE253C611F74')throw Error('Original guest hardware identity required');
 const boot=Number(native('/usr/sbin/sysctl',['-n','kern.boottime']).match(/sec = (\d+)/)?.[1])*1000;
 if(!Number.isSafeInteger(boot)||boot>Date.now()||boot<1)throw Error('Original kernel boot identity unavailable');
 const registry=JSON.parse(fs.readFileSync(path.join(require('./pipeline-package-root.cjs').pipelinePackageRoot(root),'data/managed-device-registry.json'))),registered=registry.find(x=>x.deviceId===device);
 const key=regular(path.join(require('node:os').homedir(),'Library/Application Support/Aglit AI/app-rsa-key.pem'));
 if(registered?.rolloutHostDns!==host||registered.vmName!=='dev-base'||registered.deviceIdentity?.publicKeyFingerprint!==hash(crypto.createPublicKey(key.b).export({type:'spki',format:'der'})))throw Error('Original seeded identity differs');
 const specs=[['build','build-runner.lock','pipeline-runner.cjs',['listen-builds']],['commands','command-runner.lock','pipeline-runner.cjs',[]],['inventory','inventory-runner.lock','pipeline-runner.cjs',['watch']],['resources','resource-inspector.lock','pipeline-resource-inspector.cjs',[]]];
 const entries=[];
 for(const [kind,name,script,mode]of specs){
  const selector=path.join(require('node:os').homedir(),'Library/LaunchAgents','ai.aglit.pipeline.'+kind+'.plist'),sel=regular(selector),p=JSON.parse(cp.execFileSync('/usr/bin/plutil',['-convert','json','-o','-','-'],{input:sel.b,encoding:'utf8',timeout:5000}));
  const args=p.ProgramArguments,sourceRoot=typeof args?.[1]==='string'?path.resolve(path.dirname(args[1]),'../..'):null;
  if(p.Label!=='ai.aglit.pipeline.'+kind||args?.length!==2+mode.length||mode.some((v,i)=>args[i+2]!==v)||path.basename(args[1])!==script||p.EnvironmentVariables?.AGLIT_PIPELINE_RUNNER_CONFIG!==configPath||fs.realpathSync(args[0])!==fs.realpathSync(process.execPath))throw Error('Original registered selector required');
  const source=native('git',['-C',sourceRoot,'rev-parse','HEAD']);
  if(sourceRoot!==path.join(require('./pipeline-build-lane.cjs').pipelineRoot(config),'release-tooling','runner-'+source,'source')||native('git',['-C',sourceRoot,'status','--porcelain','--untracked-files=no'])||!require('./pipeline-source-owner.cjs').sourceOwnerMatches(config,sourceRoot,JSON.parse(regular(path.join(path.dirname(sourceRoot),'source-owner.json')).b)))throw Error('Original immutable selected source required');
  const file=path.join(state,name);
  if(!fs.existsSync(file))throw Error('Exact original singleton lock unavailable; inspect current service rather than replay');
  const v=regular(file,32),text=v.b.toString();if(!/^[1-9][0-9]{0,9}$/.test(text)||v.s.mtimeMs>=boot||v.s.birthtimeMs>=boot)throw Error('Singleton evidence is not strictly preboot');
  const pid=Number(text);absent(pid);noHolder(file);
  entries.push({kind,file,pid,source,selector,selectorSha256:hash(sel.b),sha256:hash(v.b),stamp:stamp(v.s)});
 }
 const socket=path.join(state,'native-recovery.sock');
 if(fs.existsSync(socket)){
  const s=fs.lstatSync(socket);if(!s.isSocket()||s.isSymbolicLink()||s.uid!==process.getuid()||(s.mode&0o077)||s.mtimeMs>=boot||s.birthtimeMs>=boot||fs.realpathSync(socket)!==socket)throw Error('Local operator socket is current or unknown');noHolder(socket);entries.push({kind:'operator-socket',file:socket,stamp:stamp(s)});
 }
 const credentials=['commandCredentialPath','buildCredentialPath','ingressCredentialPath'].map(k=>hash(regular(config[k],32768).b));
 return{kind:'aglit-original-postboot-lock-recovery-v1',version:1,source:native('git',['-C',root,'rev-parse','HEAD']),deviceId:device,physicalHost:host,guestHardwareUuid:uuid,boot,configPath,configSha256:hash(cfg.b),credentialDigests:credentials,entries};
}
const args=process.argv.slice(2);
const plan=inspect();
if(!args.length){console.log(JSON.stringify({...plan,planDigest:hash(JSON.stringify(plan)),applied:false}));return;}
if(args.length!==2||args[0]!=='--apply'||args[1]!==hash(JSON.stringify(plan)))throw Error('Exact reviewed postboot plan digest required');
const state=path.dirname(configPath),owner=path.join(state,'.postboot-lock-recovery-owner');fs.mkdirSync(owner,{mode:0o700});
let completed=false;
try{
 if(JSON.stringify(inspect())!==JSON.stringify(plan))throw Error('Original postboot plan changed');
 const archive=path.join(state,'postboot-'+plan.boot+'-'+crypto.randomUUID());fs.mkdirSync(archive,{mode:0o700});
 fs.writeFileSync(path.join(archive,'intent.json'),JSON.stringify(plan)+'\n',{flag:'wx',mode:0o600});
 for(const item of plan.entries){
  if(stamp(fs.lstatSync(item.file))!==item.stamp)throw Error('Preboot evidence changed before archive');if(item.pid)absent(item.pid);noHolder(item.file);
  const destination=path.join(archive,path.basename(item.file));fs.renameSync(item.file,destination);
  if(stamp(fs.lstatSync(destination)).split(':').slice(0,6).join(':')!==item.stamp.split(':').slice(0,6).join(':')||item.sha256&&hash(fs.readFileSync(destination))!==item.sha256)throw Error('Archived original evidence changed');
 }
 const receipt={...plan,archive,applied:true,finishedAt:Date.now(),authority:'exact preboot singleton custody only; no service restart, selector change, job ACK or qualification'};
 fs.writeFileSync(path.join(archive,'receipt.json'),JSON.stringify(receipt)+'\n',{flag:'wx',mode:0o600});completed=true;console.log(JSON.stringify(receipt));
}finally{if(completed)fs.rmdirSync(owner);}
