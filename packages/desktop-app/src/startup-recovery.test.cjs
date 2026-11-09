const {test}=require('node:test');const assert=require('node:assert/strict');const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');const {transformSync}=require('esbuild');
const code=transformSync(fs.readFileSync(path.join(__dirname,'startup-recovery.ts'),'utf8'),{loader:'ts',format:'cjs',define:{'import.meta.hot':'hot'}}).code;
test('independent recovery retries after HMR and releases its listener on disposal',()=>{
 const listeners=new Map();let dispose,retries=0;
 const hot={on:(name,fn)=>listeners.set(name,fn),off:(name,fn)=>{if(listeners.get(name)===fn)listeners.delete(name);},dispose:fn=>{dispose=fn;}};
 vm.runInNewContext(code,{hot,window:{__AGLIT_RETRY_FAILED_STARTUP__:()=>retries++}});
 listeners.get('vite:afterUpdate')();assert.equal(retries,1);dispose();assert.equal(listeners.size,0);
});
test('production and startup before the recovery callback exists remain safe',()=>{
 vm.runInNewContext(code,{hot:undefined,window:{}});let update;
 vm.runInNewContext(code,{hot:{on:(_name,fn)=>{update=fn;},dispose:()=>{}},window:{}});assert.doesNotThrow(()=>update());
});
