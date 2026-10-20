'use strict';
const fs=require('node:fs'),path=require('node:path');
function pipelineRunnerEndpoint(config){
 const cloud='https://pipelines.aglit.ai/api/pipeline/runner';
 // An updated listener can start before the device service is activated. Keep
 // its existing transport until the original local authority is committed.
 // Remote/Windows clients retain the authenticated cloud relay for compatibility.
 if(process.platform!=='darwin'||!config.stateDirectory||!fs.existsSync(path.join(config.stateDirectory,'device-service/authority.json')))return cloud;
 const origin=new URL(config.privateOrigin);if(origin.origin!=='https://agle.tailnet.ts.net'||origin.pathname!=='/'||origin.search||origin.hash||origin.username||origin.password)throw Error('Original private Pipeline origin required');
 return origin.origin+'/api/pipeline/runner';
}
module.exports={pipelineRunnerEndpoint};
