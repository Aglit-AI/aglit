'use strict';
const fs=require('node:fs'),path=require('node:path');
const {spawn}=require('node:child_process');

/** Only Aglit's environment selector precedes this pass-through command. */
function splitCodexArguments(args){
 let index=0;
 if(args[0]==='--environment')index=2;
 else if(args[0]?.startsWith('--environment='))index=1;
 if(args[index]!=='codex')return null;
 return{aglit:args.slice(0,index+1),codex:args.slice(index+1)};
}

async function runCodex(installation,args){
 if(!Array.isArray(args)||args.some(value=>typeof value!=='string'||value.includes('\0')))throw Error('Invalid Codex arguments');
 if(!fs.existsSync(path.join(installation.root,'installation.json')))throw Error('Run aglit init to register this computer first');
 installation.readInstallation(); // Existing owner, environment and canonical-profile admission.
 const profile=installation.profile;
 const harness=require('./native-codex-harness.cjs').resolveCodexMemoryHarness(profile);
 if(!harness)throw Error('This Aglit profile has no accepted native Codex memory harness');
 const descriptor=path.join(profile,'native-memory-backend.json');
 let stat;
 try{stat=fs.lstatSync(descriptor);}catch{throw Error('Start this Aglit profile and sign in before launching its shared-memory Codex');}
 const same=(a,b)=>process.platform==='win32'?a.toLowerCase()===b.toLowerCase():a===b;
 if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1||stat.size>4096||!same(fs.realpathSync(descriptor),descriptor)||
   process.platform!=='win32'&&(stat.uid!==process.getuid()||(stat.mode&0o077)!==0))throw Error('Original private Aglit profile descriptor required');
 const metadata=JSON.parse(fs.readFileSync(descriptor,'utf8'));
 if(metadata.version!==1||typeof metadata.ownerBinding!=='string'||!/^[a-f0-9]{64}$/.test(metadata.ownerBinding))throw Error('Signed-in Aglit profile memory backend unavailable');
 const admin=['memories','--share-global-memories','--validate-memory-harness'].includes(args[0]);
 const forwarded=admin?args:['-c','features.memories=true','-c','memories.generate_memories=true',
  '-c','memories.use_memories=true','-c','memories.dedicated_tools=true',...args];
 // A standalone child uses the profile's private IPC backend, not a parent
 // managed app-server's dynamic-tool callback. All user home/auth/cwd stay intact.
 const env={...process.env,AGLIT_CODEX_MEMORY_DESCRIPTOR:descriptor,AGLIT_CODEX_FEDERATED_MEMORY:'0'};
 const after=fs.lstatSync(descriptor);
 if(after.dev!==stat.dev||after.ino!==stat.ino||after.size!==stat.size||after.mtimeMs!==stat.mtimeMs||after.ctimeMs!==stat.ctimeMs)
  throw Error('Aglit account or profile changed before Codex launch; retry');
 await new Promise((resolve,reject)=>{
  const child=spawn(harness.command,forwarded,{stdio:'inherit',shell:false,windowsHide:true,env});
  // The foreground child already receives terminal Ctrl-C. Avoid delivering a
  // second interrupt that would turn one cancelled turn into a forced CLI exit.
  const interrupt=()=>{};
  const terminate=()=>{if(child.exitCode===null&&!child.killed)child.kill('SIGTERM');};
  const cleanup=()=>{process.removeListener('SIGINT',interrupt);process.removeListener('SIGTERM',terminate);};
  process.on('SIGINT',interrupt);process.on('SIGTERM',terminate);
  child.once('error',error=>{cleanup();reject(error);});
  child.once('exit',(code,signal)=>{cleanup();process.exitCode=code??(signal==='SIGINT'?130:signal==='SIGTERM'?143:1);resolve();});
 });
}
module.exports={splitCodexArguments,runCodex};
