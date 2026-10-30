'use strict';
// Cold transport only. A verified copy never grants producer retirement.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {spawn}=require('node:child_process');
const schema=require('./pipeline-cold-archive.schema.json');
const transport=require('./pipeline-original-host-capacity.cjs');
const hash=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
const json=value=>Buffer.from(JSON.stringify(value)+'\n');
const need=(value,message)=>{if(!value)throw Error(message);};
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const stamp=s=>[s.dev,s.ino,s.mode,s.uid,s.gid,s.nlink,s.size,s.birthtimeNs,s.mtimeNs,s.ctimeNs].map(String);
function manifest(value){
 const rule=schema.properties.manifest;
 need(value&&typeof value==='object'&&!Array.isArray(value)&&same(Object.keys(value).sort(),rule.required.slice().sort()),'Closed cold-payload manifest required');
 const result={};
 for(const key of rule.required){
  const r=rule.properties[key],v=value[key];
  need(r.const===undefined||v===r.const,'Unknown cold-payload protocol');
  need(!r.enum||r.enum.includes(v),'Unknown cold-payload producer');
  if(r.pattern)need(typeof v==='string'&&new RegExp(r.pattern).test(v),'Original cold-payload digest/identity required');
  if(r.type==='integer')need(Number.isSafeInteger(v)&&v>=r.minimum&&v<=r.maximum,'Bounded cold-payload bytes required');
  if(r.type==='string')need(typeof v==='string'&&(r.minLength===undefined||v.length>=r.minLength)&&(r.maxLength===undefined||v.length<=r.maxLength),'Bounded original restore path required');
  result[key]=v;
 }
 need(!/[\0\r\n]/.test(result.restorePath)&&(/^(?:\/|[A-Za-z]:\\)/.test(result.restorePath)),'Absolute original restore path required');
 return Object.freeze(result);
}
function heldPayload(file,bytes){
 need(path.isAbsolute(file)&&path.resolve(file)===file&&fs.realpathSync(file)===file,'Canonical cold-payload file required');
 const named=fs.lstatSync(file,{bigint:true});
 need(named.isFile()&&!named.isSymbolicLink()&&named.nlink===1n&&named.size===BigInt(bytes)&&!(named.mode&0o077n)&&(!process.getuid||named.uid===BigInt(process.getuid())),'Private original cold-payload file required');
 const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
 const unchanged=()=>need(same(stamp(fs.fstatSync(fd,{bigint:true})),stamp(named))&&same(stamp(fs.lstatSync(file,{bigint:true})),stamp(named)),'Cold-payload inode/bytes changed');
 try{unchanged();return {fd,unchanged};}catch(error){fs.closeSync(fd);throw error;}
}
async function digestHeld(held,expected){
 const digest=crypto.createHash('sha256');let count=0;
 for await(const piece of fs.createReadStream(null,{fd:held.fd,start:0,autoClose:false})){count+=piece.length;need(count<=expected.payloadBytes,'Cold-payload length changed');digest.update(piece);}
 held.unchanged();need(count===expected.payloadBytes&&digest.digest('hex')===expected.payloadSha256,'Cold-payload full digest mismatch');
}
async function transfer({config,action,manifest:input,payload}){
 const m=manifest(input),manifestSha256=hash(json(m)),route=transport.coldArchiveCommand(config),b=route.binding;
 const request={kind:schema.properties.kind.const,version:1,action,deviceId:b.deviceId,physicalHost:b.physicalHost,vmName:b.vmName,manifest:m,manifestSha256};
 need(['put','verify','get'].includes(action)&&json(request).length<=65536,'Bounded original archive request required');
 let held,restoreFd,partial;
 if(action==='put'){held=heldPayload(payload,m.payloadBytes);try{await digestHeld(held,m);}catch(error){fs.closeSync(held.fd);throw error;}}
 if(action==='get'){
  need(path.isAbsolute(m.restorePath)&&path.resolve(m.restorePath)===m.restorePath&&fs.realpathSync(path.dirname(m.restorePath))===path.dirname(m.restorePath),'Original restore parent must already exist');
  const capacity=fs.statfsSync(path.dirname(m.restorePath),{bigint:true});need(capacity.bavail*capacity.bsize>=10000000000n+BigInt(m.payloadBytes),'Original restore capacity would consume the 10 GB reserve');
  try{fs.lstatSync(m.restorePath);throw Error('Original restore target exists; preserved');}catch(error){if(error.code!=='ENOENT')throw error;}
  partial=m.restorePath+'.cold-restore-'+m.operationId;
  restoreFd=fs.openSync(partial,fs.constants.O_RDWR|fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_NOFOLLOW,0o600);
 }
 const assertBinding=()=>{const current=transport.coldArchiveCommand(config);need(same(current.binding,b)&&current.helperSha256===route.helperSha256,'Original archive transport binding or helper changed');};
 let receipt;
 try{
  receipt=await new Promise((resolve,reject)=>{
   let buffer=Buffer.alloc(0),stderr=0,ready=false,verified=false,inputStream,error,received=0,escalation,closeDeadline,nativeClosed=false;
   const digest=crypto.createHash('sha256');
   const child=spawn('/usr/bin/ssh',route.args,{stdio:['pipe','pipe','pipe']});
   const stop=cause=>{
    error ||= cause;inputStream?.destroy();child.stdin.destroy();child.kill('SIGTERM');
    if(nativeClosed)return;
    if(escalation===undefined)escalation=setTimeout(()=>child.kill('SIGKILL'),5000);
    if(closeDeadline===undefined)closeDeadline=setTimeout(()=>{
     clearTimeout(timer);clearInterval(bindingTimer);child.stdout.destroy();child.stderr.destroy();child.unref();
     reject(Object.assign(Error('Original archive SSH closure unconfirmed; original and staged custody preserved'),{nativeClosureUnconfirmed:true}));
    },10000);
   };
   const timer=setTimeout(()=>stop(Error('Original-host archive transfer deadline; preserve original custody')),30*60*1000);
   const bindingTimer=setInterval(()=>{try{assertBinding();}catch(cause){stop(cause);}},1000);
   child.once('error',cause=>{error ||= cause;});
   child.stdin.on('error',cause=>{error ||= cause;});
   child.stderr.on('data',piece=>{stderr+=piece.length;stop(Error('Original-host archive transfer unavailable; preserve original custody'));});
   const bytes=piece=>{
    received+=piece.length;need(received<=m.payloadBytes,'Restore payload exceeds original length');digest.update(piece);
    const capacity=fs.statfsSync(partial,{bigint:true});need(capacity.bavail*capacity.bsize>=10000000000n+BigInt(piece.length),'Original restore reserve reached; staging preserved');
    let offset=0;while(offset<piece.length){const count=fs.writeSync(restoreFd,piece,offset,piece.length-offset);need(count>0,'Restore staging write failed');offset+=count;}
   };
   child.stdout.on('data',piece=>{try{
    if(error)return;
    if(action==='get'&&verified){bytes(piece);return;}
    buffer=Buffer.concat([buffer,piece]);const firstNewline=buffer.indexOf(10);need(firstNewline<0?buffer.length<=65536:firstNewline<=65536,'Bounded original archive response required');
    for(;;){const newline=buffer.indexOf(10);if(newline<0)break;
     const line=buffer.subarray(0,newline);buffer=buffer.subarray(newline+1);const value=JSON.parse(line.toString('utf8'));
     if(value.state==='ready'){
      need(action==='put'&&!ready&&!verified&&same(Object.keys(value).sort(),['manifestSha256','offset','prefixSha256','state'])&&value.manifestSha256===manifestSha256&&Number.isSafeInteger(value.offset)&&value.offset>=0&&value.offset<=m.payloadBytes&&/^[a-f0-9]{64}$/.test(value.prefixSha256),'Original archive readiness changed');
      held.unchanged();assertBinding();ready=true;
      // Prove the entire staged prefix against the still-held original before
      // sending any suffix. Unknown staging is preserved, never reset remotely.
      (async()=>{
       const prefix=crypto.createHash('sha256');let count=0;
       if(value.offset){
        inputStream=fs.createReadStream(null,{fd:held.fd,start:0,end:value.offset-1,autoClose:false});
        for await(const piece of inputStream){need(!error,'Original archive transfer stopped');count+=piece.length;prefix.update(piece);}
       }
       need(!error&&count===value.offset&&prefix.digest('hex')===value.prefixSha256,'Original archive staged prefix differs; original and staging preserved');
       held.unchanged();assertBinding();
       if(value.offset===m.payloadBytes){child.stdin.end();return;}
       inputStream=fs.createReadStream(null,{fd:held.fd,start:value.offset,autoClose:false});inputStream.on('error',stop);inputStream.pipe(child.stdin);
      })().catch(stop);
     }else{
      need(!verified&&same(Object.keys(value).sort(),['receipt','state'])&&value.state==='verified','Original archive verification required');
      const r=value.receipt;
      need(r&&same(Object.keys(r).sort(),['archivePath','containerCustodySha256','deviceId','kind','manifestSha256','payloadBytes','payloadSha256','physicalHost','restorePath','sourceRetirementAuthorized','verifiedAt','version','vmName'].sort())&&r.kind==='aglit-original-host-archive-verified-v1'&&r.version===1&&r.deviceId===b.deviceId&&r.physicalHost===b.physicalHost&&r.vmName===b.vmName&&r.manifestSha256===manifestSha256&&r.payloadSha256===m.payloadSha256&&r.payloadBytes===m.payloadBytes&&r.restorePath===m.restorePath&&r.sourceRetirementAuthorized===false&&/^[a-f0-9]{64}$/.test(r.containerCustodySha256)&&Number.isSafeInteger(r.verifiedAt)&&r.verifiedAt>0&&typeof r.archivePath==='string'&&r.archivePath.endsWith('/pipeline-cold-artifacts/'+b.deviceId+'/objects/'+m.payloadSha256+'.payload'),'Original archive receipt binding changed');
      receipt=Object.freeze(r);verified=true;if(action==='put'&&!ready)child.stdin.end();
      if(action==='get'&&buffer.length){bytes(buffer);buffer=Buffer.alloc(0);break;}
     }
    }
   }catch(cause){stop(cause);}});
   child.once('close',(code,signal)=>{
    nativeClosed=true;
    clearTimeout(timer);clearInterval(bindingTimer);clearTimeout(escalation);clearTimeout(closeDeadline);
    inputStream?.destroy();
    try{
     if(error)throw error;
     need(code===0&&!signal&&!stderr&&verified&&buffer.length===0,'Original archive native transfer closure unavailable');
     assertBinding();held?.unchanged();
     if(action==='get')need(received===m.payloadBytes&&digest.digest('hex')===m.payloadSha256,'Restored payload full digest mismatch');
     resolve(receipt);
    }catch(cause){error ||= cause;reject(cause);}
   });
   child.stdin.write(json(request));if(action!=='put')child.stdin.end();
  });
  if(action==='get'){
   fs.fsyncSync(restoreFd);const heldRestore=fs.fstatSync(restoreFd,{bigint:true}),named=fs.lstatSync(partial,{bigint:true});
   need(same(stamp(heldRestore),stamp(named))&&heldRestore.nlink===1n&&heldRestore.size===BigInt(m.payloadBytes),'Original restore staging changed');
   const stagedHash=crypto.createHash('sha256'),stagedBuffer=Buffer.alloc(1024*1024);let stagedBytes=0,stagedCount;
   while((stagedCount=fs.readSync(restoreFd,stagedBuffer,0,stagedBuffer.length,stagedBytes))>0){stagedBytes+=stagedCount;need(stagedBytes<=m.payloadBytes,'Restore staging exceeds original length');stagedHash.update(stagedBuffer.subarray(0,stagedCount));}
   need(stagedBytes===m.payloadBytes&&stagedHash.digest('hex')===m.payloadSha256&&same(stamp(heldRestore),stamp(fs.fstatSync(restoreFd,{bigint:true})))&&same(stamp(heldRestore),stamp(fs.lstatSync(partial,{bigint:true}))),'Restored staging full digest or native identity changed');
   // Exclusive publication never replaces a target that appeared during transfer.
   fs.linkSync(partial,m.restorePath);
   const linked=fs.fstatSync(restoreFd,{bigint:true});
   need(linked.nlink===2n&&same(stamp(linked),stamp(fs.lstatSync(partial,{bigint:true})))&&same(stamp(linked),stamp(fs.lstatSync(m.restorePath,{bigint:true}))),'Exclusive restore publication inode differs');
   fs.unlinkSync(partial);
   const published=fs.fstatSync(restoreFd,{bigint:true});
   need(published.nlink===1n&&same(stamp(published),stamp(fs.lstatSync(m.restorePath,{bigint:true}))),'Published restore inode changed');
   const parent=fs.openSync(path.dirname(m.restorePath),fs.constants.O_RDONLY);try{fs.fsyncSync(parent);}finally{fs.closeSync(parent);}
  }
  return {manifest:m,manifestSha256,receipt,helperSha256:route.helperSha256,sourceRetirementAuthorized:false};
 }finally{if(held)fs.closeSync(held.fd);if(restoreFd!==undefined)fs.closeSync(restoreFd);}
}
module.exports={archivePayload:options=>transfer({...options,action:'put'}),verifyArchive:options=>transfer({...options,action:'verify'}),restorePayload:options=>transfer({...options,action:'get'}),validateManifest:manifest};
