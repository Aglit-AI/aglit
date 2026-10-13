const test=require('node:test');const assert=require('node:assert/strict');const fs=require('node:fs');const os=require('node:os');const path=require('node:path');const Module=require('node:module');const crypto=require('node:crypto');const ts=require('typescript');
require.extensions['.ts']=(m,f)=>m._compile(ts.transpileModule(fs.readFileSync(f,'utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,experimentalDecorators:true,esModuleInterop:true}}).outputText,f);
const wire=require('../src/remote-session-crypto.ts');const proofs=require('../src/request-proof.ts');const identity=require('../src/device-identity.ts');const old=Module._load;
Module._load=function(id,parent,main){
 if(id==='@aglit-ai/crypto')return {...wire,...proofs,...identity};
 if(id==='@aglit-ai/types')return {};
 if(id==='tsyringe')return {inject:()=>()=>{},singleton:()=>x=>x};
 if(id.endsWith('/dirty-state-writer'))return {DirtyStateWriter:class{constructor(write){this.write=write}markDirty(){}async flush(){await this.write()}}};
 if(id.endsWith('/file-storage-manager'))return {FileStorageManager:class{}};
 return old.call(this,id,parent,main);
};
const {RemoteSessionService}=require('../../desktop-app/api/src/services/remote/remote-session-service.ts');Module._load=old;
const pub=keys=>keys.publicKey.export({type:'spki',format:'der'}).toString('base64');
const ecdh=()=>crypto.generateKeyPairSync('ec',{namedCurve:'prime256v1'});
test('actual session service never rebinds an accepted token/signing proof to replacement ECDH material',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'aglit-session-binding-'));let persisted;
 const svc=new RemoteSessionService({userDataPath:dir,put:async(_db,_key,value)=>{persisted=structuredClone(value)},get:async()=>persisted,entries:async()=>[]});svc.initialized=true;
 try{
 const signing=crypto.generateKeyPairSync('ed25519'), first=ecdh(), second=ecdh();
 const context={userEmail:'synthetic@example.test',deviceFingerprint:'same-client',signingPublicKey:pub(signing),signingKeyAlgorithm:'Ed25519',encryptionPublicKey:pub(first),encryptionKeyAlgorithm:'ECDH-P256'};
 const initial=await svc.mintSession(context);assert.equal(initial.success,true);
 const id=initial.session.sessionId;
 const deviceIdentity=crypto.generateKeyPairSync('rsa',{modulusLength:2048});
 fs.writeFileSync(path.join(dir,'app-rsa-key.pem'),deviceIdentity.privateKey.export({type:'pkcs8',format:'pem'}));
 const proof=await svc.createDeviceIdentityProof(id,initial.sessionToken,'synthetic-device');
 const expected={deviceId:'synthetic-device',authenticatedEmail:context.userEmail,sessionId:id,sessionToken:initial.sessionToken,clientEncryptionPublicKey:context.encryptionPublicKey,clientSigningPublicKey:context.signingPublicKey,serverEncryptionPublicKey:initial.serverEncryptionPublicKey};
 const pin=await identity.deviceIdentityFingerprint(proof.identityPublicKey);
 await identity.verifyDeviceIdentityProof(proof,expected,pin);
 await assert.rejects(()=>identity.verifyDeviceIdentityProof(proof,{...expected,authenticatedEmail:'other@example.test'},pin));
 const captured=await svc.getEncryptionContext(id);
 const clientKey=crypto.createHash('sha256').update(crypto.diffieHellman({privateKey:first.privateKey,publicKey:crypto.createPublicKey({key:Buffer.from(initial.serverEncryptionPublicKey,'base64'),type:'spki',format:'der'})})).digest();
 assert.deepEqual(captured.key,clientKey);
 assert.equal(captured.peerSigningFingerprint,crypto.createHash('sha256').update(Buffer.from(pub(signing),'base64')).digest('hex'));
 const other=ecdh();svc.deviceKeys.set(context.deviceFingerprint,{encryptionPublicKey:pub(second),encryptionServerPublicKey:pub(other),encryptionServerPrivateKey:other.privateKey.export({type:'pkcs8',format:'der'}).toString('base64')});svc.encryptionKeyCache.clear();
 assert.deepEqual((await svc.getEncryptionContext(id)).key,clientKey,'legacy mutable device map must not select the key');
 const nonce=crypto.randomUUID();const proofContext={version:'2',method:'GET',path:'/remote-access/api/synthetic',sessionToken:initial.sessionToken,timestamp:String(Date.now())};
 const sig=crypto.sign(null,Buffer.from(await proofs.remoteRequestProofData({},nonce,proofContext)),signing.privateKey).toString('base64');
 assert.equal((await svc.verifyRequestSignature(id,{},nonce,sig,proofContext)).valid,true);
 const replacement=await svc.mintSession({...context,encryptionPublicKey:pub(second)});
 assert.notEqual(replacement.session.sessionId,id);assert.equal(svc.sessions.get(id).status,'revoked');
 assert.equal((await svc.verifyRequestSignature(id,{},crypto.randomUUID(),sig,proofContext)).valid,false);
 await assert.rejects(()=>svc.getEncryptionContext(id),/missing authenticated/);
 const reused=await svc.mintSession({...context,encryptionPublicKey:pub(second)});
 assert.equal(reused.session.sessionId,replacement.session.sessionId);assert.equal(reused.serverEncryptionPublicKey,replacement.serverEncryptionPublicKey);
 }finally{clearInterval(svc.nonceCleanupTimer);fs.rmSync(dir,{recursive:true,force:true});}
});
