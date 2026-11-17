'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {spawn}=require('node:child_process');
const {readProfile,suggestedIngress}=require('./server-env.cjs');
async function wizard(t,steps,initial=''){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'aglit-init-test-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const file=path.join(dir,'.env');if(initial)fs.writeFileSync(file,initial,{mode:0o600});
 const env={...process.env};delete env.CI;
 const child=spawn(process.execPath,['-e',`process.stdin.isTTY=true;process.stdout.isTTY=true;require(${JSON.stringify(path.join(__dirname,'server-env.cjs'))}).initialize(process.argv[1],false).catch(e=>{console.error(e.message);process.exitCode=1;});`,file],{env,stdio:['pipe','pipe','pipe']});
 let output='',pending='',index=0;
 child.stdout.on('data',chunk=>{
  output+=chunk;pending+=chunk;
  if(index<steps.length && pending.includes(steps[index][0]) && /: $/.test(require('node:util').stripVTControlCharacters(pending))){
   child.stdin.write(steps[index++][1]+'\n');pending='';
  }
 });
 child.stderr.on('data',chunk=>output+=chunk);
 const timeout=setTimeout(()=>child.kill(),10000);
 const code=await new Promise((resolve,reject)=>{child.once('error',reject);child.once('exit',resolve);});clearTimeout(timeout);
 assert.equal(code,0,output);assert.equal(index,steps.length,output);
 return {file,output,env:require('node:util').parseEnv(fs.readFileSync(file,'utf8'))};
}
test('local setup defaults to Tailscale; clouds suggest existing HTTPS',()=>{
 assert.equal(suggestedIngress('local','',false),'tailscale');
 for(const provider of ['aws','gcp','azure','cloudflare'])assert.equal(suggestedIngress(provider,'',false),'existing-https');
 assert.equal(suggestedIngress('local','',true),'loopback');
});
test('one Google provider is configured; issuer is automatic and file is private',async t=>{
 const r=await wizard(t,[['Run server','local'],['Ingress','existing-https'],['Origin users open','https://private.example.com'],['OIDC provider ID','work'],['OIDC preset','google'],['work display name',''],['work client ID','test-client']]);
 assert.match(r.output,/OIDC preset \(tsidp, google, custom\) \[tsidp\]/);
 const providers=JSON.parse(r.env.AUTH_PROVIDERS);assert.equal(providers.length,1);
 assert.equal(providers[0].issuer,'https://accounts.google.com');assert.equal(providers[0].displayName,'Google');
 assert.equal(fs.statSync(r.file).mode&0o777,0o600);
 assert.match(r.output,/https:\/\/private.example.com\/auth\/providers\/work\/callback/);
 assert.doesNotMatch(r.output,/Cloud \(/);
});
test('editing one provider preserves additional existing OIDC configuration',async t=>{
 const providers=[{id:'work',type:'oidc',displayName:'Work',issuer:'https://id.example.com',clientId:'first',tokenEndpointAuthMethod:'none'},{id:'other',type:'oidc',displayName:'Other',issuer:'https://other.example.com',clientId:'second',tokenEndpointAuthMethod:'none'}];
 const initial="AGLIT_TARGET=local\nAGLIT_INGRESS=existing-https\nAGLIT_APP_ORIGIN=https://private.example.com\nAUTH_PROVIDERS='"+JSON.stringify(providers)+"'\n";
 const r=await wizard(t,[['Run server',''],['Ingress',''],['Origin users open',''],['OIDC provider ID',''],['OIDC preset','custom'],['work display name','Updated'],['work issuer',''],['work client ID','']],initial);
 const result=JSON.parse(r.env.AUTH_PROVIDERS);assert.equal(result.length,2);assert.deepEqual(result[1],providers[1]);assert.equal(result[0].displayName,'Updated');
 assert.equal(readProfile(r.file).missing.length,0);assert.equal(r.env.AGLIT_INGRESS,'existing-https');
});
test('Cloudflare remains available while Kubernetes is absent from the main cloud menu',async t=>{
 const r=await wizard(t,[['Run server','cloud'],['Cloud (','cloudflare'],['Ingress',''],['Origin users open','https://private.example.com'],['accountId','a'.repeat(32)],['worker','customer-worker'],['versionId','00000000-0000-0000-0000-000000000000']]);
 assert.equal(r.env.AGLIT_TARGET,'cloudflare');assert.equal(r.env.AGLIT_INGRESS,'existing-https');
 assert.doesNotMatch(r.output,/kubernetes\/existing cluster/);assert.doesNotMatch(r.output,/OIDC provider ID/);
});
