'use strict';
const fs=require('node:fs'),path=require('node:path');
const stamp=stat=>[stat.dev,stat.ino,stat.uid,stat.mode,stat.nlink,stat.size,stat.mtimeMs,stat.ctimeMs].join(':');
function readCommandState(file,environment){
 let before;try{before=fs.lstatSync(file);}catch(error){if(error.code==='ENOENT')return null;throw error;}
 if(!path.isAbsolute(file)||!before.isFile()||before.isSymbolicLink()||before.nlink!==1||before.size>65536||typeof process.getuid==='function'&&(before.uid!==process.getuid()||before.mode&0o077))throw Error('Private bounded command result required');
 const fd=fs.openSync(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));let value;
 try{if(stamp(before)!==stamp(fs.fstatSync(fd)))throw Error('Command result changed');const bytes=process.platform==='win32'?require('../../../scripts/deploy/pipeline-windows-private.cjs').heldPrivateBytes(file,65536):fs.readFileSync(fd);if(bytes.length>65536||stamp(before)!==stamp(fs.fstatSync(fd))||stamp(before)!==stamp(fs.lstatSync(file)))throw Error('Command result changed');value=JSON.parse(bytes);}finally{fs.closeSync(fd);}
 if(!value||value.version!==1||Object.keys(value).some(key=>!['version','message','pending'].includes(key))||value.pending!==undefined&&typeof value.pending!=='boolean'||typeof value.message!=='string'||Buffer.byteLength(value.message)>32768)throw Error('Bounded versioned command result required');
 return {pending:value.pending===true,result:redactPipelineResult({message:value.message,truncated:false},environment)};
}
function readCommandResult(file,environment){return readCommandState(file,environment)?.result||null;}
function validatePipelineResult(value){if(!value||typeof value.message!=='string'||Buffer.byteLength(value.message)>32768||typeof value.truncated!=='boolean'||Object.keys(value).some(key=>!['message','truncated'].includes(key)))throw Error('Invalid pipeline return message');return {message:value.message,truncated:value.truncated};}
function redactPipelineResult(input,environment=process.env){
 const value=validatePipelineResult(input);
 // Match package-cd-command-log's credential policy without its per-line log
 // budget or injected newlines: the bounded return message is structured data.
 const secrets=[...new Set(Object.entries(environment)
  .filter(([name])=>/(?:TOKEN|SECRET|PASSWORD|CREDENTIAL|PRIVATE_KEY|API_KEY|ACCESS_KEY)/i.test(name))
  .flatMap(([,item])=>String(item).split(/\r?\n/))
  .filter(item=>item.length>=4&&item.length<=8192))].sort((a,b)=>b.length-a.length);
 let privateBlock=false;
 const message=value.message.split(/(\r\n|\r|\n)/).map((line,index)=>{
  if(index%2)return line;
  let text=line.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g,'').replace(/[\x00-\x08\x0b-\x1f\x7f]/g,'');
  if(secrets.length>256)return '[Output omitted: credential redaction limit exceeded]';
  if(privateBlock){if(/-----END (?:[A-Z ]+ )?PRIVATE KEY-----/.test(text))privateBlock=false;return '[redacted private key output]';}
  if(/-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----/.test(text)){privateBlock=true;return '[redacted private key output]';}
  for(const secret of secrets)text=text.split(secret).join('[REDACTED]');
  if(/(?:authorization\s*[:=]|(?:["']?(?:token|secret|access[_-]?token|refresh[_-]?token|client[_-]?secret|api[_-]?key|private[_-]?key|password|credential)["']?)\s*[:=])/i.test(text))return '[redacted credential output]';
  return text.replace(/\b(?:sk-[A-Za-z0-9_-]{8,}|gh[pousr]_[A-Za-z0-9_]{12,}|github_pat_[A-Za-z0-9_]{12,}|pcd_[A-Za-z0-9_-]{20,})\b/g,'[REDACTED]')
   .replace(/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,'[REDACTED]')
   .replace(/\b(?:Bearer|Basic)\s+[A-Za-z0-9_.+/=-]{8,}/gi,'[REDACTED]')
   .replace(/(https?:\/\/)[^\s/@]+:[^\s/@]+@/gi,'$1[REDACTED]@')
   .replace(/([?&](?:token|key|signature|x-amz-signature|x-goog-signature)=)[^&\s]+/gi,'$1[REDACTED]');
 }).join('');
 if(Buffer.byteLength(message)>32768)return {message:'[Output omitted: redacted result exceeds limit]',truncated:true};
 return {message,truncated:value.truncated};
}
module.exports={readCommandState,readCommandResult,validatePipelineResult,redactPipelineResult};
