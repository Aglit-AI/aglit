'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto'),tls=require('node:tls');
const {spawnSync}=require('node:child_process');
const root=path.join(os.homedir(),'.aglit-ai/development/private-dev-access/private');
const directory=path.join(root,'console');
const domains=['console.dev.aglit.ai','console.staging.aglit.ai'];
const certFile=path.join(directory,'environment-console.crt'),keyFile=path.join(directory,'environment-console.key');
const target='gui/'+process.getuid()+'/ai.aglit.development.tls-gateway';
function owner(file,dir=false){
 const s=fs.lstatSync(file);
 if(s.isSymbolicLink()||s.uid!==process.getuid()||s.mode&0o077||fs.realpathSync(file)!==file||(dir?!s.isDirectory():!s.isFile()||s.nlink!==1))throw Error('Original private Console TLS custody required');
}
function pair(cert,key){
 owner(cert);owner(key);
 const c=new crypto.X509Certificate(fs.readFileSync(cert));
 if(c.subjectAltName.split(', ').sort().join('|')!==domains.map(d=>'DNS:'+d).sort().join('|')||
    !c.checkPrivateKey(crypto.createPrivateKey(fs.readFileSync(key)))||Date.parse(c.validFrom)>Date.now())throw Error('Exact approved Console TLS pair required');
 const expires=Date.parse(c.validTo);if(!Number.isFinite(expires))throw Error('Console TLS validity required');
 return {fingerprint:c.fingerprint256,expiresAt:new Date(expires).toISOString(),due:expires-Date.now()<=30*86400000};
}
function run(args,options={}){
 const p=spawnSync(args[0],args.slice(1),{stdio:'ignore',timeout:900000,...options});
 if(p.error||p.status!==0)throw Error('Console certificate vendor/service operation failed; private lease retained');
}
function leaf(name){return new Promise((resolve,reject)=>{
 const socket=tls.connect({host:'127.0.0.1',port:58443,servername:name,rejectUnauthorized:true},()=>{const fp=socket.getPeerCertificate().fingerprint256;socket.end();resolve(fp);});
 socket.setTimeout(8000,()=>socket.destroy(Error('Console TLS verification timeout')));socket.once('error',reject);
});}
function replace(file,bytes){
 const next=file+'.'+crypto.randomBytes(8).toString('hex')+'.next';
 fs.writeFileSync(next,bytes,{flag:'wx',mode:0o600});fs.renameSync(next,file);
}
async function refreshConsoleCertificate(mode,gateway){
 if(!gateway.consoleCertFile&&!gateway.consoleKeyFile)return null;
 if(!['--check','--renew'].includes(mode)||gateway.consoleCertFile!==certFile||gateway.consoleKeyFile!==keyFile)throw Error('Original Console renewal binding required');
 owner(root,true);owner(directory,true);const current=pair(certFile,keyFile);
 if(gateway.version===3&&fs.existsSync(worldCert))renewWorld(mode,gateway);
 if(mode==='--check'||!current.due)return {action:mode==='--check'?'check':'not-due',...current};
 const lease=path.join(directory,'renewal.lock');fs.mkdirSync(lease,{mode:0o700});
 const before={};for(const name of ['dev.aglit.ai','staging.aglit.ai','console.aglit.app',...domains])before[name]=await leaf(name);
 const token=path.join(root,'cloudflare-dns-token');owner(token);
 const oldCert=fs.readFileSync(certFile),oldKey=fs.readFileSync(keyFile);
 fs.writeFileSync(path.join(lease,'previous.crt'),oldCert,{flag:'wx',mode:0o600});
 fs.writeFileSync(path.join(lease,'previous.key'),oldKey,{flag:'wx',mode:0o600});
 run(['/opt/homebrew/bin/lego','--log.level','error','run','--path',path.join(root,'lego'),'--email','allen@aglit.ai','--server','letsencrypt','--key-type','RSA2048','--cert.name','environment-console',...domains.flatMap(d=>['--domains',d]),'--dns','cloudflare','--dns.resolvers','1.1.1.1:53','--ari-disable'],
  {env:{HOME:os.homedir(),PATH:'/opt/homebrew/bin:/usr/bin:/bin',CF_DNS_API_TOKEN_FILE:token}});
 const vendor=path.join(root,'lego/certificates'),next=pair(path.join(vendor,'environment-console.crt'),path.join(vendor,'environment-console.key'));
 if(next.due||Date.parse(next.expiresAt)<=Date.parse(current.expiresAt))throw Error('Console renewal did not extend validity');
 try{
  replace(keyFile,fs.readFileSync(path.join(vendor,'environment-console.key')));replace(certFile,fs.readFileSync(path.join(vendor,'environment-console.crt')));
  run(['/bin/launchctl','kickstart','-k',target],{timeout:10000});
  for(const name of Object.keys(before)){
   let actual;for(let attempt=0;attempt<8;attempt++){try{actual=await leaf(name);break;}catch(error){if(attempt===7)throw error;await new Promise(resolve=>setTimeout(resolve,250));}}
   if(actual!==(domains.includes(name)?next.fingerprint:before[name]))throw Error('Console renewal SNI verification failed');
  }
 }catch(error){
  replace(keyFile,oldKey);replace(certFile,oldCert);run(['/bin/launchctl','kickstart','-k',target],{timeout:10000});throw error;
 }
 fs.writeFileSync(path.join(lease,'result.json'),JSON.stringify({action:'renewed',...next})+'\n',{flag:'wx',mode:0o600});
 fs.renameSync(lease,path.join(directory,'renewed-'+Date.now()+'-'+crypto.randomBytes(4).toString('hex')));
 return {action:'renewed',...next};
}
module.exports={refreshConsoleCertificate};


