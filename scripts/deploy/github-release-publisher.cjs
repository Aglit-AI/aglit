'use strict';
// Company-owned App credentials remain in the native deployer store. Only a
// short-lived token for one public Desktop release repository enters gh's env.
const crypto=require('node:crypto');
const fs=require('node:fs');
const {spawnSync}=require('node:child_process');
const schema=require('./github-release-publisher.schema.json');
const owner='Aglit-AI',slug='aglit-ai-release-publisher';
const repositories=Object.freeze(['desktop-app-release','desktop-app-release-canary']);
const secretName='github-release-publisher-app';
let cached;
const need=(condition)=>{if(!condition)throw Error('company-release-publisher-invalid');};
function parseConfig(value){
 need(value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).sort().join(',')===schema.required.slice().sort().join(','));
 need(value.version===1&&Number.isSafeInteger(value.appId)&&value.appId>0&&(value.installationId===null||Number.isSafeInteger(value.installationId)&&value.installationId>0));
 need(typeof value.privateKey==='string'&&value.privateKey.length>=schema.properties.privateKey.minLength&&value.privateKey.length<=schema.properties.privateKey.maxLength);
 const key=crypto.createPrivateKey(value.privateKey);need(key.asymmetricKeyType==='rsa'&&key.asymmetricKeyDetails?.modulusLength>=2048);
 return value;
}
function jwt(config){
 const now=Math.floor(Date.now()/1000),encode=value=>Buffer.from(JSON.stringify(value)).toString('base64url');
 const payload=encode({alg:'RS256',typ:'JWT'})+'.'+encode({iat:now-60,exp:now+8*60,iss:String(config.appId)});
 return payload+'.'+crypto.sign('RSA-SHA256',Buffer.from(payload),config.privateKey).toString('base64url');
}
function request(route,token,body){
 need(typeof route==='string'&&/^\/app(?:\/installations\/[1-9][0-9]*(?:\/access_tokens)?)?$/.test(route));
 // App JWTs require the Bearer scheme. Pass credentials to a bounded native
 // Node HTTP child on stdin, never through argv or gh's token-scheme header.
 const result=spawnSync(process.execPath,[__filename,'--request'],{input:JSON.stringify({route,token,...body===undefined?{}:{body}}),encoding:'utf8',stdio:['pipe','pipe','pipe'],timeout:35000,maxBuffer:1024*1024,windowsHide:true});
 // Provider errors can include request metadata. Keep diagnostics closed.
 need(!result.error&&result.status===0);
 try{return JSON.parse(result.stdout);}catch{throw Error('company-release-publisher-response-invalid');}
}
function verifyRegistration(config){
 parseConfig(config);const authorization=jwt(config),app=request('/app',authorization);
 need(app.id===config.appId&&app.slug===slug&&app.owner?.login===owner&&app.owner?.type==='Organization');
 return authorization;
}
function verifyApp(config){
 need(Number.isSafeInteger(config?.installationId)&&config.installationId>0);
 const authorization=verifyRegistration(config);
 const install=request('/app/installations/'+config.installationId,authorization);
 need(install.id===config.installationId&&install.app_id===config.appId&&install.account?.login===owner&&install.account?.type==='Organization'&&install.repository_selection==='selected'&&!install.suspended_at);
 need(install.permissions?.contents==='write'&&Object.entries(install.permissions).every(([key,value])=>key==='contents'&&value==='write'||key==='metadata'&&value==='read'));
 return authorization;
}
function mint(config,repo){
 const name=repo.startsWith(owner+'/')?repo.slice(owner.length+1):'';need(repositories.includes(name));
 const authorization=verifyApp(config);
 const grant=request('/app/installations/'+config.installationId+'/access_tokens',authorization,{repositories:[name],permissions:{contents:'write',metadata:'read'}});
 // GitHub now also issues longer stateless ghs_APPID_JWT tokens. Treat the
 // provider token as opaque and bounded; do not assume the retired fixed size.
 need(typeof grant.token==='string'&&/^ghs_[A-Za-z0-9._-]{20,8192}$/.test(grant.token));
 need(Array.isArray(grant.repositories)&&grant.repositories.length===1&&grant.repositories[0].full_name===repo&&grant.repositories[0].private===false);
 need(grant.permissions?.contents==='write'&&Object.entries(grant.permissions).every(([key,value])=>key==='contents'&&value==='write'||key==='metadata'&&value==='read'));
 const expires=Date.parse(grant.expires_at);need(Number.isFinite(expires)&&expires>Date.now()+5*60*1000&&expires<=Date.now()+65*60*1000);
 return{token:grant.token,expires,repo,login:slug+'[bot]'};
}
function publicationEnvironment(repo){
 if(!cached||cached.repo!==repo||cached.expires<Date.now()+5*60*1000){
  const config=require('../dev/deployer-secrets.cjs').readSecretJson(secretName);
  cached=mint(config,repo);
 }
 return{...process.env,GH_HOST:'github.com',GH_TOKEN:cached.token,GITHUB_TOKEN:''};
}
function assertPublicationActor(repo){publicationEnvironment(repo);need(cached.login===slug+'[bot]');}
module.exports={owner,slug,repositories,secretName,parseConfig,verifyRegistration,verifyApp,mint,publicationEnvironment,assertPublicationActor};
if(require.main===module)(async()=>{
 try{
  need(process.argv.length===3&&process.argv[2]==='--request');
  const input=fs.readFileSync(0,'utf8');need(Buffer.byteLength(input)<=32768);
  const value=JSON.parse(input);need(value&&Object.keys(value).every(k=>['route','token','body'].includes(k))&&typeof value.token==='string'&&value.token.length<=16384);
  need(/^\/app(?:\/installations\/[1-9][0-9]*(?:\/access_tokens)?)?$/.test(value.route));
  need((value.body!==undefined)===value.route.endsWith('/access_tokens'));
  if(value.body!==undefined)need(Object.keys(value.body).sort().join(',')==='permissions,repositories'&&Array.isArray(value.body.repositories)&&value.body.repositories.length===1&&repositories.includes(value.body.repositories[0])&&JSON.stringify(value.body.permissions)===JSON.stringify({contents:'write',metadata:'read'}));
  const response=await fetch('https://api.github.com'+value.route,{method:value.body===undefined?'GET':'POST',redirect:'error',headers:{Authorization:'Bearer '+value.token,Accept:'application/vnd.github+json','X-GitHub-Api-Version':'2022-11-28',...value.body===undefined?{}:{'Content-Type':'application/json'}},body:value.body===undefined?undefined:JSON.stringify(value.body),signal:AbortSignal.timeout(30000)});
  need(response.ok&&response.body);const reader=response.body.getReader(),chunks=[];let length=0;
  try{for(;;){const part=await reader.read();if(part.done)break;length+=part.value.length;need(length<1024*1024);chunks.push(Buffer.from(part.value));}}
  finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
  process.stdout.write(Buffer.concat(chunks));
 }catch{process.stderr.write('company-release-publisher-request-failed\n');process.exitCode=1;}
})();
