const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),esbuild=require('esbuild');
const file=path.join(__dirname,'customer-mac-factory-contract.ts'),moduleUnderTest={exports:{}};
vm.runInNewContext(esbuild.transformSync(fs.readFileSync(file,'utf8'),{loader:'ts',format:'cjs'}).code,{
 module:moduleUnderTest,exports:moduleUnderTest.exports,Buffer,
 require:name=>name.endsWith('.json')?require(path.resolve(__dirname,name)): {},
});
const {validateCustomerMacFactorySourceValue:check,parseFactoryJson}=moduleUnderTest.exports;
test('closed factory rules reject missing rule bodies, foreign fields and duplicate bindings',()=>{
 const schema={type:'object',additionalProperties:false,required:['identity'],properties:{identity:{anyOf:[{const:'original-a'},{const:'original-b'}]}}};
 assert.doesNotThrow(()=>check({identity:'original-a'},schema));
 assert.throws(()=>check({identity:'foreign'},schema));
 assert.throws(()=>check({identity:'original-a',extra:true},schema));
 assert.throws(()=>check({identity:'original-a'},{...schema,properties:{identity:undefined}}));
 assert.throws(()=>parseFactoryJson('{"identity":"original-a","identity":"foreign"}'));
});
