#!/usr/bin/env node
'use strict';
const fs=require('node:fs'),path=require('node:path'),{spawnSync}=require('node:child_process');
const EXACT=new Set(['package/package.json','package/README.md','package/LICENSE','package/dist/cli.cjs','package/dist/runtime.cjs','package/dist/worker.js','package/dist/bindings.json','package/dist/notification-worker.js','package/dist/build-classification.json','package/dist/THIRD_PARTY_NOTICES.txt','package/examples/server.json','package/examples/google.json','package/examples/secrets.env.example']);
const patterns=[['private_key',/-----BEGIN (?:RSA |EC |OPENSSH |ENCRYPTED )?PRIVATE KEY-----[\s\S]{0,100}(?:\\n|\n)[A-Za-z0-9+/]{32}/],['stripe_secret',/\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}\b/],['github_token',/\b(?:ghp_[A-Za-z0-9]{36}|github_pat_[A-Za-z0-9_]{30,})\b/],['google_key',/\bAIza[A-Za-z0-9_-]{30,}\b/],['aws_access_key',/\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/],['google_oauth_secret',/GOCSPX-[A-Za-z0-9_-]{20,}/],['model_api_key',/sk-(?:proj-|ant-)[A-Za-z0-9_-]{20,}/],['embedded_source_map',/sourceMappingURL=data:/],['private_tailnet',new RegExp('[a-zA-Z0-9.-]+[.]tail[0-9a-f]{4,}[.]ts[.]net')],['private_home',/\/Users\/(?:allen|shiki|aglit)\//]];
const crypto=require('node:crypto');
function scanPrivateDer(text,label){
 for(const match of text.matchAll(/["'`]([A-Za-z0-9+/_=-]{64,32768})["'`]/g)){
  const bytes=Buffer.from(match[1],'base64');
  for(const type of ['pkcs8','pkcs1','sec1']){
   let parsed=false;try{crypto.createPrivateKey({key:bytes,format:'der',type});parsed=true;}catch{}
   if(parsed)throw Error('Package credential/privacy scan rejected '+label+' (encoded_private_key); values withheld');
  }
 }
}
function scan(bytes,label){const text=bytes.toString('utf8');scanPrivateDer(text,label);for(const [rule,regex]of patterns)if(regex.test(text))throw Error('Package credential/privacy scan rejected '+label+' ('+rule+'); values withheld');}
function auditDirectory(dir,prefix){for(const row of fs.readdirSync(dir,{withFileTypes:true})){const f=path.join(dir,row.name),label=prefix+'/'+row.name;if(row.isSymbolicLink())throw Error('Package symlink rejected');if(row.isDirectory())auditDirectory(f,label);else{if(!EXACT.has('package/'+label))throw Error('Unexpected package member: '+label);scan(fs.readFileSync(f),label);}}}
function auditTar(file){
 const listed=spawnSync('tar',['-tzf',file],{encoding:'utf8',maxBuffer:1024*1024});if(listed.status)throw Error('Unreadable package');
 const metadata=spawnSync('tar',['-tvzf',file],{encoding:'utf8',maxBuffer:1024*1024});if(metadata.status||metadata.stdout.trim().split(String.fromCharCode(10)).some(line=>!line.startsWith('-')))throw Error('Only regular npm members are allowed');
 const entries=listed.stdout.trim().split('\n').filter(Boolean);const seen=new Set();
 for(const entry of entries){if(!EXACT.has(entry)||seen.has(entry))throw Error('Unexpected or duplicate npm member');seen.add(entry);const data=spawnSync('tar',['-xOzf',file,entry],{maxBuffer:128*1024**2});if(data.status)throw Error('Unreadable npm member');scan(data.stdout,entry);}
 if([...EXACT].some(x=>!seen.has(x)))throw Error('Required npm member missing');
 console.log('Exact npm member allowlist and credential/privacy scan passed ('+entries.length+' files).');
}
module.exports={auditDirectory,auditTar,allowedFiles:[...EXACT].map(file=>file.slice('package/'.length))};
if(require.main===module){try{if(process.argv.length!==3)throw Error('Pass the packed .tgz');auditTar(path.resolve(process.argv[2]));}catch(e){console.error(e.message);process.exitCode=1;}}
