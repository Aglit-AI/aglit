#!/usr/bin/env node
'use strict';
// The human creates and installs the App on GitHub. The one-time manifest code
// and generated private key go directly to the original deployer's OS store.
const http=require('node:http'),crypto=require('node:crypto');
const publisher=require('../deploy/github-release-publisher.cjs');
const secrets=require('./deployer-secrets.cjs');
if(process.argv.length!==2)throw Error('No setup arguments are supported');
const state=crypto.randomBytes(32).toString('hex');
let config,exchangeStarted=false,busy=false,origin;
if(secrets.hasSecret(publisher.secretName)){
 config=publisher.parseConfig(secrets.readSecretJson(publisher.secretName));
 publisher.verifyRegistration(config);
}
const escape=value=>String(value).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function page(res,body,status=200){
 res.writeHead(status,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff','Content-Security-Policy':"default-src 'none'; form-action https://github.com; base-uri 'none'; frame-ancestors 'none'"});
 res.end('<!doctype html><meta charset="utf-8"><title>Aglit company release publisher</title><main><h1>Aglit company release publisher</h1>'+body+'</main>');
}
function installPage(res){page(res,'<p>The App private key is secured in this Mac’s deployer Keychain. Install it on Aglit-AI with <b>Only select repositories</b>, selecting <b>desktop-app-release</b> and <b>desktop-app-release-canary</b>. Permission: Contents read/write and Metadata read only.</p><p><a href="https://github.com/apps/'+publisher.slug+'/installations/new">Review installation on GitHub</a></p>');}
function store(value){
 publisher.parseConfig(value);const bytes=Buffer.from(JSON.stringify(value));
 secrets.writeSecret(publisher.secretName,bytes);
 const saved=secrets.readSecret(publisher.secretName);
 if(!crypto.timingSafeEqual(crypto.createHash('sha256').update(saved).digest(),crypto.createHash('sha256').update(bytes).digest()))throw Error('Credential storage verification failed');
}
const server=http.createServer(async(req,res)=>{
 try{
  if(req.headers.host!==new URL(origin).host||req.method!=='GET')return page(res,'Request unavailable.',403);
  const url=new URL(req.url,origin);
  if(url.pathname==='/setup/'+state){
   if(config)return installPage(res);
   const manifest={name:'Aglit AI Release Publisher',url:'https://aglit.ai',description:'Publishes privacy-checked signed Aglit Desktop installers with a company service identity.',public:false,
    redirect_url:origin+'/converted',setup_url:origin+'/installed/'+state,hook_attributes:{url:'https://aglit.ai/',active:false},
    default_permissions:{contents:'write'},default_events:[],request_oauth_on_install:false,setup_on_update:true};
   return page(res,'<p>Register a private App owned by <b>Aglit-AI</b>. Webhooks and user OAuth are disabled. GitHub will ask you to create the App and then approve its selected repositories.</p><form action="https://github.com/organizations/Aglit-AI/settings/apps/new?state='+state+'" method="post"><input type="hidden" name="manifest" value="'+escape(JSON.stringify(manifest))+'"><button>Review company App on GitHub</button></form>');
  }
  if(url.pathname==='/converted'){
   if(config||exchangeStarted||url.searchParams.get('state')!==state||!/^[A-Za-z0-9_-]{20,200}$/.test(url.searchParams.get('code')||''))return page(res,'Registration callback unavailable.',403);
   exchangeStarted=true;
   const response=await fetch('https://api.github.com/app-manifests/'+url.searchParams.get('code')+'/conversions',{method:'POST',redirect:'error',headers:{Accept:'application/vnd.github+json','X-GitHub-Api-Version':'2022-11-28'},signal:AbortSignal.timeout(30000)});
   if(!response.ok)throw Error('Registration exchange failed');
   const raw=await response.text();if(raw.length>128*1024)throw Error('Registration response too large');
   const app=JSON.parse(raw);
   if(app.slug!==publisher.slug||app.owner?.login!==publisher.owner||app.owner?.type!=='Organization')throw Error('Company App ownership mismatch');
   config={version:1,appId:app.id,installationId:null,privateKey:app.pem};
   store(config);publisher.verifyRegistration(config);
   process.stdout.write(JSON.stringify({phase:'company-app-created',privateKeyStored:true})+'\n');
   res.writeHead(303,{Location:'/setup/'+state,'Cache-Control':'no-store','Referrer-Policy':'no-referrer'});return res.end();
  }
  if(url.pathname==='/installed/'+state){
   if(!config||busy||url.searchParams.get('setup_action')!=='install'||!/^\d{1,16}$/.test(url.searchParams.get('installation_id')||''))return page(res,'Installation callback unavailable.',403);
   busy=true;
   const ready={...config,installationId:Number(url.searchParams.get('installation_id'))};
   publisher.verifyApp(ready);
   for(const name of publisher.repositories)publisher.mint(ready,publisher.owner+'/'+name);
   store(ready);config=ready;
   process.stdout.write(JSON.stringify({phase:'company-publisher-ready',repositories:publisher.repositories,credentialStored:true})+'\n');
   return page(res,'<p>Company publisher verified for the two public Desktop release repositories. Its credential is stored in this Mac’s deployer Keychain. No release has been published by this setup.</p>');
  }
  page(res,'Page unavailable.',404);
 }catch{
  busy=false;
  process.stdout.write(JSON.stringify({phase:'company-setup-failed',credentialContentsWithheld:true})+'\n');
  page(res,'Setup could not be verified. Credentials and provider details are withheld. Return to the setup link after correcting the selected App permissions or repositories.',400);
 }
});
server.listen(0,'127.0.0.1',()=>{origin='http://127.0.0.1:'+server.address().port;process.stdout.write(JSON.stringify({phase:'review-ready',url:origin+'/setup/'+state,expiresMinutes:45})+'\n');});
const expiry=setTimeout(()=>server.close(()=>process.exit(0)),45*60*1000);expiry.unref();
for(const signal of ['SIGINT','SIGTERM'])process.once(signal,()=>server.close(()=>process.exit(0)));
