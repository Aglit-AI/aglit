'use strict';
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const keys=['VITE_DOMAIN_NAME','VITE_APP_HOST','VITE_PUBLIC_API_BASE_URL','VITE_PUBLIC_CHAT_BASE_URL','VITE_OAUTH_CALLBACK_ORIGIN', 'VITE_GOOGLE_WEB_CLIENT_ID', 'VITE_APPLE_CLIENT_ID','VITE_CLI_INSTALL_COMMAND','VITE_MAC_DOWNLOAD_URL','VITE_WINDOWS_DOWNLOAD_URL','VITE_IOS_DOWNLOAD_URL','VITE_ANDROID_DOWNLOAD_URL'];
const filename=path.join(os.homedir(),'.aglit-ai/development/private-dev-access/public-web-environments.env');
const admittedDomains={DEV:'dev.aglit.ai',STAGING:'staging.aglit.ai'};
function environmentFor(host){
 const domain=host.replace(/^console\./,'');
 return Object.keys(admittedDomains).find(environment=>admittedDomains[environment]===domain);
}
function configuration(host){
 const environment=environmentFor(host);
 if(!environment)return null;
 const stat=fs.lstatSync(filename);
 if(!stat.isFile()||stat.isSymbolicLink()||stat.uid!==process.getuid()||stat.nlink!==1||stat.size>16384||stat.mode&0o077||fs.realpathSync(filename)!==filename)throw Error('Owned public Web environment required');
 const values={},seen=new Set();
 for(const line of fs.readFileSync(filename,'utf8').split(/\r?\n/)){
  if(!line.trim()||line.trim().startsWith('#'))continue;
  const match=/^(DEV|STAGING)_(VITE_[A-Z_]+)=(.*)$/.exec(line);
  if(!match||!keys.includes(match[2])||seen.has(match[1]+'_'+match[2]))throw Error('Closed public Web environment required');
  seen.add(match[1]+'_'+match[2]);const value=match[3].trim();
  if(!value||value.length>2048||/[\x00-\x1f\x7f]/.test(value))throw Error('Invalid public Web setting');
  if(match[2]==='VITE_DOMAIN_NAME'){
   if(value!==admittedDomains[match[1]])throw Error('Environment domain mismatch');
  }else if(['VITE_GOOGLE_WEB_CLIENT_ID','VITE_APPLE_CLIENT_ID'].includes(match[2])){
   if(!/^[A-Za-z0-9._-]{1,256}$/.test(value))throw Error('Public OAuth client identifier required');
  }else if(match[2]!=='VITE_CLI_INSTALL_COMMAND'){
   if(!(match[2]==='VITE_PUBLIC_API_BASE_URL'&&value==='/api')){
    const url=new URL(value);if(url.protocol!=='https:'||url.username||url.password)throw Error('HTTPS public Web URL required');
    if(['VITE_APP_HOST','VITE_OAUTH_CALLBACK_ORIGIN','VITE_PUBLIC_CHAT_BASE_URL'].includes(match[2])&&(url.pathname!=='/'||url.search||url.hash))throw Error('Public Web origin required');
   }
  }
  if(match[1]===environment)values[match[2]]=value;
 }
 for(const key of ['VITE_DOMAIN_NAME','VITE_OAUTH_CALLBACK_ORIGIN','VITE_CLI_INSTALL_COMMAND'])if(!values[key])throw Error('Required public Web setting missing');
 const consoleOrigin='https://console.'+values.VITE_DOMAIN_NAME;
 for(const key of ['VITE_APP_HOST','VITE_PUBLIC_CHAT_BASE_URL']){
  if(values[key]&&new URL(values[key]).origin!==consoleOrigin)throw Error('Environment Console origin mismatch');
  values[key]=consoleOrigin;
 }
 values.VITE_PUBLIC_API_BASE_URL??='/api';
 return values;
}
function serveEnvironment(req,res){
 const host=String(req.headers.host||req.headers[':authority']||'').replace(/:443$/,'').toLowerCase();
 if(req.url.split('?')[0]!=='/web-environment.js'||!['GET','HEAD'].includes(req.method)||!environmentFor(host))return false;
 try{
  const body=Buffer.from('window.__AGLIT_PUBLIC_WEB_ENV__='+JSON.stringify(configuration(host)).replace(/</g,'\\u003c')+';\n');
  res.writeHead(200,{'content-type':'text/javascript; charset=utf-8','content-length':body.length,'cache-control':'no-store','x-content-type-options':'nosniff','x-aglit-web-environment':crypto.createHash('sha256').update(body).digest('hex')});
  res.end(req.method==='HEAD'?undefined:body);
 }catch{res.writeHead(503,{'cache-control':'no-store'}).end('Public Web configuration unavailable');}
 return true;
}
module.exports={configuration,serveEnvironment};

