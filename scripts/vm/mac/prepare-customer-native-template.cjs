#!/usr/bin/env node
'use strict';
// Build-only, new Apple template. No customer/employee VM adoption or publication.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {spawn,execFileSync}=require('node:child_process');
const schema=require('./customer-native-template.schema.json');
const requirement='=identifier "ai.aglit.customer.native-template-producer-v1" and anchor apple generic and certificate leaf[subject.OU] = "8DVJD3J343" and entitlement["com.apple.security.virtualization"] exists';
const stamp=s=>[s.dev,s.ino,s.uid,s.mode,s.nlink,s.size,s.mtimeNs,s.ctimeNs].join(':');
function parse(value,name){const rule=schema.$defs[name];if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).sort().join(',')!==[...rule.required].sort().join(','))throw Error('Closed native template record required');for(const [key,r]of Object.entries(rule.properties)){const v=value[key];if(Object.hasOwn(r,'const')?v!==r.const:r.type==='integer'?!Number.isSafeInteger(v)||v<r.minimum||v>r.maximum:typeof v!=='string'||!new RegExp(r.pattern).test(v))throw Error('Pinned native template record required');}return value;}
function directory(file){const s=fs.lstatSync(file);if(!s.isDirectory()||s.isSymbolicLink()||s.uid!==process.getuid()||(s.mode&0o077)||fs.realpathSync(file)!==file)throw Error('Private native template parent required');}
function held(file,maximum,privateMode=false){const before=fs.lstatSync(file,{bigint:true});if(!before.isFile()||before.isSymbolicLink()||before.uid!==BigInt(process.getuid())||before.nlink!==1n||(before.mode&(privateMode?0o077n:0o022n))||before.size<1n||before.size>BigInt(maximum)||fs.realpathSync(file)!==file)throw Error('Original native template input required');const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);try{const verify=()=>{if(stamp(fs.fstatSync(fd,{bigint:true}))!==stamp(before)||stamp(fs.lstatSync(file,{bigint:true}))!==stamp(before))throw Error('Native template input changed');};verify();return{fd,size:Number(before.size),verify,close:()=>fs.closeSync(fd)}}catch(e){fs.closeSync(fd);throw e}}
function digest(h){const hash=crypto.createHash('sha256'),b=Buffer.alloc(1048576);let at=0;while(at<h.size){const n=fs.readSync(h.fd,b,0,Math.min(b.length,h.size-at),at);if(!n)throw Error('Native template input incomplete');hash.update(b.subarray(0,n));at+=n;}h.verify();return hash.digest('hex');}
async function main(args=process.argv.slice(2)){
 const create=args.includes('--create'),retained=args.includes('--qualify-retained'),selected=args.filter(x=>!['--create','--qualify-retained'].includes(x));if(args.filter(x=>x==='--create').length>1||args.filter(x=>x==='--qualify-retained').length>1||create&&retained||selected.length!==2||selected[0]!=='--input')throw Error('Use --input /absolute/private-input.json [--create | --qualify-retained]');
 const input=held(selected[1],16384,true);let value;try{value=parse(JSON.parse(fs.readFileSync(input.fd,'utf8')),retained?'retainedInput':'input');input.verify();}finally{input.close();}
 const parent=path.join(os.homedir(),'.aglit-ai/pipelines/artifacts');if(path.dirname(value.outputDirectory)!==parent||path.resolve(value.outputDirectory)!==value.outputDirectory)throw Error('New owned native template namespace required');directory(parent);
 if(retained)directory(value.outputDirectory);else try{fs.lstatSync(value.outputDirectory);throw Error('Existing template preserved; choose a new template namespace');}catch(e){if(e.code!=='ENOENT')throw e;}
 const plan={kind:'aglit-native-mac-template-plan-v1',diskBytes:128000000000,method:'blank-asif-before-apple-install',createsNewTemplateOnly:true,existingVmsChanged:false,normalBootPerformed:false,bootstrapQualified:false,runtimeReady:false,distributionEligible:false};
 if(!create&&!retained){console.log(JSON.stringify(plan));return;}
 if(process.platform!=='darwin'||process.arch!=='arm64'||Number(os.release().split('.')[0])<25)throw Error('Native Apple silicon macOS26 or later producer required');
 const restore=retained?null:held(value.restoreImage,34359738368),helper=held(value.helper,10485760);
 try{
  if(restore&&(restore.size!==value.restoreBytes||digest(restore)!==value.restoreSha256)||digest(helper)!==value.helperSha256)throw Error('Reviewed restore image and helper required');
  execFileSync('/usr/bin/codesign',['--verify','--strict','-R',requirement,value.helper],{stdio:'ignore',timeout:30000});
  const entitlements=execFileSync('/usr/bin/codesign',['--display','--entitlements',':-',value.helper],{stdio:['ignore','pipe','ignore'],timeout:30000});
  const fields=JSON.parse(execFileSync('/usr/bin/plutil',['-convert','json','-o','-','-'],{input:entitlements,timeout:30000}));
  if(JSON.stringify(fields)!==JSON.stringify({'com.apple.security.virtualization':true}))throw Error('Virtualization-only native template helper required');
  helper.verify();restore?.verify();
  const child=spawn(value.helper,[],{stdio:['pipe','pipe','inherit'],env:{PATH:'/usr/bin:/bin:/usr/sbin:/sbin',HOME:os.homedir(),LANG:'en_US.UTF-8',LC_ALL:'en_US.UTF-8'}});
  let output='',invalid=false,requested=false;
  const cancel=()=>{if(requested)return;requested=true;child.kill('SIGTERM');};
  for(const sig of ['SIGINT','SIGTERM','SIGHUP'])process.once(sig,cancel);
  // VZMacOSInstaller is cancelled through NSProgress and joined by the helper.
  // Do not force-stop an installing VM or claim a timed-out image is ready.
  const timer=setTimeout(cancel,45*60*1000);
  child.stdout.on('data',b=>{if(output.length+b.length>16384){invalid=true;cancel();}else output+=b.toString('utf8')});child.stdin.on('error',()=>{invalid=true;cancel()});
  child.stdin.end(JSON.stringify(value)+'\n');
  let result;try{result=await new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',(code,signal)=>resolve({code,signal}));});}
  finally{clearTimeout(timer);for(const sig of ['SIGINT','SIGTERM','SIGHUP'])process.removeListener(sig,cancel);}
  helper.verify();restore?.verify();if(invalid||requested||result.code!==0||result.signal)throw Error('Native template creation did not qualify; preserve its output');
  const receipt=held(path.join(value.outputDirectory,'capacity.json'),16384,true);try{const bytes=fs.readFileSync(receipt.fd,'utf8'),record=parse(JSON.parse(bytes),'capacity');receipt.verify();if(output.trim()!==bytes.trim()||record.restoreSha256!==value.restoreSha256||record.restoreBytes!==value.restoreBytes)throw Error('Original native template receipt required');console.log(bytes.trim());}finally{receipt.close();}
 }finally{restore?.close();helper.close();}
}
module.exports={main,parse};
if(require.main===module)main().catch(e=>{console.error(e.message);process.exitCode=1});
