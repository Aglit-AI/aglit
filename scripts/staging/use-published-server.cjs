#!/usr/bin/env node
'use strict';
// Adopt npm's metadata-only publication transformation. Every compiled member
// must remain byte-identical to the source-bound build before activation.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {execFileSync}=require('node:child_process'),{parseArgs}=require('node:util');
const {manifestAt,digest}=require('./runtime.cjs');
const {auditPublicationTar}=require('../../packages/server/scripts/audit-publication.cjs');
const {allowedFiles}=require('../../packages/server/scripts/audit-package.cjs');
const ordered=x=>Array.isArray(x)?x.map(ordered):x&&typeof x==='object'?Object.fromEntries(Object.keys(x).sort().map(k=>[k,ordered(x[k])])):x;
function need(v){if(!v)throw Error('Published staging distribution binding failed; values withheld');}
const read=(tar,name)=>execFileSync('/usr/bin/tar',['-xOzf',tar,'package/'+name],{maxBuffer:128*1024*1024,stdio:['ignore','pipe','pipe']});
async function main(){
 const {values}=parseArgs({options:{publication:{type:'string'},'source-root':{type:'string'}}});
 need(process.platform==='darwin'&&process.getuid()===501&&execFileSync('/usr/sbin/ioreg',['-rd1','-c','IOPlatformExpertDevice'],{encoding:'utf8'}).includes('5945F500-1E21-577A-B356-AC3C6654A236'));
 const base=path.join(os.homedir(),'.aglit-ai/pipelines'),artifact=path.join(base,'public-api-staging/artifact'),parent=path.dirname(artifact),source=fs.realpathSync(values['source-root']);
 const receiptFile=fs.realpathSync(values.publication);need(receiptFile.startsWith(path.join(base,'server-staging-npm')+path.sep)&&path.basename(receiptFile)==='publication.json');
 const receipt=JSON.parse(fs.readFileSync(receiptFile,'utf8')),manifest=manifestAt(artifact);
 need(receipt.published===true&&receipt.registryDownloadVerified===true&&receipt.name==='@aglit-ai/server'&&receipt.tag==='staging'&&receipt.sourceCommit===manifest.sourceSha&&/^0\.1\.0-staging\.g[a-f0-9]{12}$/.test(receipt.packageVersion)&&receipt.packageVersion.endsWith(manifest.sourceSha.slice(0,12)));
 need(source.startsWith(base+path.sep)&&execFileSync('git',['rev-parse','HEAD'],{cwd:source,encoding:'utf8'}).trim()===manifest.sourceSha);
 const downloaded=path.join(path.dirname(receiptFile),'registry-download.tgz');need(digest(downloaded)===receipt.sha256&&'sha512-'+crypto.createHash('sha512').update(fs.readFileSync(downloaded)).digest('base64')===receipt.integrity);
 auditPublicationTar(downloaded,{sourceRoot:source});
 const oldArchive=path.join(artifact,'server.tgz');
 for(const name of allowedFiles)if(name!=='package.json')need(read(oldArchive,name).equals(read(downloaded,name)));
 const original=JSON.parse(read(oldArchive,'package.json')),published=JSON.parse(read(downloaded,'package.json'));
 const expected={...original,version:receipt.packageVersion,aglitSourceCommit:receipt.sourceCommit};delete expected.private;delete expected.scripts;delete expected.devDependencies;
 need(JSON.stringify(ordered(expected))===JSON.stringify(ordered(published)));
 const response=await fetch('https://registry.npmjs.org/@aglit-ai%2fserver/'+encodeURIComponent(receipt.packageVersion),{redirect:'error',signal:AbortSignal.timeout(15000)});need(response.ok);const metadata=await response.json();
 need(metadata.dist?.integrity===receipt.integrity&&metadata.aglitSourceCommit===receipt.sourceCommit&&metadata._npmUser?.name==='aglit-ai-dev');
 const lock=path.join(parent,'prepare.lock');fs.mkdirSync(lock,{mode:0o700});let changed=false;
 const originalManifest=fs.readFileSync(path.join(artifact,'manifest.json')),oldArchiveHash=digest(oldArchive),archiveBackup=path.join(path.dirname(receiptFile),'source-build-server.tgz');
 try{
  need(digest(oldArchive)===manifest.files['server.tgz']);
  fs.copyFileSync(oldArchive,archiveBackup,fs.constants.COPYFILE_EXCL);fs.chmodSync(archiveBackup,0o600);
  fs.writeFileSync(path.join(path.dirname(receiptFile),'source-build-manifest.json'),originalManifest,{flag:'wx',mode:0o600});
  const next=structuredClone(manifest);next.files['server.tgz']=receipt.sha256;
  next.npmDistribution={registry:'https://registry.npmjs.org/',name:receipt.name,version:receipt.packageVersion,sourceCommit:receipt.sourceCommit,integrity:receipt.integrity,archiveSha256:receipt.sha256,buildArchiveSha256:oldArchiveHash};
  fs.copyFileSync(downloaded,path.join(artifact,'server.tgz.next'),fs.constants.COPYFILE_EXCL);fs.renameSync(path.join(artifact,'server.tgz.next'),oldArchive);changed=true;
  fs.writeFileSync(path.join(artifact,'manifest.json.next'),JSON.stringify(next,null,2),{flag:'wx',mode:0o600});fs.renameSync(path.join(artifact,'manifest.json.next'),path.join(artifact,'manifest.json'));manifestAt(artifact);
  console.log(JSON.stringify({adopted:true,version:receipt.packageVersion,source:receipt.sourceCommit,registryArchiveVerified:true,compiledMembersIdentical:true}));
 }catch(e){if(changed){fs.copyFileSync(archiveBackup,oldArchive);fs.writeFileSync(path.join(artifact,'manifest.json'),originalManifest);}for(const name of ['server.tgz.next','manifest.json.next']){const f=path.join(artifact,name);if(fs.existsSync(f))fs.unlinkSync(f);}throw e;}
 finally{fs.rmdirSync(lock);}
}
main().catch(()=>{console.error('Published staging distribution adoption stopped; existing runtime and private state were preserved.');process.exitCode=1});
