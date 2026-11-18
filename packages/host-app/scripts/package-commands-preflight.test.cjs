'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
function fixture(stale){
 const file=path.join(__dirname,'package-commands.cjs'),entry="\nvoid main().catch(error=>{console.error(error.message);process.exitCode=1;});";
 const source=fs.readFileSync(file,'utf8');assert(source.includes(entry),'original CLI entry must remain recognizable');
 const events=[],environment={AGLIT_PACKAGE_CD_NATIVE_BUILD_INPUT:'/private/native-input.json',AGLIT_PACKAGE_CD_STATE_DIRECTORY:'/private/native-state'};
 const admission={identity:'a'.repeat(64),environment:{},async verify(){events.push('native-verify');},async close(){events.push('native-close');}};
 const native={async admit(){events.push('admit');return admission;},buildEnvironment(value){return {...value};},async dependencies(){events.push('dependencies');return {environment:{...environment},verify(){events.push('tools-verify');},close(){events.push('tools-close');}};}};
 const module={exports:{}},process={platform:'darwin',arch:'arm64',env:{...environment}};
 const load=name=>{
  if(name==='node:path')return path;
  if(name==='node:child_process')return {execFileSync(){throw Error('Unexpected child process');}};
  if(name==='../../../scripts/deploy/package-release-version.cjs')return {};
  if(name==='../../../scripts/deploy/package-build-receipt.cjs')return {};
  if(name==='./cd-native-source.cjs')return {materializeNativeSource(){events.push('source');}};
  if(name==='./compile.cjs')return {managedViewerPolicyInputs(){events.push('policy');if(stale)throw Error('Managed viewer policy is stale; regenerate from authoritative schemas');return new Map();}};
  if(name==='./cd-native-inputs.cjs')return native;
  throw Error('Unexpected preparation dependency: '+name);
 };
 // Exercise the original preparation function, suppressing only the terminal CLI entry.
 vm.runInNewContext(source.replace(entry,'\nmodule.exports={prepareNativeBuild};'),{require:load,module,process,__dirname,console},{filename:file,timeout:1000});
 return {prepare:module.exports.prepareNativeBuild,events,process,environment};
}
test('stale Store policy stops before private admission and dependency or application output work',async()=>{
 const f=fixture(true);
 await assert.rejects(f.prepare('b'.repeat(40),true),/Managed viewer policy is stale/);
 assert.deepEqual(f.events,['source','policy']);
 assert.deepEqual(f.process.env,f.environment);
});
test('fresh Store policy is checked before normal native preparation and preserves cleanup',async()=>{
 const f=fixture(false),admitted=await f.prepare('b'.repeat(40),true);
 assert.equal(admitted.identity,'a'.repeat(64));
 assert.deepEqual(f.events.slice(0,4),['source','policy','admit','dependencies']);
 await admitted.verify();await admitted.close();
 assert(f.events.includes('tools-verify'));assert.deepEqual(f.events.slice(-2),['native-close','tools-close']);
});
test('ordinary native preparation retains its existing non-Store path',async()=>{
 const f=fixture(true),admitted=await f.prepare('b'.repeat(40),false);
 assert(!f.events.includes('policy'));assert(f.events.includes('dependencies'));await admitted.close();
});
