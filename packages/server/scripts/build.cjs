#!/usr/bin/env node
'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {spawnSync}=require('node:child_process');
const {parseArgs}=require('node:util');
const {parse}=require('smol-toml');
const esbuild=require('esbuild');
const {values}=parseArgs({options:{'license-public-key':{type:'string'},outdir:{type:'string'},'qualification-only':{type:'boolean'},edition:{type:'string'}}});
const root=path.resolve(__dirname,'../../..'),pkg=path.resolve(__dirname,'..');
async function main(){
 // --edition ee starts from the ee/ entry, which registers the team edition and
 // reads seats from a verified v2 license. Aglit's own Staging server builds with it.
 // The default core build never names ee/ and answers team requests with
 // team_features_unavailable.
 const edition=values.edition??'core';
 if(!['core','ee'].includes(edition))throw Error('--edition must be core or ee');
 const entry=edition==='ee'?path.join(root,'ee/packages/team-api/src/server-worker-entry.ts'):path.join(pkg,'src/worker.ts');
 if(!fs.existsSync(entry))throw Error('The ee edition needs the ee/ directory');
 if(!values['license-public-key'])throw Error('Release publisher Ed25519 PUBLIC key required: --license-public-key FILE. Never supply the private key.');
 const bytes=fs.readFileSync(path.resolve(values['license-public-key']),'utf8');
 if(bytes.includes('PRIVATE KEY'))throw Error('Private key rejected');
 const key=crypto.createPublicKey(bytes);if(key.asymmetricKeyType!=='ed25519')throw Error('Publisher Ed25519 public key required');
 const publicKey=key.export({format:'pem',type:'spki'}).toString();
 const out=values.outdir?path.resolve(values.outdir):path.join(pkg,'dist');
 if(out===root||out===pkg||!out.endsWith(path.sep+'dist'))throw Error('Use an owned output directory named dist');
 fs.mkdirSync(out,{recursive:true});
 if(fs.readdirSync(out).length)throw Error('Use an empty owned output directory; existing output was preserved');
 const template=parse(fs.readFileSync(path.join(root,'packages/public-api/wrangler.toml'),'utf8'));
 // Only binding NAMES and compatibility settings cross this boundary. No hosted
 // variables, resource IDs, routes, assets, secrets or account configuration do.
 const manifest={version:1,compatibilityDate:template.compatibility_date,compatibilityFlags:template.compatibility_flags,kv:template.kv_namespaces.map(v=>v.binding),r2:template.r2_buckets.map(v=>v.binding),durableObjects:Object.fromEntries(template.durable_objects.bindings.map(v=>[v.name,{className:v.class_name,useSQLite:true}]))};
 // Reuse the relay class already covered by the deployed migration. OpenOrange binds
 // it only when the private server configuration selects relay devices.
 manifest.durableObjects.AGLIT_HOSTED_RELAY={className:'HostedRelayState',useSQLite:true};
 fs.writeFileSync(path.join(out,'bindings.json'),JSON.stringify(manifest));
 const temp=fs.mkdtempSync(path.join(os.tmpdir(),'aglit-server-build-'));fs.chmodSync(temp,0o700);
 try{
  fs.mkdirSync(path.join(temp,'home'),{mode:0o700});fs.writeFileSync(path.join(temp,'empty.env'),'');
  const config={name:'aglit-server-package',main:entry,compatibility_date:manifest.compatibilityDate,compatibility_flags:manifest.compatibilityFlags,alias:{'@aglit-ai/types/generated/public-api-types':path.join(root,'packages/types/src/generated/public-api-types.ts'),'@aglit-ai/pipeline-app/ui':path.join(pkg,'src/pipeline-assets.ts'),'@aglit-ai/pipeline-app/remote-browser':path.join(pkg,'src/pipeline-assets.ts')},vars:{},define:{__AGLIT_SERVER_LICENSE_PUBLIC_KEY__:JSON.stringify(publicKey)},durable_objects:{bindings:template.durable_objects.bindings},migrations:template.migrations};
  const staged=await require('./public-source-stage.cjs').stagePublicSource(root,pkg,temp,config.alias,config.define,entry);
  config.main=staged.main;config.alias=staged.alias;
  fs.writeFileSync(path.join(temp,'wrangler.json'),JSON.stringify(config));
  const cli=path.join(path.dirname(require.resolve('wrangler/package.json',{paths:[path.join(root,'packages/public-api')]})),'bin/wrangler.js');
  const result=spawnSync(process.execPath,[cli,'deploy','--dry-run','--config',path.join(temp,'wrangler.json'),'--outdir',path.join(temp,'worker'),'--minify','--metafile',path.join(temp,'worker-meta.json'),'--env-file',path.join(temp,'empty.env')],{cwd:temp,env:{PATH:process.env.PATH,HOME:path.join(temp,'home'),WRANGLER_SEND_METRICS:'false',NO_COLOR:'1'},stdio:'inherit'});
  if(result.status!==0)throw Error('Isolated worker compilation failed');
  const candidates=fs.readdirSync(path.join(temp,'worker')).filter(f=>/\.js$/.test(f));
  if(candidates.length!==1)throw Error('Expected one self-contained worker module');
  fs.copyFileSync(path.join(temp,'worker',candidates[0]),path.join(out,'worker.js'));
  const metas=[{base:temp,inputs:Object.keys(JSON.parse(fs.readFileSync(path.join(temp,'worker-meta.json'),'utf8')).inputs)}];
  const notificationTemp=path.join(temp,'notification');fs.mkdirSync(notificationTemp,{mode:0o700});
  const notification=await require('./public-source-stage.cjs').stagePublicSource(root,pkg,notificationTemp,{},config.define,path.join(root,'packages/public-api/src/worker/notification-capability-worker.ts'));
  fs.writeFileSync(path.join(notificationTemp,'wrangler.json'),JSON.stringify({name:'aglit-server-notification',main:notification.main,compatibility_date:manifest.compatibilityDate,compatibility_flags:manifest.compatibilityFlags,alias:notification.alias,vars:{}}));
  const notificationBuild=spawnSync(process.execPath,[cli,'deploy','--dry-run','--config',path.join(notificationTemp,'wrangler.json'),'--outdir',path.join(notificationTemp,'worker'),'--minify','--metafile',path.join(notificationTemp,'worker-meta.json'),'--env-file',path.join(temp,'empty.env')],{cwd:notificationTemp,env:{PATH:process.env.PATH,HOME:path.join(temp,'home'),WRANGLER_SEND_METRICS:'false',NO_COLOR:'1'},stdio:'inherit'});
  if(notificationBuild.status!==0)throw Error('Isolated notification compilation failed');
  const notificationFiles=fs.readdirSync(path.join(notificationTemp,'worker')).filter(f=>/\.js$/.test(f));if(notificationFiles.length!==1)throw Error('One notification worker required');
  fs.copyFileSync(path.join(notificationTemp,'worker',notificationFiles[0]),path.join(out,'notification-worker.js'));
  metas.push({base:notificationTemp,inputs:Object.keys(JSON.parse(fs.readFileSync(path.join(notificationTemp,'worker-meta.json'),'utf8')).inputs)});
  fs.writeFileSync(path.join(out,'build-classification.json'),JSON.stringify({version:1,qualificationOnly:values['qualification-only']===true,publisherKeySha256:crypto.createHash('sha256').update(key.export({format:'der',type:'spki'})).digest('hex')}));
  for(const name of ['cli','runtime']){const built=await esbuild.build({entryPoints:[path.join(pkg,'src',name+'.cjs')],outfile:path.join(out,name+'.cjs'),bundle:true,platform:'node',target:'node24',format:'cjs',minify:true,sourcemap:false,legalComments:'eof',metafile:true,external:['ws'],define:{__AGLIT_SERVER_LICENSE_PUBLIC_KEY__:JSON.stringify(publicKey)}});metas.push({base:process.cwd(),inputs:Object.keys(built.metafile.inputs)});}
  metas.push(await require('./build-ui.cjs').buildUi(root,out));
  const notices=new Map();
  for(const meta of metas)for(const input of meta.inputs){let current=path.dirname(path.resolve(meta.base,input));if(!current.includes(path.sep+'node_modules'+path.sep))continue;for(;;){const manifest=path.join(current,'package.json');if(fs.existsSync(manifest)){const item=JSON.parse(fs.readFileSync(manifest,'utf8'));if(item.name&&!item.name.startsWith('@aglit-ai/')){const id=item.name+'@'+item.version;if(!notices.has(id)){const texts=[];for(const name of ['LICENSE','LICENSE.md','LICENSE.txt','LICENSE-APACHE','LICENSE-MIT','LICENSE-APACHE.txt','LICENSE-MIT.txt','LICENCE','LICENCE.md','LICENCE.txt','license','license.md','license.txt','OFL.txt','NOTICE','NOTICE.txt','COPYING']){const file=path.join(current,name);if(fs.existsSync(file)&&fs.statSync(file).isFile())texts.push(fs.readFileSync(file,'utf8'));}if(!texts.length&&['wrangler','@cloudflare/unenv-preset'].includes(item.name))for(const name of ['LICENSE-MIT','LICENSE-APACHE'])texts.push(fs.readFileSync(path.join(pkg,'third-party','cloudflare-sdk-'+name),'utf8'));if(!texts.length){const record=JSON.parse(fs.readFileSync(path.join(pkg,'third-party/browser-notices.json'),'utf8')).packages[id];if(record){const notice=fs.readFileSync(path.join(pkg,'third-party',record.file));if(crypto.createHash('sha256').update(notice).digest('hex')!==record.sha256)throw Error('Third-party notice integrity failed: '+id+' ('+record.file+' does not match its recorded sha256)');texts.push(notice.toString('utf8'));}}if(!texts.length)throw Error('Third-party license notice required: '+id);notices.set(id,id+'\nLicense: '+String(item.license||'See upstream package')+'\n'+(texts.length?texts.join('\n'):'License notice requires publisher review; consult upstream package.'));}}break;}const parent=path.dirname(current);if(parent===current)break;current=parent;}}
  fs.writeFileSync(path.join(out,'THIRD_PARTY_NOTICES.txt'),[...notices].sort(([a],[b])=>a.localeCompare(b)).map(([,text])=>text).join('\n\n----------------\n\n')+'\n');
  fs.chmodSync(path.join(out,'cli.cjs'),0o755);
  const {auditDirectory}=require('./audit-package.cjs');auditDirectory(out,'dist');
  console.log('Server compiled and credential scan passed. Publisher key fingerprint: '+crypto.createHash('sha256').update(key.export({format:'der',type:'spki'})).digest('hex'));
 }finally{fs.rmSync(temp,{recursive:true,force:true});}
}
// Every failure prints its own message: the build's errors name files, packages and rules, never
// configuration or credential values.
main().catch(error=>{console.error('server_build_failed: '+(error&&error.message?error.message:String(error)));process.exitCode=1;});
