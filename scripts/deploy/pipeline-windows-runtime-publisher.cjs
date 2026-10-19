'use strict';
// Read-only publisher/file admission. No provisioning, key generation, config
// change, task launch, job claim, publication or caller-selected signature body.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),{spawn}=require('node:child_process');
const sha=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
const publisherSchema=require('./pipeline-windows-runtime-publisher.schema.json');
const stamp=s=>[s.dev,s.ino,s.nlink,s.size,s.mtimeMs,s.ctimeMs].join(':');
function closed(v,keys){if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).sort().join(',')!==[...keys].sort().join(','))throw Error('Closed Windows publisher input required');}
function windowsPath(file){if(typeof file!=='string'||file.length>4096||!/^[A-Za-z]:\\/.test(file)||path.win32.resolve(file)!==file||/[\x00-\x1f\x7f"<>|?*]/.test(file)||file.slice(3).split('\\').some(p=>!p||/[.: ]$/.test(p)||p.includes(':')||p==='.'||p==='..'))throw Error('Canonical original Windows path required');return file;}
function nativeOnly(){if(process.platform!=='win32'||process.arch!=='x64')throw Error('Native Windows publisher required');}
function verifyWindowsRuntimePublisherProof(proof){
 closed(proof,publisherSchema.required);for(const[k,rule]of Object.entries(publisherSchema.properties)){const v=proof[k];if(rule.const!==undefined&&v!==rule.const||rule.type==='string'&&(typeof v!=='string'||rule.maxLength&&v.length>rule.maxLength||rule.pattern&&!new RegExp(rule.pattern).test(v))||rule.type==='integer'&&(!Number.isSafeInteger(v)||v<rule.minimum))throw Error('Invalid closed Windows publisher proof');}
 const key=crypto.createPublicKey(proof.publicKey);if(key.asymmetricKeyType!=='ed25519'||sha(key.export({type:'spki',format:'der'}))!==proof.keyId)throw Error('Actual Windows publisher public identity differs');
 const body=Buffer.from('aglit-windows-runtime-publisher-v1\n'+proof.configurationDigest+'\n'+proof.keyId+'\n'+proof.challenge);
 if(!crypto.verify(null,body,key,Buffer.from(proof.signature,'base64')))throw Error('Windows publisher challenge signature differs');return true;
}
function readHeld(file,maximum){windowsPath(file);const st=fs.lstatSync(file);if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1||st.size<1||st.size>maximum||fs.realpathSync(file).toLowerCase()!==file.toLowerCase())throw Error('Bounded original Windows file required');const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);let bytes;
 try{bytes=Buffer.alloc(st.size+1);let count=0;while(count<bytes.length){const n=fs.readSync(fd,bytes,count,bytes.length-count,count);if(!n)break;count+=n;}if(count!==st.size||stamp(fs.fstatSync(fd))!==stamp(st)||stamp(fs.lstatSync(file))!==stamp(st))throw Error('Original Windows bytes changed');return{file,fd,bytes:bytes.subarray(0,count),digest:sha(bytes.subarray(0,count)),assert(){if(stamp(fs.fstatSync(fd))!==stamp(st)||stamp(fs.lstatSync(file))!==stamp(st))throw Error('Original Windows file occurrence changed');}};}catch(error){if(bytes)bytes.fill(0);fs.closeSync(fd);throw error;}}
// Isolate existing synchronous NTFS custody in an owned child. The parent can
// renew socket/job leases; the child's output contains hashes, never key/token bytes.
async function admitWindowsFiles(rows,{privateFiles=true,configurationPath=null}={}){
 nativeOnly();const maximum=privateFiles?65536:1048576;
 if(!Array.isArray(rows)||!rows.length||rows.length>12||rows.some(r=>!r||typeof r.file!=='string'||!Buffer.isBuffer(r.bytes)||r.bytes.length>maximum)||new Set(rows.map(r=>r.file.toLowerCase())).size!==rows.length||typeof privateFiles!=='boolean')throw Error('Bounded native Windows custody required');
 // Only the explicitly selected original config uses protected-file custody:
 // its file DACL is private even though its existing parent is intentionally broader.
 // Every other private row still requires the held private-parent batch proof.
 const configurationIndex=configurationPath===null?-1:rows.findIndex(r=>r.file.toLowerCase()===windowsPath(configurationPath).toLowerCase());
 if(configurationPath!==null&&(!privateFiles||configurationIndex<0))throw Error('Exact protected Windows configuration required');
 const request={files:rows.map(r=>windowsPath(r.file)),privateFiles,maximum,configurationIndex};
 const program=`'use strict';const c=require(${JSON.stringify(path.join(__dirname,'customer-controller-windows-custody.cjs'))}),crypto=require('node:crypto');let s='';process.stdin.on('data',b=>{s+=b;if(s.length>65536)process.exit(1)});process.stdin.on('end',()=>{let buffers=[];try{const r=JSON.parse(s);if(r.privateFiles){if(r.configurationIndex>=0)buffers[r.configurationIndex]=c.heldProtectedWindowsFileBytes(r.files[r.configurationIndex],65536);const indexes=r.files.map((_,i)=>i).filter(i=>i!==r.configurationIndex);if(indexes.length){const privateBuffers=c.heldPrivateWindowsBatch(indexes.map(i=>r.files[i]),65536);indexes.forEach((i,j)=>{buffers[i]=privateBuffers[j]});}}else{for(const f of r.files)buffers.push(c.heldBytes(f,r.maximum));}process.stdout.write(JSON.stringify(buffers.map(b=>crypto.createHash('sha256').update(b).digest('hex'))));}catch{process.stderr.write('Native file custody unavailable');process.exitCode=1;}finally{for(const b of buffers)if(b)b.fill(0);}});`;
 const env={SystemRoot:'C:\\Windows',WINDIR:'C:\\Windows',PATH:'C:\\Windows\\System32',PSModulePath:'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\Modules'};
 for(const name of ['TEMP','TMP'])if(process.env[name])env[name]=windowsPath(process.env[name]);
 // The canonical worker owns its native 120s timeout/closure. Give it time to
 // settle that child before our independent outer failure boundary expires.
 const raw=await boundedChild(process.execPath,['-e',program],{input:JSON.stringify(request),env,timeout:privateFiles?(configurationIndex>=0&&rows.length>1?260000:130000):rows.length*30000+10000,maximum:4096});
 const values=JSON.parse(raw);if(!Array.isArray(values)||values.length!==rows.length||values.some((v,i)=>v!==rows[i].digest))throw Error('Native Windows bytes differ from held originals');for(const row of rows)row.assert();
}
function boundedChild(executable,args,{input,env,timeout=15000,maximum=8192,busyExitCode=undefined}){return new Promise((resolve,reject)=>{
 const child=spawn(executable,args,{env,windowsHide:true,stdio:['pipe','pipe','pipe']});let output='',size=0,failed=false,cancelled=false,killTimer;
 const cancel=()=>{if(cancelled)return;cancelled=true;failed=true;try{child.kill('SIGTERM');}catch{}killTimer=setTimeout(()=>{try{child.kill('SIGKILL');}catch{}},2000);};const timer=setTimeout(cancel,timeout);
 child.stdin.on('error',()=>{});child.stderr.resume();child.stdout.on('data',b=>{size+=b.length;if(size>maximum)cancel();else output+=b.toString('utf8');});
 // A post-spawn error (including failed kill) is not process closure. Keep the
 // escalation and settle exclusively on close; spawn failures also emit close.
 child.once('error',()=>{failed=true;if(child.pid)cancel();});child.once('close',code=>{clearTimeout(timer);clearTimeout(killTimer);if(!failed&&busyExitCode===75&&code===75)reject(Object.assign(Error('Original Windows listener still has native children'),{code:'AGLIT_WINDOWS_CHILD_BUSY'}));else if(failed||code!==0)reject(Error('Owned native Windows probe failed or timed out'));else resolve(output);});child.stdin.end(input);
 });}
async function admitWindowsExecutable(file,expected){
 nativeOnly();windowsPath(file);if(typeof expected!=='string'||!/^[a-f0-9]{64}$/.test(expected))throw Error('Frozen Windows executable required');
 const program=`'use strict';const c=require(${JSON.stringify(path.join(__dirname,'customer-controller-windows-custody.cjs'))}),crypto=require('node:crypto');let s='';process.stdin.on('data',b=>{s+=b;if(s.length>8192)process.exit(1)});process.stdin.on('end',()=>{let bytes;try{const r=JSON.parse(s);bytes=c.heldBytes(r.file,134217728);process.stdout.write(crypto.createHash('sha256').update(bytes).digest('hex'));}catch{process.stderr.write('Canonical Windows executable unavailable');process.exitCode=1;}finally{if(bytes)bytes.fill(0);}});`;
 const env={SystemRoot:'C:\\Windows',WINDIR:'C:\\Windows',PATH:'C:\\Windows\\System32',PSModulePath:'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\Modules'};for(const name of ['TEMP','TMP'])if(process.env[name])env[name]=windowsPath(process.env[name]);
 if(await boundedChild(process.execPath,['-e',program],{input:JSON.stringify({file}),env,timeout:45000,maximum:128})!==expected)throw Error('Original Windows executable changed');
}
async function inspectWindowsRuntimePublisher(options){
 closed(options,['configurationPath','configurationDigest']);nativeOnly();windowsPath(options.configurationPath);if(!/^[a-f0-9]{64}$/.test(options.configurationDigest))throw Error('Frozen Windows configuration required');
 const held=[];try{
  const configuration=readHeld(options.configurationPath,65536);held.push(configuration);if(configuration.digest!==options.configurationDigest)throw Error('Original Windows configuration changed');const config=JSON.parse(configuration.bytes);
  if(!config.runtimeRelease||typeof config.runtimeRelease.signingKeyPath!=='string')throw Error('Existing protected Windows runtime publisher setup required');
  const key=readHeld(config.runtimeRelease.signingKeyPath,16000);held.push(key);await admitWindowsFiles(held,{configurationPath:options.configurationPath});
  const privateKey=crypto.createPrivateKey(key.bytes);if(privateKey.asymmetricKeyType!=='ed25519')throw Error('Existing Ed25519 runtime publisher required');
  const publicKey=crypto.createPublicKey(privateKey),keyId=sha(publicKey.export({type:'spki',format:'der'})),challenge=crypto.randomBytes(32).toString('hex');
  const body=Buffer.from('aglit-windows-runtime-publisher-v1\n'+configuration.digest+'\n'+keyId+'\n'+challenge),signature=crypto.sign(null,body,privateKey);
  if(!crypto.verify(null,body,publicKey,signature))throw Error('Actual private runtime publisher challenge failed');
  const proof={kind:'aglit-windows-runtime-publisher-v1',configurationDigest:configuration.digest,keyId,publicKey:publicKey.export({type:'spki',format:'pem'}),challenge,signature:signature.toString('base64'),checkedAt:Date.now()};
  verifyWindowsRuntimePublisherProof(proof);
  for(const row of held)row.assert();const originals=held.map(row=>({file:row.file,digest:row.digest,maximum:row===key?16000:65536}));
  return Object.freeze({proof:Object.freeze(proof),async assertUnchanged(){const fresh=[];try{for(const original of originals){const row=readHeld(original.file,original.maximum);fresh.push(row);if(row.digest!==original.digest)throw Error('Original Windows publisher/configuration changed');}await admitWindowsFiles(fresh,{configurationPath:options.configurationPath});}finally{for(const row of fresh){row.bytes.fill(0);fs.closeSync(row.fd);}}}});
 }finally{for(const row of held){row.bytes.fill(0);fs.closeSync(row.fd);}}
}
module.exports={inspectWindowsRuntimePublisher,verifyWindowsRuntimePublisherProof,admitWindowsFiles,admitWindowsExecutable,readHeld,boundedChild,windowsPath};
