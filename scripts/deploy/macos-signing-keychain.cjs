const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const crypto = require('node:crypto');
const {spawnSync} = require('node:child_process');
const CERTIFICATE = '736f7c4a5fd0613affbea1085d3efcd9cd62d005';
const IDENTITY = 'Developer ID Application: Allen Wang (JXF6MR68Q8)';
let owned;
function need(value) { if (!value) throw Error('Unattended private Desktop signing context required; existing keychains were preserved.'); }
function runSecurityTool(args, {allowFail = false} = {}) {
 const result = spawnSync('/usr/bin/security',args,{encoding:'utf8',timeout:120000,stdio:['ignore','pipe','pipe']});
 if(result.error || result.status !== 0) { if(allowFail)return null; throw Error('Scoped signing operation failed; private material withheld.'); }
 return result.stdout || '';
}
function validateContext(file) {
 need(path.isAbsolute(file) && fs.realpathSync(file) === file);
 const dir=path.dirname(file), parent=fs.lstatSync(dir), stat=fs.lstatSync(file);
 need(path.basename(dir).startsWith('aglit-desktop-signing-') && parent.isDirectory() && !parent.isSymbolicLink() && !(parent.mode & 0o077) && parent.uid===process.getuid());
 need(stat.isFile() && !stat.isSymbolicLink() && stat.nlink===1 && stat.size<=4096 && !(stat.mode & 0o077) && stat.uid===process.getuid());
 const value=JSON.parse(fs.readFileSync(file,'utf8'));
 need(Object.keys(value).sort().join(',')==='certificateSha1,identity,keychain,kind,ownerPid' && value.kind==='aglit-temporary-desktop-signing-v1' && value.certificateSha1===CERTIFICATE && value.identity===IDENTITY && value.keychain===path.join(dir,'signing.keychain-db') && Number.isSafeInteger(value.ownerPid));
 try {process.kill(value.ownerPid,0);} catch {need(false);}
 const chain=fs.lstatSync(value.keychain);need(chain.isFile() && !chain.isSymbolicLink() && chain.uid===process.getuid() && !(chain.mode & 0o077));
 return value;
}
function signingEnvironment(file=process.env.AGLIT_MAC_SIGNING_CONTEXT,{protectedCodesign=false}={}) {
 const context=validateContext(file);
 const env={AGLIT_MAC_SIGNING_CONTEXT:file,CSC_KEYCHAIN:context.keychain,CSC_NAME:context.identity,CSC_IDENTITY_AUTO_DISCOVERY:'false'};
 if(protectedCodesign||(process.env.AGLIT_GITHUB_RELEASE==='1'&&process.env.AGLIT_GITHUB_RELEASE_PACKAGE==='desktop-app')){
  const directory=path.join(path.dirname(file),'codesign-bin');
  try{fs.mkdirSync(directory,{mode:0o700});}catch(error){if(error.code!=='EEXIST')throw error;}
  const stat=fs.lstatSync(directory);need(stat.isDirectory()&&!stat.isSymbolicLink()&&stat.uid===process.getuid()&&!(stat.mode&0o077));
  const executable=path.join(directory,'codesign'),bytes='#!/usr/bin/env node\nrequire('+JSON.stringify(path.join(__dirname,'macos-signing-shim.cjs'))+').main();\n';
  try{fs.writeFileSync(executable,bytes,{flag:'wx',mode:0o700});}catch(error){if(error.code!=='EEXIST')throw error;}
  const entry=fs.lstatSync(executable);need(entry.isFile()&&!entry.isSymbolicLink()&&entry.nlink===1&&entry.uid===process.getuid()&&!(entry.mode&0o077)&&fs.readFileSync(executable,'utf8')===bytes);
  env.PATH=[directory,...(process.env.PATH||'').split(path.delimiter).filter(p=>p!==directory)].join(path.delimiter);
 }
 return env;
}
function closeManagedMacSigningKeychain() {
 if(!owned)return;
 const context=owned;owned=null;
 try {runSecurityTool(['delete-keychain',context.keychain],{allowFail:true});}
 finally {for(const [key,previous] of Object.entries(context.previous||{})){if(previous.present)process.env[key]=previous.value;else delete process.env[key];}fs.rmSync(context.directory,{recursive:true,force:true});}
}
function prepareManagedMacSigningKeychain() {
 need(process.platform==='darwin');
 if(process.env.AGLIT_GITHUB_RELEASE_PACKAGE&&process.env.AGLIT_GITHUB_RELEASE_PACKAGE!=='desktop-app'||process.env.CSC_NAME&&![IDENTITY,IDENTITY.replace('Developer ID Application: ',''),CERTIFICATE,CERTIFICATE.toUpperCase()].includes(process.env.CSC_NAME))throw Error('Separate file-backed Host/Store signing identity required; Desktop signing context was not used.');
 if(process.env.AGLIT_MAC_SIGNING_CONTEXT){const env=signingEnvironment();Object.assign(process.env,env);return env.CSC_KEYCHAIN;}
 const saved=require('../dev/deployer-secrets.cjs').readSecretJson('aglit-desktop-developer-id-signing-JXF6MR68Q8');
 need(saved && Object.keys(saved).sort().join(',')==='certificateSha1,pkcs12Base64,pkcs12Password' && saved.certificateSha1===CERTIFICATE && typeof saved.pkcs12Password==='string' && saved.pkcs12Password && typeof saved.pkcs12Base64==='string' && saved.pkcs12Base64.length<=1048576 && /^[A-Za-z0-9+/]+={0,2}$/.test(saved.pkcs12Base64));
 const keychains=path.join(os.homedir(),'Library','Keychains');const base=fs.lstatSync(keychains);need(base.isDirectory()&&!base.isSymbolicLink()&&base.uid===process.getuid()&&!(base.mode&0o022)&&fs.realpathSync(keychains)===keychains);
 const directory=fs.realpathSync(fs.mkdtempSync(path.join(keychains,'aglit-desktop-signing-')));fs.chmodSync(directory,0o700);
 const keychain=path.join(directory,'signing.keychain-db'),file=path.join(directory,'context.json');
 owned={directory,keychain,environment:{},previous:{}};
 try {
  // Both certificate bytes and their passphrase travel only over a private pipe.
  const result=spawnSync('/usr/bin/python3',['-I',path.join(__dirname,'macos-signing-context.py')],{input:JSON.stringify({keychain,keychainPassword:crypto.randomBytes(32).toString('base64url'),pkcs12Password:saved.pkcs12Password,pkcs12Base64:saved.pkcs12Base64}),encoding:'utf8',timeout:120000,stdio:['pipe','pipe','pipe']});
  need(!result.error && result.status===0 && result.stdout.trim()==='{"ready":true}');
  const identities=runSecurityTool(['find-identity','-v','-p','codesigning',keychain]);need(identities.toLowerCase().includes(CERTIFICATE) && identities.includes(IDENTITY));
  // This owned store is deleted when its signing process exits. Its default
  // five-minute lock can otherwise expire between serialized build variants.
  runSecurityTool(['set-keychain-settings',keychain]);
  fs.writeFileSync(file,JSON.stringify({kind:'aglit-temporary-desktop-signing-v1',ownerPid:process.pid,keychain,identity:IDENTITY,certificateSha1:CERTIFICATE}),{flag:'wx',mode:0o600});
  const env=signingEnvironment(file);owned.environment=env;for(const key of Object.keys(env))owned.previous[key]={present:Object.hasOwn(process.env,key),value:process.env[key]};Object.assign(process.env,env);
  process.once('exit',closeManagedMacSigningKeychain);
  for(const signal of ['SIGINT','SIGTERM','SIGHUP'])process.once(signal,()=>{closeManagedMacSigningKeychain();process.exit(1);});
  return keychain;
 } catch(error) {closeManagedMacSigningKeychain();throw error;}
}
function unlockManagedMacLoginKeychain(){throw Error('Login Keychain release authentication is retired; use the private temporary Desktop signing context.');}
module.exports={prepareManagedMacSigningKeychain,closeManagedMacSigningKeychain,signingEnvironment,unlockManagedMacLoginKeychain,runSecurityTool};
