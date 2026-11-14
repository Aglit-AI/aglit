'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {createRequire}=require('node:module');
function fixture(environment='staging',options={}) {
 const file=path.resolve(__dirname,'../build-screen-capture-helper.js'),ownRequire=createRequire(file),module={exports:{}},calls=[];
 const id=require('../../shared/screen-control-identity.cjs').descriptor(environment).appId;
 vm.runInNewContext(fs.readFileSync(file,'utf8'),{module,__filename:file,__dirname:path.dirname(file),console,process:{platform:'darwin',argv:[],env:{AGLIT_DESKTOP_ENVIRONMENT:environment}},require(name){
  if(name==='fs')return {...fs,existsSync:()=>true};
  if(name==='child_process')return {spawnSync(command,args,spawnOptions){
   calls.push({command,args,spawnOptions});
   assert(!args.includes('--sign'),'verification must never sign');
   // The normal release PATH shim rejects --all-architectures and -R.
   if(command!=='/usr/bin/codesign')return {status:1,stderr:'Private Desktop signing failed; existing keychains preserved.'};
   if(args[0]==='--verify'){
    assert(args.includes('--strict'));assert(args.includes('--all-architectures'));
    assert.equal(args[args.indexOf('-R')+1],'=identifier "'+id+'" and anchor apple generic and certificate leaf[subject.OU] = "JXF6MR68Q8"');
    return options.verifyError?{error:new Error('inspection unavailable')}:{status:options.verifyStatus??0,stderr:options.verifyStatus?'CSSMERR_TP_NOT_TRUSTED':''};
   }
   assert.deepEqual(Array.from(args.slice(0,2)),['-dv','--verbose=4']);
   return {status:options.detailsStatus??0,stderr:'Identifier='+(options.identifier??id)+'\nTeamIdentifier='+(options.team??'JXF6MR68Q8')+'\n'+(options.adhoc?'Signature=adhoc\n':'')};
  }};
  if(name.endsWith('/macos-signing-native.cjs'))return {signMacCode(){throw Error('No signing in verification regression');}};
  return ownRequire(name);
 }},{filename:file});
 return {calls,check:()=>module.exports.hasExpectedSignature('/fixture/screen-capture-helper','Developer ID Application: Allen Wang (JXF6MR68Q8)')};
}
test('system verification stays independent of the release PATH signing shim in every environment',()=>{
 for(const environment of ['dev','staging','production']) {
  const value=fixture(environment);assert.equal(value.check(),true);
  assert.deepEqual(value.calls.map(call=>call.command),['/usr/bin/codesign','/usr/bin/codesign']);
  for(const call of value.calls){assert.equal(call.spawnOptions.timeout,15000);assert.equal(call.spawnOptions.killSignal,'SIGKILL');}
 }
});
test('system-tool routing preserves strict trust, exact environment ID and company rejection',()=>{
 for(const options of [{verifyStatus:1},{verifyError:true},{detailsStatus:1},{identifier:'ai.aglit.screen-control.dev'},{identifier:'ai.aglit.screen-control.staging.foreign'},{team:'J9P29FA5BX'},{adhoc:true}])assert.equal(fixture('staging',options).check(),false);
});
