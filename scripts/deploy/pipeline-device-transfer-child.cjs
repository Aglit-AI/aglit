'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),{execFileSync}=require('node:child_process');
const {copyPipelineToDevice}=require('./pipeline-device-copy.cjs');
const [directory,transferId]=process.argv.slice(2),root=path.resolve(__dirname,'../..');
if(process.argv.length!==4||!path.isAbsolute(directory||'')||!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(transferId||''))throw Error('Original Pipeline transfer child required');
const canonical=path.join(os.homedir(),'.aglit-ai/deploy/aglit-ai/.deploy-locks');
if(process.env.AGLIT_HEAVY_DEPLOY_LOCK_ROOT&&process.env.AGLIT_HEAVY_DEPLOY_LOCK_ROOT!==canonical)throw Error('Canonical machine lease required');
const ownerFile=path.join(canonical,'build.lease/owner.json'),st=fs.lstatSync(ownerFile),owner=JSON.parse(fs.readFileSync(ownerFile));
if(!st.isFile()||st.isSymbolicLink()||st.uid!==process.getuid()||(st.mode&0o022)||st.size>32768||owner.pid!==process.ppid||Number(process.env.AGLIT_HEAVY_DEPLOY_LEASE_OWNER_PID)!==process.ppid||owner.family!=='build'||owner.label!=='pipeline-device-transfer-'+transferId||!execFileSync('/bin/ps',['-p',String(process.ppid),'-o','args='],{encoding:'utf8',timeout:5000,maxBuffer:32768}).includes(path.join(root,'scripts/deploy/with-heavy-deploy-lease.js')))throw Error('Original machine lease custody required');
const config=JSON.parse(require('./pipeline-device-files.cjs').regular(process.env.AGLIT_PIPELINE_RUNNER_CONFIG)),capacity=fs.statfsSync(directory,{bigint:true});
if(path.dirname(path.dirname(directory))!==path.join(config.stateDirectory,'device-service')||capacity.bavail*capacity.bsize<BigInt(Math.max(25000000000,Number(config.minimumBuildFreeBytes)||0)))throw Error('Original Pipeline transfer capacity is unavailable');
const pending=new Map();let buffer='',started=false,closed=false;
const emit=value=>process.stdout.write('[PipelineTransferIPC]'+JSON.stringify(value)+'\n');
function finish(code,value){if(closed)return;closed=true;clearTimeout(deadline);for(const p of pending.values()){clearTimeout(p.timer);p.reject(Error('Transfer child closed'));}pending.clear();process.stdout.write('[PipelineTransferIPC]'+JSON.stringify(value)+'\n',()=>{process.stdin.destroy();process.exitCode=code;});}
function requestAuthority(body){if(closed)return Promise.reject(Error('Original transfer closed'));return new Promise((resolve,reject)=>{const id=require('node:crypto').randomUUID(),timer=setTimeout(()=>{pending.delete(id);reject(Error('Original authority response unconfirmed'));},20000);pending.set(id,{resolve,reject,timer});emit({type:'request',id,body});});}
let deadline=setTimeout(()=>finish(1,{type:'failed'}),30000);
process.stdin.on('data',chunk=>{
 buffer+=chunk.toString();if(Buffer.byteLength(buffer)>9*1024*1024)return finish(1,{type:'failed'});
 let at;while((at=buffer.indexOf('\n'))>=0){const line=buffer.slice(0,at);buffer=buffer.slice(at+1);let value;try{value=JSON.parse(line);}catch{return finish(1,{type:'failed'});}
  if(value.type==='start'&&!started&&Object.keys(value).join(',')==='type'){
   started=true;clearTimeout(deadline);deadline=setTimeout(()=>finish(1,{type:'failed'}),20*60*1000);
   void copyPipelineToDevice({directory,transferId,requestAuthority}).then(seal=>finish(0,{type:'complete',seal}),()=>finish(1,{type:'failed'}));
  }else if(value.type==='response'&&Object.keys(value).sort().join(',')==='body,id,status,type'){
   const p=pending.get(value.id);if(p){clearTimeout(p.timer);pending.delete(value.id);value.status===200?p.resolve(value.body):p.reject(Error('Original Pipeline authority rejected transfer'));}
  }else return finish(1,{type:'failed'});
 }
});
process.stdin.on('end',()=>finish(1,{type:'failed'}));process.stdin.on('error',()=>finish(1,{type:'failed'}));
emit({type:'prepared',transferId});
