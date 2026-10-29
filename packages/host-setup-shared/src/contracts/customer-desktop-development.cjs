'use strict';
// Shared by the original Host source transport and its enrolled guest receiver.
// Self contained so the exact parser can run over the original private SSH link.
function parseDevelopmentGeneration(value){
 const crypto=require('node:crypto'),zlib=require('node:zlib'),sha=b=>crypto.createHash('sha256').update(b).digest('hex');
 const fail=()=>{throw Error('A complete public Desktop development generation is required')};
 const closed=(v,k)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).sort().join(',')===k;
 const hash=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
 const sourcePath=p=>typeof p==='string'&&p.length<=512&&/^(?:desktop-app\/|types\/schema\/)[A-Za-z0-9_./-]+$/.test(p)&&
  !p.split('/').some(s=>!s||s==='.'||s==='..'||s==='node_modules'||s==='bin'||s==='runtime'||s.startsWith('.env'))&&
  !/\.(?:node|dylib|so|dll|exe|map)$/.test(p);
 if(!closed(value,'files,generationSha256,kind,manifest')||value.kind!=='aglit-desktop-source-generation-v1'||!hash(value.generationSha256)||
  !closed(value.manifest,'files,kind,sourceCommit,sourceSha256')||value.manifest.kind!=='aglit-desktop-source-generation-manifest-v1'||
  !/^[a-f0-9]{40}$/.test(value.manifest.sourceCommit)||!hash(value.manifest.sourceSha256)||!Array.isArray(value.files)||
  !Array.isArray(value.manifest.files)||value.files.length<1||value.files.length>2048||value.files.length!==value.manifest.files.length)fail();
 let expanded=0,compressed=0,previous='',worker,workerBytes;
 const rows=[],paths=new Set();
 for(let i=0;i<value.files.length;i++){
  const row=value.files[i],meta=value.manifest.files[i];
  if(!closed(meta,'bytes,path,sha256')||!closed(row,'base64,bytes,compressedBytes,compressedSha256,path,sha256')||!sourcePath(row.path)||row.path<=previous||
   !Number.isSafeInteger(row.bytes)||row.bytes<0||row.bytes>64*1024**2||!hash(row.sha256)||!hash(row.compressedSha256)||
   !Number.isSafeInteger(row.compressedBytes)||row.compressedBytes<1||row.compressedBytes>32*1024**2||typeof row.base64!=='string'||row.base64.length>44*1024**2||
   meta.path!==row.path||meta.bytes!==row.bytes||meta.sha256!==row.sha256)fail();
  if(paths.has(row.path.toLowerCase()))fail();paths.add(row.path.toLowerCase());
  if((expanded+=row.bytes)>128*1024**2||(compressed+=row.compressedBytes)>32*1024**2)fail();previous=row.path;
  const input=Buffer.from(row.base64,'base64');if(input.length!==row.compressedBytes||input.toString('base64')!==row.base64||sha(input)!==row.compressedSha256)fail();
  const bytes=zlib.inflateRawSync(input,{maxOutputLength:Math.max(1,row.bytes)});if(bytes.length!==row.bytes||sha(bytes)!==row.sha256)fail();
  if(row.path==='desktop-app/customer-development-worker.json'){if(bytes.length>4096)fail();worker=JSON.parse(bytes.toString('utf8'));}
  if(row.path==='desktop-app/electron/customer-mac-guest-worker.js')workerBytes={path:'electron/customer-mac-guest-worker.js',bytes:row.bytes,sha256:row.sha256};
  rows.push({path:row.path,bytes:row.bytes,sha256:row.sha256});
 }
 const manifest={kind:'aglit-desktop-source-generation-manifest-v1',sourceCommit:value.manifest.sourceCommit,sourceSha256:value.manifest.sourceSha256,files:rows};
 if(sha(JSON.stringify(manifest))!==value.generationSha256||!rows.some(r=>r.path==='desktop-app/electron/main.js')||!rows.some(r=>r.path==='desktop-app/electron/runtime-supervisor.js')||
  !closed(worker,'files,kind,source,sourceSha256')||worker.kind!=='aglit-development-customer-worker-v1'||worker.source!==manifest.sourceCommit||worker.sourceSha256!==manifest.sourceSha256||
  !Array.isArray(worker.files)||worker.files.length!==1||JSON.stringify(worker.files[0])!==JSON.stringify(workerBytes))fail();
 return{kind:value.kind,generationSha256:value.generationSha256,manifest,files:value.files};
}
module.exports={parseDevelopmentGeneration};
