'use strict';
const path = require('node:path');

// Public installers can execute ordinary owner-authorized pipelines. The fixed
// employee migration readers belong to the source installation that owns their
// private configuration and credentials; shipping them embeds employee details.
// Keep original-repository admission denied until that source owner hands off.
function publicPipelineModules(packageDir) {
  if (process.env.AGLIT_GITHUB_RELEASE !== '1') return new Map();
  const root = path.resolve(packageDir, '../pipeline-app/src');
  const unavailable = "function unavailable(){throw Error('Original employee pipeline handoff is unavailable in a public installer');}\n";
  const custody = unavailable + `
    const {repositoryIdentity}=require('./device-pipeline-repository.cjs');
    function isOriginalRepository(url){try{return repositoryIdentity(url)==='github.com/aglit-ai/monorepo';}catch{return false;}}
    function createLegacyPipelineCustody(){
      return {
        policy:async pipeline=>isOriginalRepository(pipeline.repositoryUrl)
          ? {allowed:false,reason:'Waiting for the original source-owned pipeline handoff'} : {allowed:true},
        nativeEnvironment:async input=>{if(isOriginalRepository(input.repositoryUrl))unavailable();return {};},
        prepareAdoption:unavailable,commitAdoption:unavailable,restoreAdoption:unavailable,
        close(){},inspect:()=>({handoffHeld:false,certified:false})
      };
    }
    const {originalControllerSourceDirectory}=require('./pipeline-controller-source-owner.cjs');
    module.exports={createLegacyPipelineCustody,isOriginalRepository,originalControllerSourceDirectory,requiresPrivateSourceParent:true};
  `;
  const capacity = unavailable + `
    function inspect(config){
      if(process.platform==='darwin'&&config.devices?.['6274c588cc041450']?.transport==='local')unavailable();
      return null;
    }
    function watch(config,onPressure,minimum){
      if(typeof onPressure!=='function'||!Number.isSafeInteger(minimum)||minimum<10000000000)
        throw Error('Bounded original-host reserve and pressure handler required');
      inspect(config);return Object.assign(()=>Promise.resolve(),{ready:Promise.resolve()});
    }
    module.exports={inspect,watch};
  `;
  return new Map([
    [path.join(root,'legacy-pipeline-custody.cjs'),custody],
    [path.resolve(packageDir,'../../scripts/deploy/pipeline-original-host-capacity.cjs'),capacity],
    [path.join(root,'legacy-pipeline-remote-evidence.cjs'),unavailable +
      'module.exports={createLegacyPipelineRemoteEvidenceReader:()=>({read:unavailable,readLog:unavailable})};'],
    [path.join(root,'original-windows-launch-context.cjs'),unavailable +
      'module.exports={inspectOriginalWindowsTaskContext:unavailable,captureOriginalWindowsTaskContext:unavailable,readOriginalWindowsTaskContext:unavailable,assertOriginalWindowsLimitedHost:unavailable};'],
    [path.join(root,'original-agle-launch-context.cjs'),unavailable +
      'module.exports={inspectOriginalAgleLaunchContext:unavailable,captureOriginalAgleLaunchContext:unavailable,readOriginalAgleLaunchContext:unavailable,readOriginalAgleLaunchContextPolicy:()=>null,bindOriginalAgleLaunchContextPolicy:unavailable};'],
  ]);
}
module.exports={publicPipelineModules};
