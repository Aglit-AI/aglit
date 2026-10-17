'use strict';
// Read-only qualification of build outputs left by a previous public Worker build.
// Unknown files and tracked edits retain the ordinary source guard. No files are
// removed, moved, rewritten or hidden with private Git configuration.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),{promisify}=require('node:util'),execFile=promisify(require('node:child_process').execFile),fsp=fs.promises;
const outputs=['packages/desktop-app/dist-remote-access/','packages/public-api/remote-access-dist/.well-known/','packages/public-api/remote-access-dist/_headers'];
const git=async(root,args)=>(await execFile('git',args,{cwd:root,encoding:'utf8',timeout:10000,maxBuffer:4000000})).stdout;
async function inspectGeneratedWebOutputs(root,sha){
 if(!path.isAbsolute(root)||fs.realpathSync(root)!==root||!/^[a-f0-9]{40}$/.test(sha))throw Error('Frozen generated web source required');
 await git(root,['diff','--quiet','HEAD']);await git(root,['diff','--cached','--quiet']);
 const ignored=new Set((await git(root,['show',sha+':.gitignore'])).split(/\r?\n/));
 if(outputs.some(value=>!ignored.has(value)))throw Error('Selected source must declare generated web output exclusions');
 const names=outputs.map(value=>value.replace(/\/$/,''));
 if((await git(root,['ls-files','--',...names])).trim()||(await git(root,['ls-tree','-r','--name-only',sha,'--',...names])).trim())throw Error('Tracked web source remains protected');
 const files=(await git(root,['ls-files','--others','--exclude-standard','-z'])).split('\0').filter(Boolean);
 if(!files.length||files.length>10000)throw Error('Bounded generated web outputs required');
 const seen=new Map();
 for(const name of files){
  if(/[\r\n\\]/.test(name)||name.split('/').some(part=>!part||part==='.'||part==='..')||!outputs.some(value=>value.endsWith('/')?name.startsWith(value):name===value))throw Error('Authored untracked source remains protected');
  for(let file=path.join(root,name);;file=path.dirname(file)){
   if(!seen.has(file)){
    const s=await fsp.lstat(file);
    if(s.isSymbolicLink()||!s.isFile()&&!s.isDirectory()||s.uid!==process.getuid()||await fsp.realpath(file)!==file)throw Error('Generated web output custody changed');
    seen.set(file,[s.dev,s.ino,s.uid,s.mode,s.size,s.mtimeMs,s.ctimeMs]);
   }
   if(file===root)break;
  }
 }
 return {count:files.length,digest:crypto.createHash('sha256').update(JSON.stringify([...seen])).digest('hex')};
}
async function allowGeneratedWebOutputs({root,sha,lane,jobId,authorize}){
 if(!/^[a-f0-9-]{36}$/.test(jobId)||typeof authorize!=='function'||!require('./pipeline-lane-layout.cjs').laneSourceMatches(lane,root,sha))throw Error('Owned public Worker lane required');
 const assertOwner=async()=>{
  const file=path.join(lane,'.build-lock/owner.json'),s=await fsp.lstat(file);
  if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||s.mode&0o077||s.uid!==process.getuid()||await fsp.realpath(file)!==file)throw Error('Private public Worker lane owner required');
  const owner=JSON.parse(await fsp.readFile(file));
  if(owner.pid!==process.pid||owner.jobId!==jobId||owner.source!==sha)throw Error('Another job owns generated web outputs');
 };
 await assertOwner();const before=await inspectGeneratedWebOutputs(root,sha);await authorize();await assertOwner();const after=await inspectGeneratedWebOutputs(root,sha);await assertOwner();
 if(before.digest!==after.digest)throw Error('Generated web outputs changed during authorization');
 // The subsequent non-forced checkout retains these untracked files. The
 // selected revision's tracked .gitignore supplies their normal build policy.
 return after;
}
module.exports={inspectGeneratedWebOutputs,allowGeneratedWebOutputs};
