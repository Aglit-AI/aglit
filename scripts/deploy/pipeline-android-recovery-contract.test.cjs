'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),Module=require('node:module');
const ts=require('typescript'),modules=new Map();
function load(file){
 file=path.resolve(file);if(modules.has(file))return modules.get(file).exports;
 const m=new Module(file,module);m.filename=file;m.paths=Module._nodeModulePaths(path.dirname(file));modules.set(file,m);
 const original=m.require.bind(m);m.require=name=>name==='./pipeline-contract'?load(path.join(path.dirname(file),'pipeline-contract.ts')):original(name);
 m._compile(ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,file);return m.exports;
}
const {parseReconciliation,reconciliationOutcome}=load(path.join(__dirname,'../../packages/public-api/src/worker/pipeline-recovery.ts'));
test('Android empty stopped preparation can release ownership but never certify store publication',()=>{
 const job={id:'11111111-1111-4111-8111-111111111111',action:'resource-release',resourceId:'google-play',sha:'a'.repeat(40),updatedAt:Date.now(),state:'uncertain',deviceIds:[]};
 const observation={targetJobId:job.id,expectedUpdatedAt:job.updatedAt,checkedAt:Date.now(),runnerState:'idle',devices:[],resource:{resourceId:'google-play',sha:job.sha,preparationState:'source-only',publicationState:'unknown'}};
 const parse=v=>parseReconciliation(v,job,[]);
 assert.equal(reconciliationOutcome(job,parse(observation),[]),'failed');
 for(const preparationState of ['present','unknown'])assert.equal(reconciliationOutcome(job,parse({...observation,resource:{...observation.resource,preparationState}}),[]),'unknown');
 assert.equal(reconciliationOutcome(job,parse({...observation,runnerState:'active'}),[]),'active');
 assert.equal(reconciliationOutcome(job,parse({...observation,runnerState:'unknown'}),[]),'unknown');
 for(const resource of [{...observation.resource,publicationState:'succeeded'},{...observation.resource,storeState:'absent'},{...observation.resource,preparationState:'unsigned'},{...observation.resource,externalCompletion:{}},{...observation.resource,retainedPreparation:{}}])assert.throws(()=>parse({...observation,resource}));
 assert.throws(()=>parse({...observation,expectedUpdatedAt:job.updatedAt+1}));assert.throws(()=>parse({...observation,resource:{...observation.resource,sha:'b'.repeat(40)}}));
});
