'use strict';
const fs=require('node:fs'),path=require('node:path');
const fail=()=>{throw Error('Owned readable public MAS app payload required before signing');};
function entries(app){
 if(typeof app!=='string'||!path.isAbsolute(app)||path.resolve(app)!==app||!app.endsWith('.app')||fs.realpathSync(app)!==app)fail();
 const rows=[];let count=0;
 const visit=file=>{
  if(++count>16384)fail();
  const stat=fs.lstatSync(file);
  if(stat.uid!==process.getuid())fail();
  if(stat.isSymbolicLink()){
   const target=fs.realpathSync(file),relative=path.relative(app,target);
   if(stat.nlink!==1||!relative||relative==='..'||relative.startsWith('..'+path.sep)||path.isAbsolute(relative))fail();
   rows.push({file,stat,link:fs.readlinkSync(file),target});
   return;
  }
  if(!stat.isDirectory()&&(!stat.isFile()||stat.nlink!==1)||fs.realpathSync(file)!==file)fail();
  rows.push({file,stat});
  if(stat.isDirectory())for(const name of fs.readdirSync(file))visit(path.join(file,name));
 };
 visit(app);if(!rows[0].stat.isDirectory())fail();return rows;
}
function modes(app,normalize){
 for(const {file,stat,link,target}of entries(app)){
  if(stat.isSymbolicLink()){
   const same=(a,b)=>a.isSymbolicLink()&&a.dev===b.dev&&a.ino===b.ino&&a.uid===b.uid&&a.nlink===b.nlink&&a.size===b.size&&a.mtimeMs===b.mtimeMs;
   const before=fs.lstatSync(file),targetStamp=()=>{const s=fs.lstatSync(target);return[s.dev,s.ino,s.uid,s.nlink,s.mode,s.size,s.mtimeMs,s.ctimeMs].join(':');},originalTarget=targetStamp();
   if(!same(before,stat)||before.mode!==stat.mode||fs.readlinkSync(file)!==link||fs.realpathSync(file)!==target)fail();
   if(normalize)fs.lchmodSync(file,0o755); // Changes the admitted link, never its target.
   const after=fs.lstatSync(file);
   if(!same(after,before)||(after.mode&0o7777)!==0o755||fs.readlinkSync(file)!==link||fs.realpathSync(file)!==target||targetStamp()!==originalTarget)fail();
   continue;
  }
  const mode=stat.isDirectory()||stat.mode&0o111?0o755:0o644;
  const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
  try{
   const before=fs.fstatSync(fd);
   if(before.dev!==stat.dev||before.ino!==stat.ino||before.mode!==stat.mode||before.uid!==stat.uid||before.nlink!==stat.nlink)fail();
   if(normalize)fs.fchmodSync(fd,mode);
   const after=fs.fstatSync(fd),named=fs.lstatSync(file);
   if(after.dev!==before.dev||after.ino!==before.ino||after.uid!==before.uid||after.nlink!==before.nlink||after.size!==before.size||after.mtimeMs!==before.mtimeMs||
      (after.mode&0o7777)!==mode||named.dev!==after.dev||named.ino!==after.ino||named.mode!==after.mode||fs.realpathSync(file)!==file)fail();
  }finally{fs.closeSync(fd);}
 }
}
function preparePublicPayload(app,profile){
 if(!Buffer.isBuffer(profile)||!profile.length||profile.length>1048576)fail();
 entries(app);
 // This is a new PUBLIC data copy. Never carry private profile modes or xattrs.
 const fd=fs.openSync(path.join(app,'Contents/embedded.provisionprofile'),fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_NOFOLLOW,0o600);
 try{fs.writeFileSync(fd,profile);}finally{fs.closeSync(fd);}
 modes(app,true);
}
module.exports={preparePublicPayload,assertPublicPayload:app=>modes(app,false)};
