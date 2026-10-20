'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {execFileSync}=require('node:child_process');
const need=(value,message)=>{if(!value)throw Error(message);};
const stamp=s=>[s.dev,s.ino,s.size,s.mtimeMs,s.ctimeMs,s.uid,s.mode,s.nlink].join(':');
function readPrivate(file){
 const s=fs.lstatSync(file);need(s.isFile()&&!s.isSymbolicLink()&&s.nlink===1&&s.size>0&&s.size<=16384&&fs.realpathSync(file)===file&&s.uid===process.getuid()&&!(s.mode&0o077),'Original private package receipt required');
 const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
 try{need(stamp(fs.fstatSync(fd))===stamp(s),'Package receipt changed');const bytes=fs.readFileSync(fd);need(bytes.length===s.size&&stamp(fs.fstatSync(fd))===stamp(s)&&stamp(fs.lstatSync(file))===stamp(s),'Package receipt changed');return JSON.parse(bytes);}finally{fs.closeSync(fd);}
}
async function sha256(file){const h=crypto.createHash('sha256');for await(const b of fs.createReadStream(file))h.update(b);return h.digest('hex');}
function packageSource(receiptFile){
 need(path.isAbsolute(receiptFile)&&path.normalize(receiptFile)===receiptFile&&path.basename(receiptFile)==='mobile-app-ios-package.json'&&path.basename(path.dirname(receiptFile))==='.deploy-state','Exact saved iOS package receipt required');
 const sourceRoot=path.dirname(path.dirname(receiptFile)),built=readPrivate(receiptFile);
 const git=(...args)=>execFileSync('git',['-c','core.fsmonitor=false','-c','diff.autoRefreshIndex=false',...args],{cwd:sourceRoot,encoding:'utf8',env:{...process.env,GIT_OPTIONAL_LOCKS:'0',GIT_NO_LAZY_FETCH:'1'}}).trim();
 need(built.platform==='ios'&&/^[a-f0-9]{40}$/.test(built.source)&&sourceRoot===git('rev-parse','--show-toplevel')&&built.source===git('rev-parse','HEAD')&&!git('status','--porcelain','--untracked-files=no'),'Saved iOS source differs');
 require('../../../scripts/deploy/mobile-release-version.cjs').assertRecordedVersion(sourceRoot,built.source,built.version,{continuous:process.env.AGLIT_PACKAGE_CD_SOURCE_COMMIT===undefined?undefined:true,platform:'ios'});
 need(process.env.AGLIT_PACKAGE_CD_SOURCE_COMMIT===undefined||process.env.AGLIT_PACKAGE_CD_SOURCE_COMMIT===built.source,'Saved iOS admitted source differs');
 return{sourceRoot,built,git};
}
async function packageUpload(receiptFile,ipaPath,identity){
 const{sourceRoot,built,git}=packageSource(receiptFile);
 need(built.version===identity.version&&identity.bundleId==='ai.aglit.mobile'&&/^\d+$/.test(identity.build),'Saved iOS native identity differs');
 need(built.artifact===ipaPath&&built.directory===path.dirname(ipaPath)&&path.isAbsolute(ipaPath)&&fs.realpathSync(ipaPath)===ipaPath&&/^[a-f0-9]{64}$/.test(built.sha256)&&await sha256(ipaPath)===built.sha256,'Saved iOS artifact bytes differ');
 const dir=fs.lstatSync(built.directory);need(dir.isDirectory()&&!dir.isSymbolicLink()&&fs.realpathSync(built.directory)===built.directory&&dir.uid===process.getuid()&&!(dir.mode&0o022),'Original release output owner required');
 const binding={source:built.source,sha256:built.sha256,...identity};
 const file=path.join(built.directory,'.aglit-ios-package-upload.json');
 let previous=null;
 try{previous=readPrivate(file);}catch(error){if(error.code!=='ENOENT')throw error;}
 if(previous){need(Object.keys(previous).sort().join(',')==='binding,state,version'&&previous.version===1&&JSON.stringify(previous.binding)===JSON.stringify(binding),'iOS upload checkpoint differs from exact package');need(previous.state==='uploaded','iOS upload outcome is unresolved; inspect original attempt without replay');}
 function syncDirectory(){const fd=fs.openSync(built.directory,fs.constants.O_RDONLY);try{fs.fsyncSync(fd);}finally{fs.closeSync(fd);}}
 function write(state,exclusive){
  const data=JSON.stringify({version:1,binding,state})+'\n';
  if(exclusive){const fd=fs.openSync(file,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_NOFOLLOW,0o600);try{fs.writeFileSync(fd,data);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}syncDirectory();return;}
  const current=readPrivate(file);need(current.state==='uploading'&&JSON.stringify(current.binding)===JSON.stringify(binding),'Original iOS upload checkpoint changed');
  const temp=file+'.'+crypto.randomUUID();const fd=fs.openSync(temp,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_NOFOLLOW,0o600);
  try{fs.writeFileSync(fd,data);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}fs.renameSync(temp,file);syncDirectory();
 }
 async function verify(){need(await sha256(ipaPath)===built.sha256&&JSON.stringify(readPrivate(receiptFile))===JSON.stringify(built)&&git('rev-parse','HEAD')===built.source&&!git('status','--porcelain','--untracked-files=no'),'Package bytes/source changed during upload');}
 return{uploaded:previous?.state==='uploaded',async begin(){await verify();need(!previous,'Already uploaded package must not upload again');write('uploading',true);},async complete(){await verify();write('uploaded',false);}};
}
module.exports={packageSource,packageUpload};
