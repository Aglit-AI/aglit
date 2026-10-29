'use strict';
// Only the original live producer can create a witness. No CLI, legacy adoption,
// descendant-closure assertion, selector update or output disposition is exposed.
const fs=require('node:fs'),path=require('node:path');
const {spawnSync}=require('node:child_process');
const files=require('./package-receipt-files.cjs');
const {assetNames}=require('./github-package-contract.cjs');
const schema=require('./windows-build-output-custody.schema.json');
const {need,hash}=files;
const tokens=new WeakMap();
const ROOT=path.resolve(__dirname,'../..');
const OWN=['scripts/deploy/windows-build-output-custody.cjs','scripts/deploy/windows-build-output-custody.ps1','scripts/deploy/windows-build-output-custody.schema.json','scripts/deploy/package-publication-windows-retirement.ps1','scripts/deploy/package-build-receipt.cjs','scripts/deploy/package-receipt-files.cjs','scripts/deploy/github-package-contract.cjs','scripts/deploy/pipeline-windows-private.cjs'];
const json=value=>Buffer.from(JSON.stringify(value)+'\n');
function closed(value,keys){need(value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).sort().join(',')===keys.slice().sort().join(','),'Original Windows custody shape differs');return value;}
function shape(value,rule){
  if(rule.$ref)return shape(value,rule.$ref.split('/').slice(1).reduce((node,key)=>node[key],schema));
  if(Object.hasOwn(rule,'const'))need(value===rule.const,'Windows witness constant differs');
  if(rule.type==='object'){closed(value,rule.required);for(const[key,child]of Object.entries(rule.properties))shape(value[key],child);}
  else if(rule.type==='array'){need(Array.isArray(value)&&value.length>=rule.minItems&&value.length<=rule.maxItems,'Windows witness array differs');for(const row of value)shape(row,rule.items);}
  else if(rule.type==='integer')need(Number.isSafeInteger(value)&&(rule.minimum===undefined||value>=rule.minimum)&&(rule.maximum===undefined||value<=rule.maximum),'Windows witness integer differs');
  else if(rule.type==='string')need(typeof value==='string'&&(!rule.pattern||new RegExp(rule.pattern).test(value))&&(rule.minLength===undefined||value.length>=rule.minLength)&&(rule.maxLength===undefined||value.length<=rule.maxLength),'Windows witness string differs');
  return value;
}
function sourceRead(file){
  files.canonical(file);const before=fs.lstatSync(file,{bigint:true});need(before.isFile()&&!before.isSymbolicLink()&&before.nlink===1n&&before.size>0n&&before.size<=1048576n,'Windows custody source unavailable');
  const stamp=s=>[s.dev,s.ino,s.size,s.nlink,s.mtimeNs,s.ctimeNs].map(String).join(':'),fd=fs.openSync(file,'r');
  try{need(stamp(fs.fstatSync(fd,{bigint:true}))===stamp(before),'Windows custody source changed');const bounded=Buffer.alloc(Number(before.size)+1);let total=0;while(total<bounded.length){const count=fs.readSync(fd,bounded,total,bounded.length-total,total);if(!count)break;total+=count;}need(total===Number(before.size)&&stamp(fs.fstatSync(fd,{bigint:true}))===stamp(before)&&stamp(fs.lstatSync(file,{bigint:true}))===stamp(before),'Windows custody source changed');return bounded.subarray(0,total);}finally{fs.closeSync(fd);}
}
function sourceFiles(){return OWN.map(relative=>{const file=path.join(ROOT,relative),bytes=sourceRead(file);return {path:file,sha256:hash(bytes),bytes};});}
function sourceUnchanged(rows){for(const row of rows)need(hash(sourceRead(row.path))===row.sha256,'Windows custody source changed');}
function invoke(mode,rows,request){
  need(process.platform==='win32'&&process.arch==='x64','Original Windows x64 producer required');
  const parent=rows.find(row=>row.path.endsWith('package-publication-windows-retirement.ps1')).bytes.toString('utf8');
  const start=parent.indexOf('using System;'),end=parent.indexOf("\n'@",start);need(start>=0&&end>start,'Windows native custody source unavailable');
  const program=rows.find(row=>row.path.endsWith('windows-build-output-custody.ps1')).bytes;
  const native={...request,mode,typeSource:Buffer.from(parent.slice(start,end)).toString('base64'),sourceFiles:rows.map(({path,sha256})=>({path,sha256})),requesterPid:process.pid,node:process.execPath};
  const bootstrap=String.raw`$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue';$v=[Console]::In.ReadToEnd()|ConvertFrom-Json;if(($v.PSObject.Properties.Name|Sort-Object)-join','-cne'code,request'){exit 1};$b=[Convert]::FromBase64String($v.code);if($b.Length-lt1-or$b.Length-gt65536){exit 1};[Console]::SetIn([IO.StringReader]::new($v.request));. ([ScriptBlock]::Create([Text.UTF8Encoding]::new($false,$true).GetString($b)))`;
  const env={SystemRoot:'C:\\Windows',WINDIR:'C:\\Windows',PATH:'C:\\Windows\\System32',PSModulePath:'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\Modules'};
  for(const key of ['TEMP','TMP'])if(process.env[key])env[key]=process.env[key];
  sourceUnchanged(rows);
  const child=spawnSync('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(bootstrap,'utf16le').toString('base64')],{cwd:ROOT,env,input:JSON.stringify({code:program.toString('base64'),request:JSON.stringify(native)}),encoding:'utf8',windowsHide:true,stdio:['pipe','pipe','pipe'],timeout:600000,maxBuffer:65536});
  sourceUnchanged(rows);
  need(!child.error&&!child.signal&&child.status===0&&!child.stderr,'Original Windows native asset custody unavailable; preserve output');
  const result=JSON.parse(child.stdout);closed(result,['kind','nativePid','owner','witnessSha256','sealSha256']);
  need(result.kind==='aglit-windows-build-custody-result-v1'&&result.nativePid===child.pid,'Windows native custody result differs');
  shape(result.owner,schema.$defs.owner);
  need(result.owner.pid===process.pid&&/^[0-9]+$/.test(result.owner.birth)&&/^S-1-/.test(result.owner.sid)&&result.owner.image.toLowerCase()===process.execPath.toLowerCase(),'Original Windows producer occurrence differs');
  return result;
}
function begin({capsule,record,originalOperation}){
  need(record.platform==='win'&&record.state==='building'&&record.owner.pid===process.pid&&record.owner.platform==='win32'&&['desktop-app','host-app'].includes(record.packageName),'Original Windows build required');
  files.directory(capsule,true);files.unchanged(path.join(capsule,'original-operation.json'),originalOperation);
  const rows=sourceFiles(),result=invoke('preflight',rows,{capsule,expectedOwner:null,origin:null,controls:[{path:path.join(capsule,'original-operation.json'),sha256:originalOperation.sha256}],built:null,operationSha256:null,builtReceiptSha256:null});
  need(result.witnessSha256===null&&result.sealSha256===null,'Windows preflight cannot seal output');
  const origin={kind:'aglit-original-windows-build-origin-v1',version:1,operationId:record.id,originalOperationSha256:originalOperation.sha256,sourceRoot:record.sourceRoot,source:record.source,packageName:record.packageName,marketingVersion:record.marketingVersion,plannedOutputs:record.plannedOutputs,owner:result.owner,sourceFiles:rows.map(({path,sha256})=>({path,sha256})),sourceRetirementAuthorized:false,nativeDescendantClosureVerified:false};
  files.unchanged(path.join(capsule,'original-operation.json'),originalOperation);
  const originPath=path.join(capsule,'windows-output-origin.json');files.exclusive(originPath,json(origin));
  const token=Object.freeze({});tokens.set(token,{capsule,record,rows,origin,originFile:files.read(originPath),originalOperation});return token;
}
async function seal(token,{record,operation,builtBytes}){
  const context=tokens.get(token);need(context,'Original in-process Windows producer token required');tokens.delete(token);
  const {capsule,rows,origin,originFile,originalOperation}=context;
  need(record.id===origin.operationId&&record.platform==='win'&&record.state==='built'&&record.finishedAt&&record.nativeDescendantClosureVerified===false&&record.source===origin.source&&record.sourceRoot===origin.sourceRoot&&record.packageName===origin.packageName,'Terminal original Windows producer required');
  const built=JSON.parse(builtBytes);need(built.platform==='win'&&built.source===origin.source&&built.version===origin.marketingVersion&&built.directory===origin.plannedOutputs.outputDirectory&&JSON.stringify(built.assets.map(row=>row.name))===JSON.stringify(assetNames(built.version,'win',origin.packageName)),'Windows original asset receipt differs');
  need(built.assets.every(row=>row.size>0&&row.size<=2147483648),'Windows native witness asset bound reached; preserve original outputs');
  const controls=[['original-operation.json',originalOperation],['windows-output-origin.json',originFile],['operation.json',operation],['built-package-receipt.json',files.read(path.join(capsule,'built-package-receipt.json'))]];
  need(controls.at(-1)[1]?.bytes.equals(builtBytes),'Original Windows built receipt changed');
  const unchanged=()=>{sourceUnchanged(rows);for(const[name,value]of controls)files.unchanged(path.join(capsule,name),value);};
  const held=await files.holdAssets(built.directory,built.assets.map(row=>row.name),2147483648);
  try{
    need(JSON.stringify(held.assets)===JSON.stringify(built.assets),'Original Windows asset bytes differ');unchanged();
    const result=invoke('seal',rows,{capsule,expectedOwner:origin.owner,origin:{sha256:originFile.sha256},controls:controls.map(([name,value])=>({path:path.join(capsule,name),sha256:value.sha256})),built,operationSha256:operation.sha256,builtReceiptSha256:hash(builtBytes)});
    unchanged();held.assertUnchanged();
    for(const[name,key]of [['windows-output-witness.json','witnessSha256'],['windows-output-seal.json','sealSha256']])need(files.read(path.join(capsule,name))?.sha256===result[key]&&/^[a-f0-9]{64}$/.test(result[key]),'Windows native witness readback unavailable');
    const witness=shape(JSON.parse(files.read(path.join(capsule,'windows-output-witness.json')).bytes),schema);
    need(witness.kind===schema.properties.kind.const&&witness.scope===schema.properties.scope.const&&witness.sourceRetirementAuthorized===false&&witness.nativeDescendantClosureVerified===false,'Windows witness scope differs');
    return {disposition:'witnessed',sourceRetirementAuthorized:false,nativeDescendantClosureVerified:false};
  }finally{held.close();}
}
module.exports={begin,seal};
