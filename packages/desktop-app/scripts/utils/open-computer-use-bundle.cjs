'use strict';
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const {execFileSync}=require('node:child_process');
const pin=require('./open-computer-use-release.json');
const relative='open-computer-use';
function selected(platform,arch){
 if(!['darwin','win32','linux'].includes(platform)||!['arm64','x64'].includes(arch))throw Error('Unsupported Open Computer Use target');
 const native=platform==='darwin'?'dist/Open Computer Use.app/':`dist/${platform==='win32'?'windows':'linux'}/${arch==='x64'?'amd64':'arm64'}/`;
 return Object.keys(pin.files).filter(file=>file.startsWith(native)||file.startsWith('scripts/node-repl/')||['package.json','LICENSE','THIRD_PARTY_NOTICES.md'].includes(file));
}
// signedFrom: the pinned source tree. A Windows Artifact Signing build signs
// the copied helper; admit a PE file whose only change from its pinned source
// is that Authenticode signature.
function inspect(root,platform=process.platform,arch=process.arch,signedFrom){
 const files=selected(platform,arch);
 for(const file of files){
  const target=path.join(root,file),stat=fs.lstatSync(target);
  const bytes=stat.isFile()&&!stat.isSymbolicLink()?fs.readFileSync(target):null;
  if(bytes&&crypto.createHash('sha256').update(bytes).digest('hex')===pin.files[file])continue;
  if(bytes&&signedFrom&&platform==='win32'){
   const original=fs.readFileSync(path.join(signedFrom,file));
   if(crypto.createHash('sha256').update(original).digest('hex')===pin.files[file]&&require('./pe-authenticode.cjs').isSignedCopyOf(bytes,original))continue;
  }
  throw Error(`Open Computer Use published file differs: ${file}`);
 }
 if(platform==='darwin'&&process.platform==='darwin')execFileSync('/usr/bin/codesign',['--verify','--deep','--strict','-R',
  '=identifier "com.ifuryst.opencomputeruse" and anchor apple generic and certificate leaf[subject.OU] = "J9P29FA5BX"',path.join(root,'dist/Open Computer Use.app')],{stdio:'pipe',timeout:30000});
 return {version:pin.version,files};
}
function configure(config,packageDirectory){
 const root=path.dirname(require.resolve('open-computer-use/package.json',{paths:[packageDirectory]}));
 // Native executables are copied once to the verified resource below. A second
 // node_modules copy gets re-signed by electron-builder and loses upstream identity.
 const existingFiles=config.files;
 config.files=[...(existingFiles===undefined?['**/*']:Array.isArray(existingFiles)?existingFiles:[existingFiles]),'!node_modules/open-computer-use/dist/**/*'];
 const load=value=>{if(value===undefined)return async()=>{};const result=typeof value==='function'?value:require(path.resolve(packageDirectory,value));
  const fn=typeof result==='function'?result:result.default;if(typeof fn!=='function')throw Error('Callable Desktop packaging hook required');return fn;};
 const before=load(config.beforePack),after=load(config.afterPack),signed=load(config.afterSign);
 const target=context=>({platform:context.electronPlatformName,arch:typeof context.arch==='string'?context.arch:({1:'x64',3:'arm64'})[context.arch]});
 const resources=context=>context.electronPlatformName==='darwin'?path.join(context.appOutDir,context.packager.appInfo.productFilename+'.app','Contents/Resources'):path.join(context.appOutDir,'resources');
 // Select at the actual packaging target boundary; the producer's OS/arch is not the target.
 config.beforePack=async context=>{const t=target(context);inspect(root,t.platform,t.arch);await before(context);inspect(root,t.platform,t.arch);};
 config.afterPack=async context=>{
  await after(context);const t=target(context),proof=inspect(root,t.platform,t.arch);
  const destination=path.join(resources(context),relative);
  if(fs.existsSync(destination))throw Error('Open Computer Use resource destination already exists; preserved');
  for(const file of proof.files){const output=path.join(destination,file);fs.mkdirSync(path.dirname(output),{recursive:true});fs.copyFileSync(path.join(root,file),output,fs.constants.COPYFILE_EXCL);fs.chmodSync(output,fs.statSync(path.join(root,file)).mode&0o777);}
  inspect(root,t.platform,t.arch);inspect(destination,t.platform,t.arch);
 };
 const artifactSigned=process.platform==='win32'&&!process.env.AGLIT_GITHUB_WINDOWS_SIGNING_POLICY&&require('./windows-artifact-signing.cjs').settings()!==null;
 config.afterSign=async context=>{await signed(context);const t=target(context);inspect(path.join(resources(context),relative),t.platform,t.arch,artifactSigned?root:undefined);};
 const previous=config.mac?.signIgnore;
 config.mac={...config.mac,signIgnore:[...(previous==null?[]:Array.isArray(previous)?previous:[previous]),'/Contents/Resources/open-computer-use/']};
}
module.exports={relative,selected,inspect,configure};
