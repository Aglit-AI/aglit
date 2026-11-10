'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const digest=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
// The frozen recipe owns the build identity; checked-in native metadata may lag
// app.json. Prepare only this build's Info.plist and restore only our own bytes.
function prepareUnsignedBuildIdentity(iosRoot,version,build){
 if(!/^\d+\.\d+\.\d+$/.test(version)||!/^\d+$/.test(String(build)))throw Error('Exact unsigned build identity required');
 const file=path.join(iosRoot,'AglitAI/Info.plist'),stat=fs.lstatSync(file);
 if(!stat.isFile()||stat.isSymbolicLink()||fs.realpathSync(file)!==file||typeof process.getuid==='function'&&stat.uid!==process.getuid())throw Error('Original unsigned native metadata required');
 const original=fs.readFileSync(file);let text=original.toString('utf8');
 for(const [key,value]of [['CFBundleShortVersionString',version],['CFBundleVersion',String(build)]]){
  const pattern=new RegExp('(<key>'+key+'<\\/key>\\s*<string>)[^<]*(<\\/string>)','g');
  if([...text.matchAll(pattern)].length!==1)throw Error('Unambiguous unsigned native identity required');
  text=text.replace(pattern,(_all,prefix,suffix)=>prefix+value+suffix);
 }
 const prepared=Buffer.from(text),stamp=s=>[s.dev,s.ino,s.uid,s.mode].join(':');
 if(!fs.readFileSync(file).equals(original)||stamp(fs.lstatSync(file))!==stamp(stat))throw Error('Unsigned native metadata changed before preparation');
 if(!prepared.equals(original))fs.writeFileSync(file,prepared);
 let restored=false;
 return {buildArguments:['CURRENT_PROJECT_VERSION='+build,'MARKETING_VERSION='+version],receipt:{version:1,marketingVersion:version,build:String(build),originalInfoSha256:digest(original),preparedInfoSha256:digest(prepared)},restore(){
  if(restored)return;
  if(stamp(fs.lstatSync(file))!==stamp(stat)||!fs.readFileSync(file).equals(prepared))throw Error('Unsigned native metadata changed; preserve it for inspection');
  if(!prepared.equals(original))fs.writeFileSync(file,original);restored=true;
 }};
}
module.exports={prepareUnsignedBuildIdentity};
