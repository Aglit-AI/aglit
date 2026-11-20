'use strict';
// Display values come from the frozen backend config, never command success.
const {parsePipelineConfig,pipelineStages}=require('./pipeline-config.cjs');
function pipelineTargetMetadata({config,repositoryUrl,packagePath,sourceCommit}){
 const plan=parsePipelineConfig(config),result=[];
 if(typeof repositoryUrl==='string'&&repositoryUrl){
  const source={stageId:'source',label:'Repository',text:repositoryUrl};
  const github=/^(?:git@github\.com:|ssh:\/\/git@github\.com\/|https:\/\/github\.com\/)([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+?)(?:\.git)?$/i.exec(repositoryUrl);
  if(github&&/^[a-f0-9]{40}$/.test(sourceCommit||'')&&typeof packagePath==='string'&&
    (packagePath==='.'||/^[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/.test(packagePath))&&
    !packagePath.split('/').some(part=>part==='..')){
   source.url='https://github.com/'+github[1]+'/tree/'+sourceCommit+(packagePath==='.'?'':'/'+packagePath.split('/').map(encodeURIComponent).join('/'));
   source.text=github[1]+(packagePath==='.'?'':' · '+packagePath);
  }else try{const url=new URL(repositoryUrl);if(url.protocol==='https:'&&!url.username&&!url.password)source.url=url.href.replace(/\.git$/,'');}catch{}
  result.push(source);
 }
 function visit(entries,scope=''){
  for(const stage of entries){
   if(stage.parallel){for(const [branch,children]of Object.entries(stage.parallel))visit(children,scope?scope+'/'+branch:branch);continue;}
   const stageId=(scope?scope+'/':'')+stage.id;
   if(stage.url||stage.text)result.push({stageId,label:stage.name??stage.id,text:stage.text??stage.url,...(stage.url?{url:stage.url}:{})});
   for(const item of stage.metadata??[])result.push({stageId,label:item.label,text:item.text??item.url,...(item.url?{url:item.url}:{})});
  }
 }
 visit(pipelineStages(plan));
 return result;
}
module.exports={pipelineTargetMetadata};
