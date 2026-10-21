'use strict';
// Standalone, frozen installer delivered only over the existing enrolled/pinned
// original physical-host -> guest channel. No API route accepts these actions.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const files=require('../../../scripts/deploy/package-receipt-files.cjs');
const nativeFiles=require('../../../scripts/deploy/pipeline-windows-private.cjs');
const receipt=require('./original-windows-handoff-receipt.cjs');
const sha=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
function read(file,max=2097152){const bytes=nativeFiles.heldPrivateBytes(file,max);return {record:JSON.parse(bytes)};}
function write(file,value){const bytes=Buffer.from(JSON.stringify(value)+'\n'),prior=files.read(file);if(prior)files.replace(file,bytes,prior);else files.exclusive(file,bytes);}
async function installOriginalWindowsHandoffFrame(input){
 if(!input||input.version!==1||!['begin','chunk','finalize'].includes(input.action)||!/^[a-f0-9]{64}$/.test(input.certificateSha256||'')||!Number.isInteger(input.totalBytes)||input.totalBytes<1||input.totalBytes>1048576)throw Error('Bounded original native handoff frame required');
 const allowed=['version','action','certificateSha256','totalBytes','guestBinding',...(input.action==='chunk'?['index','chunkBase64']:[])];if(Object.keys(input).some(key=>!allowed.includes(key)))throw Error('Closed native handoff frame required');
 receipt.assertOriginalGuest(input.guestBinding);const authorize=async()=>receipt.assertOriginalGuest(input.guestBinding),root=receipt.originalWindowsHandoffDirectory();await nativeFiles.ensurePrivateDirectory(root,authorize);
 const finalFile=receipt.installedOriginalWindowsHandoffFile();
 if(fs.existsSync(finalFile)){const prior=read(finalFile),parsed=receipt.parseInstalledPacket(prior.record);if(prior.record.certificateSha256!==input.certificateSha256||JSON.stringify(prior.record.guestBinding)!==JSON.stringify(input.guestBinding)||parsed.bytes.length!==input.totalBytes)throw Error('Existing original handoff receipt must be preserved');return {version:1,certificateSha256:input.certificateSha256,complete:true};}
 const staging=path.join(root,'incoming-'+input.certificateSha256);await nativeFiles.ensurePrivateDirectory(staging,authorize);const manifestFile=path.join(staging,'manifest.json');
 if(input.action==='begin'){
  if(fs.existsSync(manifestFile)){const value=read(manifestFile).record;if(value.certificateSha256!==input.certificateSha256||value.totalBytes!==input.totalBytes||JSON.stringify(value.guestBinding)!==JSON.stringify(input.guestBinding))throw Error('Original native staged binding differs');return {version:1,certificateSha256:input.certificateSha256,complete:false,nextIndex:value.nextIndex};}
  write(manifestFile,{version:1,certificateSha256:input.certificateSha256,totalBytes:input.totalBytes,guestBinding:input.guestBinding,nextIndex:0,receivedBytes:0});return {version:1,certificateSha256:input.certificateSha256,complete:false,nextIndex:0};
 }
 const manifest=read(manifestFile).record;if(manifest.certificateSha256!==input.certificateSha256||manifest.totalBytes!==input.totalBytes||JSON.stringify(manifest.guestBinding)!==JSON.stringify(input.guestBinding)||!Number.isInteger(manifest.nextIndex)||manifest.nextIndex<0||manifest.nextIndex>44)throw Error('Original native transfer manifest differs');
 if(input.action==='chunk'){
  if(!Number.isInteger(input.index)||input.index<0||input.index>43||typeof input.chunkBase64!=='string'||input.chunkBase64.length>32768)throw Error('Bounded native certificate chunk required');const bytes=Buffer.from(input.chunkBase64,'base64');if(bytes.length<1||bytes.length>24576||bytes.toString('base64')!==input.chunkBase64)throw Error('Canonical native certificate chunk required');
  const file=path.join(staging,String(input.index).padStart(3,'0')+'.chunk');
  if(input.index<manifest.nextIndex){const prior=files.read(file);if(!prior||!prior.bytes.equals(bytes))throw Error('Retained native certificate chunk differs');return {version:1,certificateSha256:input.certificateSha256,complete:false,nextIndex:manifest.nextIndex};}
  if(input.index!==manifest.nextIndex||manifest.receivedBytes+bytes.length>manifest.totalBytes)throw Error('Native certificate chunks must remain ordered');
  if(fs.existsSync(file)){const prior=files.read(file);if(!prior||!prior.bytes.equals(bytes))throw Error('Original staged chunk occurrence differs');}else files.exclusive(file,bytes);
  manifest.receivedBytes+=bytes.length;manifest.nextIndex++;write(manifestFile,manifest);return {version:1,certificateSha256:input.certificateSha256,complete:false,nextIndex:manifest.nextIndex};
 }
 if(manifest.receivedBytes!==manifest.totalBytes)throw Error('Original native certificate transfer is incomplete');const chunks=[];for(let i=0;i<manifest.nextIndex;i++){const held=files.read(path.join(staging,String(i).padStart(3,'0')+'.chunk'));if(!held||held.bytes.length>24576)throw Error('Original native certificate chunk unavailable');chunks.push(held.bytes);}const bytes=Buffer.concat(chunks);if(bytes.length!==manifest.totalBytes||sha(bytes)!==manifest.certificateSha256)throw Error('Original native certificate transfer digest differs');
 const certificate=JSON.parse(bytes),packet={version:1,kind:'aglit-installed-original-windows-handoff-v1',certificateSha256:input.certificateSha256,certificateBase64:bytes.toString('base64'),owner:certificate.owner,guestBinding:input.guestBinding,installedAt:new Date().toISOString()};receipt.parseInstalledPacket(packet);await authorize();files.exclusive(finalFile,Buffer.from(JSON.stringify(packet)+'\n'));
 return {version:1,certificateSha256:input.certificateSha256,complete:true};
}
async function main(){let size=0,chunks=[];for await(const chunk of process.stdin){size+=chunk.length;if(size>65536)throw Error('Bounded installer input required');chunks.push(chunk);}const result=await installOriginalWindowsHandoffFrame(JSON.parse(Buffer.concat(chunks)));process.stdout.write(JSON.stringify(result));}
if(require.main===module)main().catch(()=>{console.error('Original private native handoff installation failed');process.exitCode=1;});
module.exports={installOriginalWindowsHandoffFrame};
