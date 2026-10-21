'use strict';
// Stage the same immutable ARM64 input used by the customer guest archive.
// The original dependency is held unchanged; projection precedes ASAR/signing.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {createRequire}=require('node:module');
const native=require('../../../../scripts/deploy/customer-mac-native-guest.cjs');
const {copyNativeBuildInput}=require('./native-build-input-copy.cjs');
function prepare(desktop){
 if(process.platform!=='darwin'||process.arch!=='arm64')throw Error('Native ARM64 dependency staging required');
 const own=createRequire(path.join(desktop,'package.json')),repo=path.resolve(desktop,'../..');
 let input;try{input=path.dirname(fs.realpathSync(own.resolve('fsevents/package.json')));}catch{input=path.join(repo,'node_modules/.pnpm/fsevents@2.3.3/node_modules/fsevents');}
 if(!input.startsWith(repo+path.sep)||fs.realpathSync(input)!==input)throw Error('Task-local frozen fsevents required');
 native.directory(input);
 const metadata=native.held(path.join(input,'package.json'),65536);
 try{const value=JSON.parse(metadata.bytes);if(value.name!=='fsevents'||value.version!=='2.3.3')throw Error('Frozen fsevents version required');metadata.assertCurrent();}finally{metadata.close();}
 const original=native.held(path.join(input,'fsevents.node'),262144);
 let staged;
 const close=()=>{original.close();staged?.close();};
 try{
  const sha=b=>crypto.createHash('sha256').update(b).digest('hex');
  if(original.bytes.length!==163626||sha(original.bytes)!=='40f2f51199e4f5fc46fa6b985fb3461bb63e6cd86c62bfa9bcee45ed4438d5fb')throw Error('Exact public universal fsevents required');
  const arm=original.bytes.subarray(98304);
  if(arm.length!==65322||sha(arm)!=='60ecfd7939025ecf4228a83ffa27d9fc671469a8749075cf0fad10f276ffb651')throw Error('Exact public ARM64 fsevents required');
  const cache=path.join(desktop,'.cache');if(!fs.existsSync(cache))fs.mkdirSync(cache,{mode:0o700});native.directory(cache);
  const stage=fs.mkdtempSync(path.join(cache,'public-fsevents-arm64-'));native.directory(stage);
  const from=path.join(stage,'fsevents');if(!copyNativeBuildInput(input,from,'package'))throw Error('Native fsevents clone required');
  const output=path.join(from,'fsevents.node'),thin=path.join(stage,'fsevents-arm64.node');
  native.command('/usr/bin/lipo',['-thin','arm64',output,'-output',thin]);
  const held=native.held(thin,262144);try{if(!held.bytes.equals(arm))throw Error('Native ARM64 projection changed');held.assertCurrent();}finally{held.close();}
  original.assertCurrent();fs.renameSync(thin,output);staged=native.held(output,262144);
  const verify=()=>{original.assertCurrent();staged.assertCurrent();};verify();
  process.once('exit',close);
  return{mapping:{from,to:'node_modules/fsevents',filter:['**/*']},verify,verifyCopied(resources,asar){
   verify();const file=path.join(resources,'app.asar'),name='node_modules/fsevents/fsevents.node';
   if(asar.statFile(file,name).size!==arm.length)throw Error('ARM64 fsevents ASAR entry required');
   const actual=native.held(path.join(resources,'app.asar.unpacked',name),262144);
   try{if(!actual.bytes.equals(arm))throw Error('Actual packaged ARM64 fsevents required');actual.assertCurrent();}finally{actual.close();}
   verify();
  }};
 }catch(error){close();throw error;}
}
module.exports={prepare};
