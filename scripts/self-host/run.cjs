#!/usr/bin/env node
'use strict';
// Local execution only. This launcher has no upload, deployment or cloud
// provisioning path and never imports the operator's production environment.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),os=require('node:os');
const {spawn}=require('node:child_process');
const {parseArgs}=require('node:util');
const {parse}=require('smol-toml');
const {values}=parseArgs({options:{config:{type:'string'},'state-dir':{type:'string'},'env-file':{type:'string'}}});
const root=path.resolve(__dirname,'../..');
if(process.platform==='win32')throw Error('The self-hosted sample requires Unix private state permissions; Windows ACL support is not yet qualified');
if(!values.config||!values['state-dir'])throw Error('Use --config <installation.json> --state-dir <private local directory> [--env-file <private secrets>]');
function readJson(file,label){try{return JSON.parse(fs.readFileSync(file,'utf8'));}catch{throw Error(label+' must contain valid JSON');}}
const source=readJson(path.resolve(values.config),'Installation configuration');
if(!source||Object.keys(source).some(key=>!['publicOrigin','port','deviceApiOrigin','environment'].includes(key))||
 typeof source.publicOrigin!=='string'||!Number.isSafeInteger(source.port)||source.port<1024||source.port>65535||
 !source.environment||typeof source.environment!=='object'||Array.isArray(source.environment))throw Error('Invalid self-hosted configuration');
const origin=new URL(source.publicOrigin);
if(origin.origin!==source.publicOrigin||origin.username||origin.password)throw Error('Canonical public origin required');
if(source.environment.AGLIT_DEPLOYMENT_MODE!=='self-hosted')throw Error('Self-hosted deployment mode required');
for(const [key,value]of Object.entries(source.environment)){
 if(!/^[A-Z][A-Z0-9_]*$/.test(key)||typeof value!=='string'||/(?:^|_)(?:SECRET|PRIVATE_KEY|TOKEN|PASSWORD|API_KEY|CREDENTIALS?)(?:_|$)/.test(key)||/^(?:CLOUDFLARE|CF)_/.test(key))throw Error('Keep credentials in the private env file, not the installation JSON');
}
const state=path.resolve(values['state-dir']);
fs.mkdirSync(state,{recursive:true,mode:0o700});
function privateFile(file){const stat=fs.lstatSync(file);if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1||fs.realpathSync(file)!==file||process.platform!=='win32'&&(stat.uid!==process.getuid()||(stat.mode&0o077)))throw Error('Private configuration file required');}
function writePrivate(file,value){
 try{fs.lstatSync(file);privateFile(file);}catch(error){if(error.code!=='ENOENT')throw error;}
 const fd=fs.openSync(file,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_NOFOLLOW,0o600);
 try{
  const stat=fs.fstatSync(fd);
  if(!stat.isFile()||stat.uid!==process.getuid()||(stat.mode&0o077)||stat.nlink!==1)throw Error('Private output file required');
  fs.ftruncateSync(fd,0);fs.writeFileSync(fd,value);
 }finally{fs.closeSync(fd);}
}
const stat=fs.lstatSync(state);
if(!stat.isDirectory()||stat.isSymbolicLink()||fs.realpathSync(state)!==state||process.platform!=='win32'&&(stat.uid!==process.getuid()||(stat.mode&0o077)))throw Error('Private local state directory required');
let supplied={};
if(values['env-file']){const input=path.resolve(values['env-file']);privateFile(input);supplied=require('dotenv').parse(fs.readFileSync(input));}
for(const key of Object.keys(supplied))if(/^(?:CLOUDFLARE|CF)_/.test(key))throw Error('The local self-hosted launcher does not accept Cloudflare bindings');
const keyFile=path.join(state,'installation-keys.json');
if(!fs.existsSync(keyFile)){
 const pair=crypto.generateKeyPairSync('rsa',{modulusLength:2048,publicKeyEncoding:{type:'spki',format:'der'},privateKeyEncoding:{type:'pkcs8',format:'der'}});
 fs.writeFileSync(keyFile,JSON.stringify({SESSION_HMAC_SECRET:crypto.randomBytes(48).toString('base64url'),AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY:pair.privateKey.toString('base64'),AGLIT_REMOTE_WORKER_IDENTITY_PUBLIC_KEY:pair.publicKey.toString('base64')}),{flag:'wx',mode:0o600});
}
privateFile(keyFile);
const keys=readJson(keyFile,'Installation keys');
try{
 if(!keys||Object.keys(keys).length!==3||typeof keys.SESSION_HMAC_SECRET!=='string'||keys.SESSION_HMAC_SECRET.length<32||
  typeof keys.AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY!=='string'||typeof keys.AGLIT_REMOTE_WORKER_IDENTITY_PUBLIC_KEY!=='string')throw Error();
 const privateKey=crypto.createPrivateKey({key:Buffer.from(keys.AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY,'base64'),format:'der',type:'pkcs8'});
 if(crypto.createPublicKey(privateKey).export({format:'der',type:'spki'}).toString('base64')!==keys.AGLIT_REMOTE_WORKER_IDENTITY_PUBLIC_KEY)throw Error();
}catch{throw Error('Installation keys are invalid; preserve them for an explicit recovery');}

