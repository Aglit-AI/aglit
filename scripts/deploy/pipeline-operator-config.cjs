'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const receipts=require('./package-receipt-files.cjs');
const {createRequire}=require('node:module');
function legacyMobileOperatorRoot(sourceRoot,env) {
 const source=env.AGLIT_PACKAGE_CD_SOURCE_COMMIT;
 if(!/^[a-f0-9]{40}$/.test(source||'')||!path.isAbsolute(env.AGLIT_PACKAGE_CD_STATE_DIRECTORY||''))throw Error('Admitted mobile package source required');
 const legacyFile=path.join(os.homedir(),'.aglit-ai/package-cd/config.json');
 const operatorFile=path.join(os.homedir(),'.aglit-ai/pipeline/config.json');
 const legacySaved=receipts.read(legacyFile),operatorSaved=receipts.read(operatorFile);
 if(!legacySaved||!operatorSaved)throw Error('Original mobile operator configuration unavailable');
 const legacy=JSON.parse(legacySaved.bytes),operator=JSON.parse(operatorSaved.bytes);
 if(typeof legacy.stateDirectory!=='string'||!path.isAbsolute(legacy.stateDirectory)||
    fs.realpathSync(legacy.stateDirectory)!==fs.realpathSync(env.AGLIT_PACKAGE_CD_STATE_DIRECTORY)||
    !Array.isArray(legacy.targets)||!legacy.targets.some(target=>target.package==='packages/mobile-app'&&target.platform===process.platform))throw Error('Original mobile package runner binding required');
 const configured=operator.operatorConfigRoot??operator.repo;
 if(typeof configured!=='string'||!path.isAbsolute(configured))throw Error('Original mobile operator root required');
 const root=fs.realpathSync(configured);
 receipts.directory(root);
 // A Package CD checkout and the operator store must belong to the same
 // original Git repository. Configuration selects files, never executable code.
 const git=(directory,args)=>require('node:child_process').execFileSync('git',['--no-optional-locks','-C',directory,...args],{
  encoding:'utf8',timeout:10000,maxBuffer:65536,stdio:['ignore','pipe','pipe'],
  env:{...process.env,GIT_NO_REPLACE_OBJECTS:'1',GIT_NO_LAZY_FETCH:'1',GIT_TERMINAL_PROMPT:'0',GIT_OPTIONAL_LOCKS:'0'},
 }).trim();
 if(fs.realpathSync(sourceRoot)!==sourceRoot||git(sourceRoot,['rev-parse','HEAD'])!==source||
    fs.realpathSync(git(sourceRoot,['rev-parse','--path-format=absolute','--git-common-dir']))!==
    fs.realpathSync(git(root,['rev-parse','--path-format=absolute','--git-common-dir'])))throw Error('Original mobile source/operator repository binding required');
 receipts.unchanged(legacyFile,legacySaved);receipts.unchanged(operatorFile,operatorSaved);
 return root;
}
function publicNativeConfigurationRoot(sourceRoot,packagePath,env){
 if(env.AGLIT_GITHUB_RELEASE!=='1'||packagePath!=='packages/desktop-app')return null;
 const platform=process.platform==='darwin'?'mac':process.platform==='win32'?'win':null;
 const metadata=env.AGLIT_PACKAGE_BUILD_RESERVATION;
 if(!platform||typeof metadata!=='string'||metadata.length>16384)throw Error('Active public native build reservation required');
 let reservation;try{reservation=JSON.parse(metadata);}catch{throw Error('Invalid public native build reservation');}
 const selected=createRequire(path.join(sourceRoot,'scripts/deploy/pipeline-operator-config.cjs'))('./package-build-receipt.cjs').assertBuildReservation(reservation,'desktop-app',platform,sourceRoot,env.AGLIT_PIPELINE_SOURCE_COMMIT,env.AGLIT_PIPELINE_RESOURCE_JOB_ID);
 const root=path.join(selected.outputs.workspace,'public-config');
 if(env.AGLIT_DEPLOY_CONFIG_ROOT!==root)throw Error('Public native configuration differs from reserved build');
 receipts.directory(root,true);
 const file=path.join(root,'.env.production'),saved=receipts.read(file);
 if(JSON.stringify(fs.readdirSync(root))!==JSON.stringify(['.env.production'])||!saved||saved.bytes.toString('utf8')!=='NODE_ENV=production\nVITE_PUBLIC_API_BASE_URL=https://console.aglit.ai/api\n')throw Error('Exact public native configuration required');
 receipts.unchanged(file,saved);return root;
}
function operatorConfigurationRoots({sourceRoot,packagePath,env=process.env}) {
 if(typeof sourceRoot!=='string'||!path.isAbsolute(sourceRoot)||typeof packagePath!=='string'||!/^packages\/[a-z0-9-]+$/.test(packagePath))throw Error('Exact pipeline configuration source required');
 const bound=env.AGLIT_PIPELINE_SOURCE_COMMIT!==undefined;
 let operatorRoot=sourceRoot;
 if(bound){
  if(!/^[a-f0-9]{40}$/.test(env.AGLIT_PIPELINE_SOURCE_COMMIT||''))throw Error('Admitted pipeline source required');
  const publicRoot=publicNativeConfigurationRoot(sourceRoot,packagePath,env);
  if(publicRoot)return Object.freeze({operatorRoot:publicRoot,operatorPackageRoot:path.join(publicRoot,packagePath),bound:true});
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
 }else if(packagePath==='packages/mobile-app'&&env.AGLIT_PACKAGE_CD_SOURCE_COMMIT!==undefined){
  // Legacy Package CD also runs credential-free source checkouts. Reuse its
  // original machine's configured operator store instead of requiring copies.
  operatorRoot=legacyMobileOperatorRoot(sourceRoot,env);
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
