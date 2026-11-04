'use strict';
// Continue the complete committed production plan using an authenticated builder import.
const fs=require('node:fs'),path=require('node:path'),{execFileSync}=require('node:child_process');
const cd=require('../../packages/pipeline-app/scripts/package-cd.cjs'),handoff=require('./public-api-artifact-handoff.cjs');
async function publishBuilt(args){
 const values={};let importOnly=false;
 for(let i=0;i<args.length;i++){const key=args[i];if(key==='--import-only'){if(importOnly)throw Error('Duplicate import-only flag');importOnly=true;continue;}const value=args[++i];if(!['--config','--target','--source','--builder-run','--builder'].includes(key)||Object.hasOwn(values,key)||typeof value!=='string'||value.startsWith('--'))throw Error('Closed PublicAPI artifact publication arguments required');values[key]=value;}
 const builder=handoff.builderSelector(values['--builder']);
 if(Object.keys(values).length!==(values['--builder']===undefined?4:5)||!path.isAbsolute(values['--config'])||!/^[a-z0-9][a-z0-9-]{0,63}$/.test(values['--target'])||!/^[a-f0-9]{40}$/.test(values['--source'])||!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(values['--builder-run']))throw Error('One exact configured PublicAPI target, source and original builder run required');
 const config=cd.configAt(values['--config']),target=config.targets.find(v=>v.id===values['--target']),source=values['--source'];
 if(target?.package!=='packages/public-api'||execFileSync('git',['rev-parse','HEAD'],{cwd:target.directory,encoding:'utf8',timeout:10000}).trim()!==source)throw Error('Exact PublicAPI source checkout required');
 cd.applyPackagePipeline(target,target.directory,source,config);if(target.pipelinePlan?.file!=='packages/public-api/.aglit/pipelines.yaml')throw Error('Complete committed PublicAPI plan required');
 const stateFile=path.join(config.stateDirectory,target.id+'.json');
 if(fs.existsSync(stateFile)){
  const state=JSON.parse(fs.readFileSync(stateFile));if(state.phase==='ready'){
   const attempt=state.execution?.attempts.filter(v=>v.stepId==='build').at(-1),proof=attempt&&handoff.importedReceipt(config.stateDirectory,attempt.id);
   if(state.sha!==source||attempt?.executionKind!=='artifact-import'||attempt.status!=='succeeded'||proof?.value.provenance.builderRunId!==values['--builder-run']||(proof?.value.provenance.builder??'brian')!==builder||state.publicApiArtifactImport?.sha256!==proof.sha256)throw Error('Original completed import required to resume publication');
   if(importOnly)return{kind:'aglit-public-api-import-publication-v1',status:'imported',sourceCommit:source,stateFile,provenance:attempt.artifactImport};
  }
 }
 fs.mkdirSync(config.stateDirectory,{recursive:true,mode:0o700});let started=false;
 await cd.release(config,target,false,()=>importOnly&&started,{sourceCommit:source,onCommand:()=>{started=true;},publicApiArtifactImport:{builderRunId:values['--builder-run'],...(builder!=='brian'?{builder}:{})}});
 const state=JSON.parse(fs.readFileSync(stateFile)),attempt=state.execution?.attempts.filter(v=>v.stepId==='build').at(-1);
 if(attempt?.executionKind!=='artifact-import'||attempt.status!=='succeeded'||state.publicApiArtifactImport===undefined||(attempt.artifactImport?.builder??'brian')!==builder)throw Error('No verified original artifact import completed; inspect normal state');
 if(importOnly&&state.phase!=='ready'||!importOnly&&state.phase!=='idle')throw Error('PublicAPI plan did not complete its requested boundary; inspect normal state');
 return{kind:'aglit-public-api-import-publication-v1',status:importOnly?'imported':'published',sourceCommit:source,stateFile,provenance:attempt.artifactImport};
}
if(require.main===module)publishBuilt(process.argv.slice(2)).then(v=>console.log(JSON.stringify(v))).catch(e=>{console.error(e.message);process.exitCode=1;});
module.exports={publishBuilt};
