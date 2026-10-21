'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {createOriginalWindowsPipelineCustody}=require('./original-windows-pipeline-custody.cjs');
const {executeLocalWindowsGuest}=require('../../../scripts/deploy/pipeline-local-windows-guest.cjs');
const {boundedChild}=require('../../../scripts/deploy/pipeline-windows-runtime-publisher.cjs');
const sha=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
function installerResource(directory){
 if(!path.isAbsolute(directory))throw Error('Reviewed standalone physical artifact directory required');const manifestFile=path.join(directory,'physical-pipeline-artifacts.json'),manifestBytes=fs.readFileSync(manifestFile);if(manifestBytes.length>65536)throw Error('Bounded physical artifact manifest required');const manifest=JSON.parse(manifestBytes),name='physical-pipeline-resources/original-windows-handoff-install.js.gz',pin=manifest.files?.find(item=>item.path===name);
 const file=path.join(directory,name),entry=fs.lstatSync(file);if(manifest.version!==1||manifest.kind!=='aglit-physical-pipeline-artifacts-v1'||!pin||!entry.isFile()||entry.isSymbolicLink()||entry.nlink!==1||entry.size>65536||fs.realpathSync(file).toLowerCase()!==file.toLowerCase())throw Error('Reviewed frozen native installer resource unavailable');const bytes=fs.readFileSync(file);if(bytes.length!==pin.bytes||sha(bytes)!==pin.sha256)throw Error('Frozen native installer resource differs');return {bytes,sha256:pin.sha256};
}
async function installOriginalWindowsHandoffToGuest({certificatePath,artifactDirectory}){
 const custody=createOriginalWindowsPipelineCustody({certificatePath}),resource=installerResource(artifactDirectory),capture=await custody.captureForTransfer();
 try{
  const bytes=capture.certificateBytes,base={version:1,certificateSha256:sha(bytes),totalBytes:bytes.length,guestBinding:capture.guestBinding};
  async function frame(value){capture.assert();const payload=Buffer.from(JSON.stringify(value)).toString('base64'),compressed=resource.bytes.toString('base64');
   const script="const z=require('node:zlib'),c=require('node:crypto'),M=require('node:module');const b=Buffer.from('"+compressed+"','base64');if(c.createHash('sha256').update(b).digest('hex')!=='"+resource.sha256+"')throw Error('Frozen installer mismatch');const x=new M('aglit-original-native-installer');x.filename='aglit-original-native-installer.cjs';x.paths=[];x._compile(z.gunzipSync(b).toString('utf8'),x.filename);x.exports.installOriginalWindowsHandoffFrame(JSON.parse(Buffer.from('"+payload+"','base64'))).then(v=>process.stdout.write(JSON.stringify(v))).catch(()=>{console.error('Original enrolled private receipt installation failed');process.exitCode=1});";
   if(Buffer.byteLength(script)>128000)throw Error('Reviewed native installer exceeds existing control-frame bound');
   const raw=await executeLocalWindowsGuest(capture.scope,script,(executable,args,options)=>boundedChild(executable,args,{input:options.input,env:options.env,timeout:options.timeout,maximum:8192}),{timeout:180000});capture.assert();const result=JSON.parse(raw);if(result.version!==1||result.certificateSha256!==base.certificateSha256||typeof result.complete!=='boolean')throw Error('Exact original guest installation acknowledgement required');return result;
  }
  let result=await frame({...base,action:'begin'});if(result.complete)return result;
  for(let index=result.nextIndex;index<Math.ceil(bytes.length/24576);index++){if(!Number.isInteger(index)||index<0||index>43)throw Error('Bounded native transfer position required');result=await frame({...base,action:'chunk',index,chunkBase64:bytes.subarray(index*24576,(index+1)*24576).toString('base64')});if(result.complete)return result;if(result.nextIndex!==index+1)throw Error('Original native chunk acknowledgement differs');}
  result=await frame({...base,action:'finalize'});if(!result.complete)throw Error('Original enrolled handoff installation remains incomplete');return result;
 }finally{capture.certificateBytes.fill(0);capture.close();}
}
module.exports={installOriginalWindowsHandoffToGuest};
