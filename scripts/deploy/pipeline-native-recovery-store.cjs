'use strict';
// The original private bridge owns these native jobs. They do not rewrite cloud
// releases, infer publication success, or pretend an inspection executed repair.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {validate}=require('./pipeline-native-recovery-contract.cjs');
const jobSchema=require('../../packages/types/schema/pipeline-native-recovery-job.schema.json');
const hash=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
function read(file,maximum=65536,privateFile=true){
 const before=fs.lstatSync(file);
 if(!before.isFile()||before.isSymbolicLink()||before.nlink!==1||before.uid!==process.getuid()||(before.mode&(privateFile?0o077:0o022))||before.size>maximum)throw Error('Native recovery file custody unavailable');
 const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
 try{const bytes=Buffer.alloc(maximum+1);let count=0,n;while(count<bytes.length&&(n=fs.readSync(fd,bytes,count,bytes.length-count,null))>0)count+=n;
  const stamp=s=>JSON.stringify(['dev','ino','uid','mode','nlink','size','mtimeMs','ctimeMs'].map(k=>s[k]));
  if(count!==before.size||count>maximum||stamp(fs.fstatSync(fd))!==stamp(before)||stamp(fs.lstatSync(file))!==stamp(before))throw Error('Native recovery file changed');return bytes.subarray(0,count);
 }finally{fs.closeSync(fd);}
}
function directory(dir){const s=fs.lstatSync(dir);if(!s.isDirectory()||s.isSymbolicLink()||fs.realpathSync(dir)!==dir||s.uid!==process.getuid()||(s.mode&0o077))throw Error('Native recovery directory custody unavailable');}
function openStore(config){
 directory(config.stateDirectory);const root=path.join(config.stateDirectory,'native-recovery');
 try{fs.mkdirSync(root,{mode:0o700});}catch(e){if(e.code!=='EEXIST')throw e;}directory(root);
 const jobFile=id=>{if(!/^[a-f0-9-]{36}$/.test(id))throw Error('Invalid native repair job');return path.join(root,id+'.json');};
 const get=id=>{const value=JSON.parse(read(jobFile(id)));validate(value,jobSchema);if(value.id!==id)throw Error('Invalid native repair record');return value;};
 const write=(file,job)=>{const fd=fs.openSync(file,'wx',0o600);try{fs.writeFileSync(fd,JSON.stringify(job)+'\n');fs.fsyncSync(fd);}finally{fs.closeSync(fd);}};
 const syncDirectory=()=>{const fd=fs.openSync(root,'r');try{fs.fsyncSync(fd);}finally{fs.closeSync(fd);}};
 const save=(job,exclusive=false)=>{validate(job,jobSchema);const file=jobFile(job.id);if(exclusive){write(file,job);syncDirectory();return;}
  const prior=get(job.id);if(prior.revision+1!==job.revision||prior.deviceId!==job.deviceId||prior.physicalHost!==job.physicalHost||prior.source!==job.source||prior.actor.userId!==job.actor.userId||prior.requestId!==job.requestId||prior.targetJobId!==job.targetJobId||prior.targetUpdatedAt!==job.targetUpdatedAt||prior.targetDigest!==job.targetDigest||JSON.stringify(prior.publicationContinuation)!==JSON.stringify(job.publicationContinuation))throw Error('Native repair revision changed');
  const temporary=file+'.'+crypto.randomUUID()+'.tmp';write(temporary,job);fs.renameSync(temporary,file);syncDirectory();
 };
 const list=()=>{const names=fs.readdirSync(root).filter(n=>/^[a-f0-9-]{36}\.json$/.test(n));if(names.length>100)throw Error('Native repair history limit reached');return names.map(n=>get(n.slice(0,-5))).sort((a,b)=>b.createdAt-a.createdAt);};
 const transaction=fn=>{const lock=path.join(root,'claim.lock'),fd=fs.openSync(lock,'wx',0o600);try{return fn();}finally{const held=fs.fstatSync(fd);fs.closeSync(fd);const now=fs.lstatSync(lock);if(now.dev===held.dev&&now.ino===held.ino)fs.unlinkSync(lock);}};
 const publicJob=job=>{const {lease,credentialDigests,configDigest,sourceRoot,...value}=job;return value;};
 return{root,get,save,list,transaction,publicJob,jobFile};
}
module.exports={openStore,read,directory,hash};
