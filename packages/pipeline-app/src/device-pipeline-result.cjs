'use strict';
const fs=require('node:fs'),path=require('node:path');
const {commandLog}=require('../scripts/package-cd-command-log.cjs');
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
function validatePipelineResult(value){if(!value||typeof value.message!=='string'||value.message.length>49152||typeof value.truncated!=='boolean'||Object.keys(value).some(key=>!['message','truncated'].includes(key)))throw Error('Invalid pipeline return message');return {message:value.message,truncated:value.truncated};}
function redactPipelineResult(input,environment){const value=validatePipelineResult(input),logger=commandLog({environment});logger.feed('stdout',Buffer.from(value.message));logger.finish(true);const snapshot=logger.snapshot();return {message:snapshot.chunks.map(chunk=>chunk.text).join(''),truncated:value.truncated||snapshot.truncated};}
module.exports={readCommandState,readCommandResult,validatePipelineResult,redactPipelineResult};