for(const name of Object.keys(keys))if(supplied[name]!==undefined&&supplied[name]!==keys[name])throw Error('Supplied installation keys differ; rotate through an explicit migration');
const envFile=path.join(state,'worker.env');
writePrivate(envFile,Object.entries({...supplied,...keys}).map(([key,value])=>key+'='+JSON.stringify(value)).join('\n')+'\n');
privateFile(envFile);
const packageRoot=path.join(root,'packages/public-api');
const template=parse(fs.readFileSync(path.join(packageRoot,'wrangler.toml'),'utf8'));
const appVariables={...source.environment,AGLIT_APP_ORIGIN:origin.origin,DOMAIN_NAME:origin.hostname,
 ENVIRONMENT:origin.protocol==='http:'?'development':'production',AGLIT_DEVICE_TRANSPORT:'public',
 ...(source.deviceApiOrigin?{AGLIT_DEVICE_API_ORIGIN:source.deviceApiOrigin}:{}),
 AGLIT_DATADOG_LOGS_ENABLED:'0',AGLIT_DATADOG_METRICS_ENABLED:'0'};
require('tsx/cjs');
const {validateDeploymentEnvironment}=require('../../packages/public-api/src/auth/deployment.ts');
const missing=validateDeploymentEnvironment({...appVariables,...supplied,...keys});
if(missing.length)throw Error('Missing self-hosted settings: '+missing.join(', '));
const config={name:'aglit-self-hosted-local',main:path.join(packageRoot,'src/worker/public-api-worker.ts'),
 compatibility_date:template.compatibility_date,compatibility_flags:template.compatibility_flags,
 alias:{'@aglit-ai/types/generated/public-api-types':path.join(root,'packages/types/src/generated/public-api-types.ts')},
 assets:fs.existsSync(path.join(packageRoot,'remote-access-dev-dist'))?{...template.assets,directory:path.join(packageRoot,'remote-access-dev-dist')}:undefined,
 kv_namespaces:template.kv_namespaces.map(({binding})=>({binding,id:crypto.createHash('md5').update('aglit-self-hosted:'+binding).digest('hex'),remote:false})),
 r2_buckets:(template.r2_buckets||[]).map(({binding})=>({binding,bucket_name:'aglit-self-hosted-'+binding.toLowerCase().replaceAll('_','-'),remote:false})),
 durable_objects:template.durable_objects,migrations:template.migrations,vars:appVariables,dev:{host:origin.hostname}};
const configFile=path.join(state,'wrangler.json');
writePrivate(configFile,JSON.stringify(config,null,2));
const cli=path.join(path.dirname(require.resolve('wrangler/package.json',{paths:[packageRoot]})),'bin/wrangler.js');
const childEnv={PATH:process.env.PATH,HOME:os.homedir(),TMPDIR:process.env.TMPDIR||os.tmpdir(),WRANGLER_SEND_METRICS:'false',NO_COLOR:'1'};
if(process.platform==='win32'){childEnv.SystemRoot=process.env.SystemRoot;childEnv.APPDATA=process.env.APPDATA;}
const child=spawn(process.execPath,[cli,'dev','--local','--config',configFile,'--ip','127.0.0.1','--port',String(source.port),
 '--inspector-port','0','--local-upstream',origin.host,'--upstream-protocol',origin.protocol.slice(0,-1),'--persist-to',path.join(state,'storage'),'--env-file',envFile,'--log-level','warn'],
 {cwd:packageRoot,env:childEnv,stdio:'inherit',windowsHide:true});
console.log('Local self-hosted API: '+origin.origin+' (loopback listener '+source.port+'). Storage stays in '+state);
child.on('error',error=>{console.error(error.message);process.exitCode=1;});
let stopping=false;
for(const signal of ['SIGTERM','SIGINT'])process.on(signal,()=>{stopping=true;child.kill(signal);});
child.on('exit',(code)=>{process.exitCode=stopping?0:(code??1);});
