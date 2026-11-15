'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
test('prepared launch waits for the selected native entry before releasing supervisor',async()=>{
 const source=fs.readFileSync(path.join(__dirname,'start-private-dev-runtime.cjs'),'utf8');
 const start=source.indexOf(' void (async()=>{'),end=source.indexOf('\n} else {',start);
 assert.ok(start>0&&end>start);
 let reply;const messages=[],processState={};
 const context={require:()=>({control:()=>new Promise(resolve=>{reply=resolve})}),path,profileRoot:'/original',entry:'/prepared/main.js',Date,Promise,Number,Error,setTimeout,
  console:{log:text=>messages.push(text),error:text=>messages.push(text)},process:processState};
 vm.createContext(context);vm.runInContext(source.slice(start,end),context);
 assert.deepEqual(messages,[],'launch request is not native readiness');
 reply({supported:true,sourceEntry:'/prepared/main.js',pid:456});
 await new Promise(resolve=>setImmediate(resolve));
 assert.deepEqual(messages,['[dev] Prepared original profile ready PID 456']);
 assert.equal(processState.exitCode,undefined);
});

test('prepared launch retains the selected generation dependency closure',()=>{
 const source=fs.readFileSync(path.join(__dirname,'start-private-dev-runtime.cjs'),'utf8');
 const start=source.indexOf('  const child=nativeSelection.withNativeSelection'),end=source.indexOf('\n  child.once',start);
 assert.ok(start>0&&end>start);
 let options;const originalEnvironment={AGLIT_DEV_RUNTIME_ROOT_BASE:'/retired/runtime'};
 const context={nativeSelection:{withNativeSelection:(_root,fn)=>fn(),assertReceipt:()=>{}},profileRoot:'/profile',receipt:{executable:'/native',ports:[58817]},
  spawn:(_command,_args,value)=>{options=value;return{}},process:{execPath:'/node',env:originalEnvironment},path,__dirname:'/source/scripts/dev',root:'/source',entry:'/profile/watched-generations/candidate/desktop-app/electron/main.js',output:1};
 vm.createContext(context);vm.runInContext(source.slice(start,end),context);
 assert.equal(options.env.AGLIT_DEV_RUNTIME_ROOT_BASE,'/profile/watched-generations/candidate/runtime-emulation');
 assert.equal(originalEnvironment.AGLIT_DEV_RUNTIME_ROOT_BASE,'/retired/runtime');
});

