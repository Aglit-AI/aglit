'use strict';
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const {spawnSync}=require('node:child_process');
const secrets=require('../dev/deployer-secrets.cjs');
const team='JXF6MR68Q8',keychainPath=path.join(os.homedir(),'Library/Keychains/aglit-mac-store-'+team+'-native.keychain-db');
function prepare({directory=path.join(process.env.AGLIT_PACKAGE_CD_STATE_DIRECTORY||path.join(os.homedir(),'.aglit-ai/pipelines'),'signing/mac-store')}={}){
 if(process.platform!=='darwin'||process.arch!=='arm64')throw Error('Native Mac Store signing runner required');
 const material=['aglit-ios-distribution-signing-','aglit-mac-store-installer-signing-'].map((prefix,index)=>{
  const value=secrets.readSecretJson(prefix+team),certificate=new crypto.X509Certificate(Buffer.from(value.certificateDerBase64,'base64'));
  const digest=certificate.fingerprint256.replaceAll(':','').toLowerCase();
  if(value.teamId!==team||typeof value.pkcs12Password!=='string'||!value.pkcs12Password||typeof value.pkcs12Base64!=='string'||digest!==value.certificateSha256.replaceAll(':','').toLowerCase()||!certificate.subject.split('\n').includes('OU='+team))throw Error('Provisioned Mac Store identity differs');
  return {role:index===0?'app':'installer',pkcs12Base64:value.pkcs12Base64,pkcs12Password:value.pkcs12Password,certificateSha256:digest};
 });
 fs.mkdirSync(directory,{recursive:true,mode:0o700});
 const stat=fs.lstatSync(directory);if(!stat.isDirectory()||stat.isSymbolicLink()||stat.uid!==process.getuid()||(stat.mode&0o077)||fs.realpathSync(directory)!==directory)throw Error('Private Pipeline signing directory required');
 const source=path.join(__dirname,'mac-store-signing-keychain.swift'),binary=path.join(directory,'prepare-mac-store-signing'),stamp=path.join(directory,'source-sha256');
 const digest=crypto.createHash('sha256').update(fs.readFileSync(source)).digest('hex');
 if(!fs.existsSync(binary)||!fs.existsSync(stamp)||fs.readFileSync(stamp,'utf8')!==digest){
  const compiled=spawnSync('xcrun',['swiftc','-module-cache-path',path.join(directory,'module-cache'),source,'-o',binary],{encoding:'utf8',timeout:120000});
  if(compiled.status!==0)throw Error('Native Store signing helper compilation failed');fs.writeFileSync(stamp,digest,{mode:0o600});
 }
 const password=crypto.createHmac('sha256',material[1].pkcs12Password).update('aglit-mac-store-keychain-v1\0'+team).digest('base64url');
 const result=spawnSync(binary,[],{input:JSON.stringify({keychainPath,keychainPassword:password,identities:material}),encoding:'utf8',timeout:45000});
 if(result.status!==0)throw Error('Dedicated Store keychain preparation failed ('+String(result.status)+'); '+(/^[A-Za-z ]+: OSStatus -?\d+\n?$/.test(result.stdout)?result.stdout.trim():'preserve its original identities'));
 const quote=value=>'"'+value.replaceAll('\\','\\\\').replaceAll('"','\\"')+'"';
 const partition=spawnSync('/usr/bin/security',['-i'],{input:'set-key-partition-list -S apple-tool:,apple: -s -t private -k '+quote(password)+' '+quote(keychainPath)+'\n',encoding:'utf8',timeout:30000});
 if(partition.status!==0)throw Error('Dedicated Store signing partitions could not be prepared');
 return {keychainPath};
}
module.exports={prepare,keychainPath};
if(require.main===module){try{if(process.argv.length!==3||process.argv[2]!=='--prepare')throw Error('Use --prepare');console.log(JSON.stringify({...prepare(),identitiesVerified:true,interactivePrompts:false}));}catch(e){console.error(e.message);process.exitCode=1}}
