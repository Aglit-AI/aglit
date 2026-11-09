'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'aglit-ssh-trust-')),file=path.join(dir,'trust.cjs');
require('esbuild').buildSync({entryPoints:[path.join(__dirname,'ssh-peer-identity.ts')],bundle:true,platform:'node',format:'cjs',outfile:file,logLevel:'silent'});
const {trustedSshFingerprint}=require(file);
test.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
test('SSH resolves exact enrolled device identity without a manually supplied fingerprint',()=>{
 const key=crypto.generateKeyPairSync('rsa',{modulusLength:2048}).publicKey;
 const peer={deviceId:'device-a',publicKey:key.export({type:'spki',format:'pem'})};
 assert.equal(trustedSshFingerprint('device-a',[peer]),crypto.createHash('sha256').update(key.export({type:'spki',format:'der'})).digest('hex'));
 assert.throws(()=>trustedSshFingerprint('employee-a',[peer]));
 assert.throws(()=>trustedSshFingerprint('device-a',[peer,peer]));
 assert.throws(()=>trustedSshFingerprint('device-a',[]));
 const changed=crypto.generateKeyPairSync('rsa',{modulusLength:2048}).publicKey.export({type:'spki',format:'pem'});
 assert.notEqual(trustedSshFingerprint('device-a',[{...peer,publicKey:changed}]),trustedSshFingerprint('device-a',[peer]));
 const ec=crypto.generateKeyPairSync('ec',{namedCurve:'prime256v1'}).publicKey.export({type:'spki',format:'pem'});
 assert.throws(()=>trustedSshFingerprint('device-a',[{...peer,publicKey:ec}]));
});
