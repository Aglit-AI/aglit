#!/usr/bin/env node
'use strict';
// Operator entrypoint. Native macOS administrator authorization is the privilege
// boundary; this has no password reader, sudo fallback or unattended grant.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {spawnSync}=require('node:child_process');
const contract=require('../../packages/host-setup-shared/src/contracts/customer-qualification-maintenance.schema.json');
function validate(value,rule){
 if(rule.$ref)return validate(value,contract.$defs[rule.$ref.split('/').pop()]);
 if(rule.oneOf){let matches=0;for(const choice of rule.oneOf)try{validate(value,choice);matches++;}catch{}if(matches!==1)throw Error('Closed maintenance union required');return;}
 if(Object.hasOwn(rule,'const')&&value!==rule.const||rule.enum&&!rule.enum.includes(value))throw Error('Closed maintenance value required');
 const type=value===null?'null':Array.isArray(value)?'array':Number.isSafeInteger(value)?'integer':typeof value;
 if(rule.type&&!(Array.isArray(rule.type)?rule.type:[rule.type]).includes(type))throw Error('Closed maintenance type required');
 if(type==='integer'&&(rule.minimum!==undefined&&value<rule.minimum||rule.maximum!==undefined&&value>rule.maximum))throw Error('Bounded maintenance number required');
 if(type==='string'&&(rule.pattern&&!new RegExp(rule.pattern).test(value)||rule.minLength&&value.length<rule.minLength||rule.maxLength&&value.length>rule.maxLength))throw Error('Closed maintenance string required');
 if(type==='object'){if(!value||rule.required?.some(k=>!Object.hasOwn(value,k))||Object.keys(value).some(k=>!Object.hasOwn(rule.properties,k)))throw Error('Unknown or missing maintenance field');for(const[k,v]of Object.entries(value))validate(v,rule.properties[k]);}
}
const bootstrap=String.raw`
import base64, hashlib, json, os, pathlib, stat, subprocess, sys
assert os.geteuid()==0
source=base64.b64decode(sys.argv[1],validate=True)
request=base64.b64decode(sys.argv[2],validate=True)
assert 0<len(source)<=262144 and len(request)<=16384
digest=hashlib.sha256(source).hexdigest()
root=pathlib.Path('/Library/Application Support/Aglit AI/customer-qualification-maintenance')
for target in [pathlib.Path('/Library/Application Support/Aglit AI'),root,root/'helpers']:
 if not target.exists():
  os.mkdir(target,0o755)
 for parent in [target,*target.parents]:
  s=os.lstat(parent)
  assert stat.S_ISDIR(s.st_mode) and not stat.S_ISLNK(s.st_mode) and s.st_uid==0 and not s.st_mode&0o022
file=root/'helpers'/(digest+'.py')
if not os.path.lexists(file):
 fd=os.open(file,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o555)
 try:
  with os.fdopen(fd,'wb') as stream:
   stream.write(source);stream.flush();os.fsync(stream.fileno())
 except BaseException:
  raise
 fd=os.open(file.parent,os.O_RDONLY|os.O_NOFOLLOW)
 try:os.fsync(fd)
 finally:os.close(fd)
s=os.lstat(file)
assert stat.S_ISREG(s.st_mode) and not stat.S_ISLNK(s.st_mode) and s.st_uid==0 and s.st_nlink==1 and not s.st_mode&0o222 and s.st_size==len(source)
fd=os.open(file,os.O_RDONLY|os.O_NOFOLLOW)
try:
 actual=os.read(fd,262145);after=os.fstat(fd);current=os.lstat(file)
 stamp=lambda v:(v.st_dev,v.st_ino,v.st_size,v.st_mtime_ns,v.st_ctime_ns,v.st_mode,v.st_uid,v.st_nlink)
 assert actual==source and stamp(s)==stamp(after)==stamp(current)
finally:os.close(fd)
result=subprocess.run(['/usr/bin/python3','-I','-S',str(file)],input=request,stdout=subprocess.PIPE,stderr=subprocess.PIPE,env={'PATH':'/usr/bin:/bin:/usr/sbin:/sbin','LC_ALL':'C'},timeout=180)
assert result.returncode==0 and len(result.stdout)<=65536
sys.stdout.buffer.write(result.stdout)
`;
function shellQuote(value){return "'"+value.replaceAll("'","'\\''")+"'";}
function authorize(request){
 if(process.platform!=='darwin'||process.getuid?.()===0||!Buffer.isBuffer(request)||request.length>16384)throw Error('Interactive native macOS operator authorization required');
 const parsed=JSON.parse(request.toString('utf8'));validate(parsed,contract.$defs.request);
 if(parsed.platform!=='mac'||parsed.candidate.resourceId!=='customer-download-mac'||!Object.hasOwn(parsed.owner,'uid'))throw Error('Native Mac maintenance request required');
 const file=path.join(__dirname,'customer-qualification-maintenance-mac.py'),before=fs.lstatSync(file);
 if(!before.isFile()||before.isSymbolicLink()||before.nlink!==1||before.size<1||before.size>262144||before.uid!==process.getuid()||before.mode&0o022||fs.realpathSync(file)!==file)throw Error('Reviewed private maintenance source required');
 const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);let source;
 try{
  source=fs.readFileSync(fd);const stamp=s=>[s.dev,s.ino,s.size,s.uid,s.mode,s.nlink,s.mtimeMs,s.ctimeMs].join(':');
  if(stamp(before)!==stamp(fs.fstatSync(fd))||stamp(before)!==stamp(fs.lstatSync(file)))throw Error('Maintenance source changed');
 }finally{fs.closeSync(fd);}
 if(crypto.createHash('sha256').update(source).digest('hex')!==contract['x-aglit-maintenance-helper-sources']?.mac)throw Error('Reviewed maintenance helper source pin differs');
 // Both payloads are captured before the human authorization. Root verifies
 // those same bytes through a held file before invoking the fixed helper.
 const command=['/usr/bin/python3','-I','-S','-c',bootstrap,source.toString('base64'),request.toString('base64')].map(shellQuote).join(' ');
 const script='do shell script '+JSON.stringify(command)+' with administrator privileges';
 const result=spawnSync('/usr/bin/osascript',['-l','AppleScript','-e',script],{encoding:'utf8',timeout:240000,maxBuffer:131072,env:{PATH:'/usr/bin:/bin:/usr/sbin:/sbin',LC_ALL:'C'}});
 if(result.error||result.status!==0)throw Error('Native administrator authorization declined or maintenance unavailable; checkpoints preserved');
 const value=JSON.parse(result.stdout);
 if(value.kind!=='aglit-customer-qualification-maintenance-receipt-v1')throw Error('Closed native maintenance receipt required');
 return{receipt:value,helperSourceSha256:crypto.createHash('sha256').update(source).digest('hex')};
}
module.exports={authorize};
if(require.main===module){
 try{const bytes=Buffer.alloc(16385);let count=0,n;while(count<bytes.length&&(n=fs.readSync(0,bytes,count,bytes.length-count,null))>0)count+=n;const value=authorize(bytes.subarray(0,count));console.log(JSON.stringify(value));}
 catch{console.error('Native administrative customer maintenance unavailable; original state preserved.');process.exitCode=1;}
}