// Separate leaf, same ACME account and transient DNS-01 validation as Console.
// Only the original Dev gateway with a locally provisioned leaf renews it.
const worldDomain='world.dev.aglit.ai';
const worldCert=path.join(directory,'world-dev.crt'),worldKey=path.join(directory,'world-dev.key');
function worldPair(cert=worldCert,key=worldKey){
 owner(root,true);owner(directory,true);owner(cert);owner(key);
 const leaf=new crypto.X509Certificate(fs.readFileSync(cert));
 if(leaf.subjectAltName!=='DNS:'+worldDomain||!leaf.checkPrivateKey(crypto.createPrivateKey(fs.readFileSync(key)))||
    !(Date.parse(leaf.validFrom)<=Date.now()&&Number.isFinite(Date.parse(leaf.validTo))))throw Error('Invalid World Dev pair');
 return {expires:Date.parse(leaf.validTo),due:Date.parse(leaf.validTo)-Date.now()<=30*86400000};
}
// This host-only certificate never enters the DNS renewal job.
const localCert=path.join(directory,'world-tailnet.crt'),localKey=path.join(directory,'world-tailnet.key');
function worldContext(){
 const [cert,key]=fs.existsSync(localCert)?[localCert,localKey]:[worldCert,worldKey];
 const info=worldPair(cert,key);
 if(info.expires<=Date.now())throw Error('Expired World Dev pair');
 return tls.createSecureContext({cert:fs.readFileSync(cert),key:fs.readFileSync(key),minVersion:'TLSv1.2'});
}
function renewWorld(mode,gateway){
 if(gateway.version!==3||gateway.tlsPort!==58443||gateway.consoleCertFile!==certFile||gateway.consoleKeyFile!==keyFile)
   throw Error('Original Dev gateway required');
 const first=mode==='--issue-world-dev';
 if(!first&&!fs.existsSync(worldCert))return;
 owner(root,true);owner(directory,true);
 if(first&&(fs.existsSync(worldCert)||fs.existsSync(worldKey)))throw Error('Already provisioned');
 const current=first?null:worldPair();
 if(!first&&(mode!=='--renew'||!current.due))return;
 const token=path.join(root,'cloudflare-dns-token');owner(token);
 const lease=path.join(directory,'renewal.lock');
 fs.mkdirSync(lease,{mode:0o700});
 if(!first){
   fs.copyFileSync(worldCert,path.join(lease,'world-dev.crt'));
   fs.copyFileSync(worldKey,path.join(lease,'world-dev.key'));
 }
 run(['/opt/homebrew/bin/lego','--log.level','error','run','--path',path.join(root,'lego'),'--email','allen@aglit.ai','--server','letsencrypt','--key-type','RSA2048','--cert.name','world-dev','--domains',worldDomain,'--dns','cloudflare','--dns.resolvers','1.1.1.1:53','--ari-disable'],
  {env:{HOME:os.homedir(),PATH:'/opt/homebrew/bin:/usr/bin:/bin',CF_DNS_API_TOKEN_FILE:token}});
 const vendor=path.join(root,'lego/certificates');
 const cert=path.join(vendor,'world-dev.crt'),key=path.join(vendor,'world-dev.key');
 const next=worldPair(cert,key);
 if(next.due||next.expires<=(current?.expires||0))throw Error('World Dev renewal validation failed');
 try{
   replace(worldKey,fs.readFileSync(key));replace(worldCert,fs.readFileSync(cert));
   worldContext();
 }catch(error){
   if(current){replace(worldKey,fs.readFileSync(path.join(lease,'world-dev.key')));replace(worldCert,fs.readFileSync(path.join(lease,'world-dev.crt')));}
   throw error;
 }
 fs.renameSync(lease,path.join(directory,'world-renewed-'+Date.now()));
 return {name:worldDomain,expiresAt:new Date(next.expires).toISOString()};
}
if(require.main===module){
 if(process.argv.length!==3||process.argv[2]!=='--issue-world-dev')throw Error('Expected --issue-world-dev');
 const filename=path.join(root,'..','gateway.json');owner(filename);
 const cfg=JSON.parse(fs.readFileSync(filename,'utf8'));
 pair(certFile,keyFile);
 console.log(JSON.stringify(renewWorld(process.argv[2],cfg)));
}
module.exports.worldContext=worldContext;
module.exports.worldAvailable=()=>fs.existsSync(localCert)||fs.existsSync(worldCert);
