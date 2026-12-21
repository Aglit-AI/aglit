'use strict';
// One-time native-runner bootstrap of the existing key, supplied privately on stdin.
// This creates no Google key, account, publisher grant, or OAuth permission.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {pinnedClientEmail,verifyCredential}=require('./chrome-webstore-release.cjs');
async function main(){
 if(process.platform!=='darwin'||process.argv.length!==2)throw Error('Run on the original macOS Chrome release runner; supply existing service-account JSON on stdin');
 const chunks=[];let length=0;for await(const chunk of process.stdin){length+=chunk.length;if(length>65536)throw Error('Credential input too large');chunks.push(chunk);}
 const bytes=Buffer.concat(chunks);let key;
 try{key=JSON.parse(bytes.toString('utf8'));}finally{bytes.fill(0);for(const chunk of chunks)chunk.fill(0);}
 if(key.type!=='service_account'||!pinnedClientEmail(key.client_email)||
    key.token_uri!=='https://oauth2.googleapis.com/token'||crypto.createPrivateKey(key.private_key).asymmetricKeyType!=='rsa')throw Error('Existing pinned Chrome service account required');
 const directory=path.join(os.homedir(),'.aglit-ai/pipelines/chrome-extension/credentials');
 fs.mkdirSync(directory,{recursive:true,mode:0o700});
 const s=fs.lstatSync(directory);if(!s.isDirectory()||s.isSymbolicLink()||fs.realpathSync(directory)!==directory||s.uid!==process.getuid()||(s.mode&0o077))throw Error('Private runner-owned credential directory required');
 const file=path.join(directory,'service-account.json');
 await verifyCredential(key);
 // Refuse to replace any existing credential. A rotation is a separate explicit action.
 fs.writeFileSync(file,JSON.stringify(key)+'\n',{mode:0o600,flag:'wx'});
 console.log('Existing Chrome service account retained privately on this runner; values not printed.');
}
main().catch(e=>{console.error(e.code==='EEXIST'?'Existing runner credential preserved; validate it with the release client.':e.message);process.exitCode=1;});
