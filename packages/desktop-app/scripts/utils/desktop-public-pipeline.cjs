'use strict';
const path = require('node:path');

// Public installers can execute ordinary owner-authorized pipelines. The fixed
// employee migration readers belong to the source installation that owns their
// private configuration and credentials; shipping them embeds employee details.
// Private operator configuration is required only by jobs that consume it.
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
    function readPipelineNativeEnvironment(input){if(isOriginalRepository(input.repositoryUrl))unavailable();return {};}
    module.exports={readPipelineNativeEnvironment,createLegacyPipelineCustody,isOriginalRepository,originalControllerSourceDirectory,requiresPrivateSourceParent:true};
  `;
  // Capacity uses the existing private device configuration and host-key pin.
  // Its implementation contains no employee routes and must remain executable
  // before private controller source can be fetched and adopted.
  return new Map([
    [path.join(root,'legacy-pipeline-custody.cjs'),custody],
    [path.join(root,'legacy-pipeline-remote-evidence.cjs'),unavailable +
      'module.exports={createLegacyPipelineRemoteEvidenceReader:()=>({read:unavailable,readLog:unavailable})};'],
    [path.join(root,'original-windows-launch-context.cjs'),unavailable +
      'module.exports={inspectOriginalWindowsTaskContext:unavailable,captureOriginalWindowsTaskContext:unavailable,readOriginalWindowsTaskContext:unavailable,assertOriginalWindowsLimitedHost:unavailable};'],
    [path.join(root,'original-agle-launch-context.cjs'),unavailable +
      'module.exports={inspectOriginalAgleLaunchContext:unavailable,captureOriginalAgleLaunchContext:unavailable,readOriginalAgleLaunchContext:unavailable,readOriginalAgleLaunchContextPolicy:()=>null,bindOriginalAgleLaunchContextPolicy:unavailable};'],
  ]);
}
module.exports={publicPipelineModules};
