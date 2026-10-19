'use strict';
const http=require('node:http'),path=require('node:path'),fs=require('node:fs');
const {endpoint,regular}=require('./pipeline-device-files.cjs');
/** Adopt only the already installed, verified original listener source. */
async function updateDeviceEngine(config,sourceRoot=path.resolve(__dirname,'../..')){
 if(process.platform!=='darwin'||!fs.existsSync(path.join(config.stateDirectory,'device-service/endpoint.json')))return;
 const service=endpoint(config);if(service.epoch===null)return;
 const body=JSON.stringify({sourceRoot});
 return new Promise((resolve,reject)=>{
  const req=http.request({socketPath:service.socketPath,path:'/engine',method:'POST',headers:{Authorization:'Bearer '+regular(config.buildCredentialPath,32768).toString().trim(),'x-aglit-pipeline-ingress':regular(config.ingressCredentialPath,32768).toString().trim(),'Content-Type':'application/json','Content-Length':Buffer.byteLength(body)},timeout:20000},res=>{let text='';res.on('data',chunk=>{text+=chunk.toString();if(text.length>4096)req.destroy(Error('Bounded engine receipt required'));});res.on('end',()=>{if(res.statusCode!==200)return reject(Error('Original engine update awaits verified listener completion'));try{resolve(JSON.parse(text));}catch{reject(Error('Original engine receipt unavailable'));}});});
  req.on('error',reject);req.on('timeout',()=>req.destroy(Error('Original engine update outcome unconfirmed')));req.end(body);
 });
}
module.exports={updateDeviceEngine};
