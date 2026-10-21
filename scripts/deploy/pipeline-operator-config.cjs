'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const receipts=require('./package-receipt-files.cjs');
function operatorConfigurationRoots({sourceRoot,packagePath,env=process.env}) {
 if(typeof sourceRoot!=='string'||!path.isAbsolute(sourceRoot)||typeof packagePath!=='string'||!/^packages\/[a-z0-9-]+$/.test(packagePath))throw Error('Exact pipeline configuration source required');
 const bound=env.AGLIT_PIPELINE_SOURCE_COMMIT!==undefined;
 let operatorRoot=sourceRoot;
 if(bound){
  if(!/^[a-f0-9]{40}$/.test(env.AGLIT_PIPELINE_SOURCE_COMMIT||''))throw Error('Admitted pipeline source required');
  const configFile=env.AGLIT_PIPELINE_RUNNER_CONFIG||path.join(os.homedir(),'.aglit-ai/pipeline/config.json');
  const saved=receipts.read(configFile);
  if(!saved)throw Error('Original private pipeline operator configuration unavailable');
  let config;try{config=JSON.parse(saved.bytes);}catch{throw Error('Original private pipeline operator configuration invalid');}
  const configuredOperator=config.operatorConfigRoot??config.repo;
  if(typeof configuredOperator!=='string'||!path.isAbsolute(configuredOperator)||typeof env.AGLIT_DEPLOY_CONFIG_ROOT!=='string'||!path.isAbsolute(env.AGLIT_DEPLOY_CONFIG_ROOT))throw Error('Bound pipeline operator configuration root required');
  operatorRoot=fs.realpathSync(configuredOperator);
  if(fs.realpathSync(env.AGLIT_DEPLOY_CONFIG_ROOT)!==operatorRoot)throw Error('Pipeline operator configuration root differs from original machine binding');
  receipts.directory(operatorRoot);receipts.unchanged(configFile,saved);
 }else if(env.AGLIT_DEPLOY_CONFIG_ROOT){
  // Existing explicit CLI configuration continues to select operator files.
  operatorRoot=env.AGLIT_DEPLOY_CONFIG_ROOT;
  if(!path.isAbsolute(operatorRoot)||!fs.statSync(operatorRoot).isDirectory())throw Error('Absolute operator configuration directory required');
 }
 return Object.freeze({operatorRoot,operatorPackageRoot:path.join(operatorRoot,packagePath),bound});
}
function readOperatorFile(file,{bound=false,maximumBytes=262144,optional=true}={}) {
 if(!Number.isSafeInteger(maximumBytes)||maximumBytes<1||maximumBytes>1048576)throw Error('Bounded operator configuration read required');
 let before;
 try{if(bound)receipts.canonical(file);before=fs.lstatSync(file,{bigint:true});}
 catch(error){if(optional&&error.code==='ENOENT')return null;throw Error('Operator configuration unavailable; credential contents withheld');}
 if(!bound){if(before.size>BigInt(maximumBytes))throw Error('Operator configuration exceeds byte bound');return fs.readFileSync(file);}
 if(!before.isFile()||before.isSymbolicLink()||before.nlink!==1n||before.size>BigInt(maximumBytes)||typeof process.getuid==='function'&&before.uid!==BigInt(process.getuid())||process.platform!=='win32'&&(before.mode&0o077n))throw Error('Private original operator configuration custody unavailable');
 const stamp=s=>[s.dev,s.ino,s.uid,s.mode,s.nlink,s.size,s.mtimeNs,s.ctimeNs].map(String).join(':');
 const fd=fs.openSync(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));
 try{
  if(stamp(fs.fstatSync(fd,{bigint:true}))!==stamp(before))throw Error('Operator configuration changed');
  const bytes=process.platform==='win32'?require('./pipeline-windows-private.cjs').heldPrivateBytes(file,maximumBytes):fs.readFileSync(fd);
  if(bytes.length>maximumBytes||BigInt(bytes.length)!==before.size||stamp(fs.fstatSync(fd,{bigint:true}))!==stamp(before)||stamp(fs.lstatSync(file,{bigint:true}))!==stamp(before))throw Error('Operator configuration changed');
  return bytes;
 }catch{throw Error('Operator configuration unavailable; credential contents withheld');}finally{fs.closeSync(fd);}
}
module.exports={operatorConfigurationRoots,readOperatorFile};
