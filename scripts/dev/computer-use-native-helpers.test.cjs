'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {createRequire}=require('node:module');
const filename=path.join(__dirname,'computer-use-native-helpers.cjs'),local=createRequire(filename);
const helper='/fixture/screen-capture-helper.app/Contents/MacOS/screen-capture-helper';
function load({metadata={},signature=true,canonical=true,authenticate=true}={}){
 const fixture={exports:{}},calls=[];
 const identity=local('../../packages/desktop-app/shared/screen-control-identity.cjs').descriptor('dev');
 const info={CFBundleIdentifier:identity.appId,CFBundleName:identity.productName,CFBundleDisplayName:identity.productName,
  AglitScreenControlEnvironment:'dev',CFBundleExecutable:'screen-capture-helper',...metadata};
 vm.runInNewContext(fs.readFileSync(filename,'utf8'),{module:fixture,exports:fixture.exports,process,Buffer,__dirname,require(name){
  if(name==='node:fs')return {realpathSync:value=>canonical?value:'/other/helper',statSync:()=>({isFile:()=>true}),readFileSync:()=>Buffer.from(authenticate?'--authenticate-owner':'old-helper')};
  if(name==='node:child_process')return {execFileSync(command,args){
   calls.push({command,args});
   if(command==='/usr/bin/codesign'){
    assert.ok(args.includes('--strict'));assert.ok(args.includes('--all-architectures'));
    const requirement=args[args.indexOf('-R')+1];
    assert.ok(requirement.includes('identifier "ai.aglit.screen-control.dev"'));
    assert.ok(requirement.includes('anchor apple generic'));assert.ok(requirement.includes('"JXF6MR68Q8"'));
    if(!signature)throw Error('Signature rejected');return Buffer.alloc(0);
   }
   assert.equal(command,'/usr/bin/plutil');return info[args[1]]+'\n';
  }};
  return local(name);
 }});
 return {...fixture.exports,calls};
}
test('strict company Dev helper identity is accepted without running native input',()=>{
 for(const candidate of [helper,'/fixture/Aglit Screen Control (Dev).app/Contents/MacOS/screen-capture-helper']){
  const fixture=load();assert.equal(fixture.inspectScreenCaptureHelper(candidate),candidate);
  assert.equal(fixture.calls[0].command,'/usr/bin/codesign');
 }
 for(const name of ['Aglit Screen Control','Aglit Screen Control (Staging)','Unrelated']){
  const fixture=load();
  assert.throws(()=>fixture.inspectScreenCaptureHelper('/fixture/'+name+'.app/Contents/MacOS/screen-capture-helper'),/canonical/);
  assert.equal(fixture.calls.length,0);
 }
});
test('legacy, foreign environment, wrong metadata, unsigned and noncanonical helpers fail closed',()=>{
 for(const options of [{signature:false},{canonical:false},{authenticate:false},
  {metadata:{CFBundleIdentifier:'ai.aglit.desktop.screen-capture-helper'}},
  {metadata:{AglitScreenControlEnvironment:'staging'}},{metadata:{CFBundleName:'Aglit Screen Control'}},
  {metadata:{CFBundleExecutable:'other'}}])
  assert.throws(()=>load(options).inspectScreenCaptureHelper(helper));
});
test('source preparation verifies the Codex helper once at final native preparation',()=>{
 const calls=[],inspect=(bundle,options)=>calls.push({bundle,options});
 const fixture={exports:{}};
 vm.runInNewContext(fs.readFileSync(filename,'utf8'),{module:fixture,process:{platform:'linux'},require:name=>name.includes('codex-computer-use-bundle')?{inspect}:local(name)});
 const source=fs.readFileSync(path.join(__dirname,'run-computer-use.cjs'),'utf8'),start=source.indexOf('if (values.helper)'),end=source.indexOf('\nselectionOwner.assertCurrent();',start);
 assert.ok(start>0&&end>start);
 const env={AGLIT_SCK_HELPER_PATH:'/original/screen-control'};
 vm.runInNewContext(source.slice(start,end),{env,values:{helper:'/original/Codex Computer Use.app'},path,fs,sourceRoot:'/source',dist:'/prepared',require:name=>name.includes('codex-computer-use-bundle')?{inspect}:fixture.exports});
 assert.equal(calls.length,1);assert.equal(calls[0].bundle,env.AGLIT_DEV_CODEX_COMPUTER_USE_BUNDLE);assert.equal(calls[0].options.signatureTimeoutMs,120000);
 assert.equal(env.AGLIT_SCK_HELPER_PATH,'/original/screen-control');
});
