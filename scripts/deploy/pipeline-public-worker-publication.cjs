'use strict';
// Native publication evidence only. A job state or prose log cannot settle an
// upload; the original successful child and independent HTTPS verification do.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const schema=require('./pipeline-public-worker-publication.schema.json');
const {snapshotRemoteUi}=require('../../packages/public-api/infra/scripts/verify-remote-ui.cjs');
const hash=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
const workers={'wrangler.toml':'aglit-public-api','wrangler-notification.toml':'aglit-notification-capabilities','wrangler-subdomain-proxy.toml':'aglit-subdomain-proxy'};
function validate(value,rule=schema){
 if(rule.anyOf){for(const candidate of rule.anyOf)try{validate(value,candidate);return;}catch{}throw Error('Invalid native publication union');}
 if(Object.hasOwn(rule,'const')&&value!==rule.const||rule.enum&&!rule.enum.includes(value))throw Error('Invalid native publication constant');
 const type=value===null?'null':Array.isArray(value)?'array':Number.isSafeInteger(value)?'integer':typeof value;
 if(rule.type&&rule.type!==type)throw Error('Invalid native publication type');
 if(type==='string'&&(rule.pattern&&!new RegExp(rule.pattern).test(value)||rule.maxLength&&value.length>rule.maxLength))throw Error('Invalid native publication string');
 if(type==='integer'&&rule.minimum!==undefined&&value<rule.minimum)throw Error('Invalid native publication timestamp');
 if(type==='array'){if(value.length<(rule.minItems??0)||value.length>(rule.maxItems??Infinity))throw Error('Unbounded native publication collection');for(const item of value)validate(item,rule.items);}
 if(type==='object'){if(rule.required.some(k=>!Object.hasOwn(value,k))||Object.keys(value).some(k=>!Object.hasOwn(rule.properties,k)))throw Error('Unknown or missing native publication fields');for(const[k,v]of Object.entries(value))validate(v,rule.properties[k]);}
}
function readRegular(file,privateFile=false){
 const before=fs.lstatSync(file),maximum=1048576;
 if(!before.isFile()||before.isSymbolicLink()||before.nlink!==1||before.size>maximum||privateFile&&((before.mode&0o077)||process.getuid&&before.uid!==process.getuid()))throw Error('Original publication custody unavailable');
 const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
 try{const bytes=Buffer.alloc(maximum+1);let count=0,n;while(count<bytes.length&&(n=fs.readSync(fd,bytes,count,bytes.length-count,null))>0)count+=n;
  const after=fs.fstatSync(fd);if(count>maximum||count!==before.size||after.ino!==before.ino||after.dev!==before.dev||after.size!==before.size||after.mtimeMs!==before.mtimeMs||after.ctimeMs!==before.ctimeMs)throw Error('Original publication evidence changed');return bytes.subarray(0,count);
 }finally{fs.closeSync(fd);}
}
function workerBinding(root,config){
 if(!Object.hasOwn(workers,config))throw Error('Unexpected native worker configuration');
 if(process.env.CLOUDFLARE_ACCOUNT_ID&&process.env.CLOUDFLARE_ACCOUNT_ID!=='8ccd8a0c0c37fbe50594937c55680004')throw Error('Native worker account override changed');
 const bytes=readRegular(path.join(root,'packages/public-api',config)),text=bytes.toString();
 if(text.match(/^name\s*=\s*"([^"]+)"/m)?.[1]!==workers[config]||text.match(/^account_id\s*=\s*"([^"]+)"/m)?.[1]!=='8ccd8a0c0c37fbe50594937c55680004')throw Error('Original worker/account binding changed');
 return{config,name:workers[config],accountId:'8ccd8a0c0c37fbe50594937c55680004',configSha256:hash(bytes)};
}
function verifyPublication(proof,{root,jobId,source,createdAt=0,verifyAssets=false}){
 validate(proof);
 if(proof.jobId!==jobId||proof.source!==source||proof.startedAt<createdAt-120000||proof.verifiedAt<proof.startedAt||proof.verifiedAt>Date.now()+120000)throw Error('Original publication identity or time changed');
 if(new Set(proof.workers.map(w=>w.config)).size!==3)throw Error('Incomplete original worker publication');
 for(const w of proof.workers){const expected=workerBinding(root,w.config);if(Object.entries(expected).some(([k,v])=>w[k]!==v)||w.completedAt<proof.startedAt||w.completedAt>proof.verifiedAt)throw Error('Original native worker completion changed');}
 // Production asset bytes are checked while writing the native proof. Later
 // readers bind that protected proof; source restoration may remove its chunks.
 if(new Set(proof.uiAssets.map(a=>a.asset)).size!==proof.uiAssets.length)throw Error('Duplicate original verified UI assets');
 if(verifyAssets){
  const actual=snapshotRemoteUi(path.join(root,'packages/public-api/remote-access-dist'));
  if(actual.length!==proof.uiAssets.length||actual.some(a=>!proof.uiAssets.some(p=>p.asset===a.asset&&p.sha256===a.sha256)))throw Error('Original verified UI bytes changed');
 }
 return proof;
}
function writePublication({root,file,jobId,source,startedAt,verifiedAt,workers:completed,uiAssets}){
 const proof={version:1,kind:'aglit-native-public-worker-publication-v1',jobId,source,resourceId:'public-worker',startedAt,verifiedAt,workers:completed,uiAssets};
 verifyPublication(proof,{root,jobId,source,verifyAssets:true});
 fs.writeFileSync(file,JSON.stringify(proof)+'\n',{flag:'wx',mode:0o600});return proof;
}
function readPublication(file,context){return verifyPublication(JSON.parse(readRegular(file,true)),context);}
function publicationSettlement({workspace,sourceRoot,job,completion,resourceReceipt}){
 if(job.listenerUpdateOnly||job.resourceId!=='public-worker'||completion?.job?.state!=='succeeded')return null;
 const bytes=readRegular(path.join(workspace.outputs,'resource-receipt.json'),true),receipt=JSON.parse(bytes),digest=hash(bytes),ack=completion.job;
 if(receipt.jobId!==job.id||receipt.sha!==job.sha||receipt.resourceId!=='public-worker'||ack.id!==job.id||ack.sha!==job.sha||ack.resourceId!=='public-worker'||resourceReceipt?.receiptDigest!==digest||ack.resourceReceipt?.receiptDigest!==digest)throw Error('Acknowledged original publication receipt changed');
 verifyPublication(receipt.publicationProof,{root:sourceRoot,jobId:job.id,source:job.sha,createdAt:job.createdAt});
 return{kind:'aglit-authoritative-resource-settlement-v1',jobId:job.id,source:job.sha,resourceId:'public-worker',outcome:'settled-success',receiptDigest:digest,verifiedAt:Date.now()};
}
module.exports={workerBinding,writePublication,readPublication,publicationSettlement};
