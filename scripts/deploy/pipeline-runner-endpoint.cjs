'use strict';
function pipelineRunnerEndpoint(config){
 if(!config.privateOrigin)return 'https://pipeline.aglit.ai/api/pipeline/runner';
 const origin=new URL(config.privateOrigin);if(origin.origin!=='https://agle.tailnet.ts.net'||origin.pathname!=='/'||origin.search||origin.hash||origin.username||origin.password)throw Error('Original private Pipeline origin required');
 return origin.origin+'/api/pipeline/runner';
}
module.exports={pipelineRunnerEndpoint};
