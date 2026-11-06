const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {readPrivate}=require('./private-files.cjs');
async function connectDevice(file){
 const config=JSON.parse(readPrivate(path.resolve(file)));
 if(!config||Object.keys(config).some(k=>!['serverOrigin','deviceId','localPort','identityFile','allowLoopbackHttp','trustedCaFile'].includes(k))||typeof config.serverOrigin!=='string'||typeof config.deviceId!=='string'||!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(config.deviceId)||!Number.isSafeInteger(config.localPort)||config.localPort<1024||config.localPort>65535||typeof config.identityFile!=='string'||config.allowLoopbackHttp!==undefined&&typeof config.allowLoopbackHttp!=='boolean')throw Error('invalid_connector_config');
 const origin=new URL(config.serverOrigin);
 if(origin.origin!==config.serverOrigin||origin.username||origin.password||(origin.protocol!=='https:'&&!(config.allowLoopbackHttp&&origin.protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(origin.hostname))))throw Error('invalid_connector_config');
 const key=crypto.createPrivateKey(readPrivate(path.resolve(config.identityFile)));
 if(key.asymmetricKeyType!=='rsa'||key.asymmetricKeyDetails.modulusLength<2048)throw Error('invalid_connector_identity');
 const ca=config.trustedCaFile?readPrivate(path.resolve(config.trustedCaFile)):undefined;
 const {startDeviceRelay}=require('../../host-setup-shared/src/remote-relay/connector.cjs');
 const relay=startDeviceRelay({...config,ca,sign:payload=>crypto.sign('RSA-SHA256',payload,key).toString('base64'),onState:connected=>{if(connected)console.log('Aglit outbound device relay connected.');}});
 const stop=()=>relay.stop();process.once('SIGINT',stop);process.once('SIGTERM',stop);process.once('disconnect',stop);
 const message=value=>{if(value?.kind==='aglit-server-stop-v1')stop();};process.on('message',message);
 try{await relay.done;}finally{process.removeListener('SIGINT',stop);process.removeListener('SIGTERM',stop);process.removeListener('disconnect',stop);process.removeListener('message',message);}
}
module.exports={connectDevice};
