import type { Request, Response } from 'express';
import { createHash, createPublicKey } from 'node:crypto';
import * as path from 'node:path';
import { container } from 'tsyringe';
import Ajv from 'ajv';
import { parseManagedDeviceEnvelope, openManagedDeviceEnvelope } from '@aglit-ai/crypto/managed-device-request';
import { RUNTIME_API_ROUTE_DEFS, RUNTIME_API_COMPONENT_SCHEMAS } from '@aglit-ai/types/generated/runtime-api-types';
import { verifyThirdPartyDeviceRequest } from '../../../../public-api/src/worker/third-party-api/device-signature-auth';
import { FileStorageManager } from '../services/core/file-storage-manager';
import { folderSync } from '../services/devices/folder-sync-service';
import { readRemoteDeviceIdentity } from '../services/remote/remote-device-identity';
import { RemoteRequestReplayGuard } from '../services/remote/remote-request-replay-guard';
import { prepareRemoteChannelResponse, admitPreparedRemoteChannel } from './remote-channel-principal';
const valid=new Ajv({strict:false}).compile({...RUNTIME_API_ROUTE_DEFS.exchangeFolderSync.requestBodySchema,
  components:{schemas:RUNTIME_API_COMPONENT_SCHEMAS}});

/** This capability can exchange one enabled account folder, never operate the desktop. */
export async function authenticateAccountFolderExchange(req:Request,res:Response):Promise<boolean>{
  const route=/^\/remote-access\/api\/folder-sync\/groups\/([a-f0-9-]{36})\/exchange$/.exec(req.originalUrl||req.url);
  if(!route)return false;
  let stage='route';
  const deny=(status=403)=>{console.warn('[folder-sync] native admission denied',stage);res.status(status).json({error:'account_folder_device_scope_denied'});return true;};
  if(req.method!=='POST')return deny();
  try{
    const raw=JSON.stringify(req.body);if(raw.length>4*1024*1024)return deny();
    const envelope=parseManagedDeviceEnvelope(req.body),storage=container.resolve<FileStorageManager>('StorageManager');
    stage='group';
    const service=folderSync(storage),{registry,record}=await service.account.admission(route[1]);
    if(envelope.targetDeviceId!==record.scope.deviceId||envelope.employeeId!=='folder-sync:'+route[1]||
      envelope.path!==(req.originalUrl||req.url)||envelope.method!=='POST')return deny();
    stage='envelope';
    const keys=new Map<string,string>();
    for(const device of registry.devices){
      if(typeof device.device_id!=='string'||typeof device.public_key!=='string'||keys.has(device.device_id))return deny();
      keys.set(device.device_id,device.public_key);
    }
    const headers=new Headers();for(const [k,v]of Object.entries(req.headers))if(typeof v==='string')headers.set(k,v);
    stage='signature';
    const proof=await verifyThirdPartyDeviceRequest({request:new globalThis.Request('https://folder.invalid'+envelope.path,{method:'POST',headers}),
      expectedPath:envelope.path,bodySha256:createHash('sha256').update(raw).digest('hex'),expectedSignatureVersion:'v1',trustedPublicKeys:keys,env:{}});
    if(!proof.ok||proof.deviceId!==envelope.sourceDeviceId)return deny();
    stage='identity';
    const identity=await readRemoteDeviceIdentity(storage.userDataPath),own=keys.get(record.scope.deviceId);
    if(!own||createPublicKey(own).export({type:'spki',format:'der'}).toString('base64')!==identity.publicKey)return deny();
    stage='decrypt';
    const opened=openManagedDeviceEnvelope(envelope,identity.key.export({type:'pkcs8',format:'pem'}).toString(),{method:'POST',path:envelope.path});
    prepareRemoteChannelResponse(req,res,{kind:'managed-device',requestNonce:envelope.requestId,
      sealResponse:(payload,status)=>opened.response(payload,status)});admitPreparedRemoteChannel(req);
    stage='replay';
    const guard=new RemoteRequestReplayGuard(path.join(storage.userDataPath,'security','folder-sync-nonces'));
    await guard.cleanup();
    if(!await guard.claim(proof.deviceId,String(req.headers['x-aglit-request-nonce']),Date.now()+300000))return deny(409);
    stage='payload';
    if(!valid(opened.payload)||(opened.payload as {folder_id?:string}).folder_id!==record.folder.id)return deny(400);
    // Recheck owner, local execution and exact group binding before filesystem access.
    stage='recheck';
    const current=await service.account.admission(route[1]);
    if(JSON.stringify(current.record)!==JSON.stringify(record))return deny();
    stage='exchange';
    const result=await service.engine.exchange(record.scope,opened.payload as any);
    res.json(result);return true;
  }catch{return deny();}
}
