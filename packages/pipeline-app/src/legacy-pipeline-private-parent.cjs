'use strict';
// Loaded only from the fixed private Git source after its complete controller
// manifest has been verified and held. This module is not a public bundle entry.
function createOriginalPipelineParentHooks(deviceId){
 const identity=require('./original-agle-pipeline-identity.cjs').assertOriginalAglePipelineIdentity();
 if(deviceId!==identity.deviceId)throw Error('Original pipeline parent identity differs');
 const evidence=require('./legacy-pipeline-remote-evidence.cjs').createLegacyPipelineRemoteEvidenceReader();
 const custody=require('./legacy-pipeline-custody.cjs').createLegacyPipelineCustody({deviceId,readRemoteEvidence:input=>evidence.read(input)});
 return {custody,evidence,readCommandContext:()=>require('./original-agle-launch-context.cjs').readOriginalAgleLaunchContextPolicy()};
}
module.exports={createOriginalPipelineParentHooks};
