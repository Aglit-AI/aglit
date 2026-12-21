'use strict';
const fs=require('node:fs'),path=require('node:path');
function pipelineRunnerEndpoint(config){
 // Retained local recovery may use its original committed authority. Never
 // fall back to a cloud queue when that authority is missing or unavailable.
 if(process.platform!=='darwin'||!config.stateDirectory||!fs.existsSync(path.join(config.stateDirectory,'device-service/authority.json')))throw Error('Legacy cloud Pipeline runner is retired; use device Remote Access');
 const origin=new URL(config.privateOrigin);if(origin.origin!=='https://'+require('../lib/tailnet.cjs').tailnetHost('agle')||origin.pathname!=='/'||origin.search||origin.hash||origin.username||origin.password)throw Error('Original private Pipeline origin required');
 return origin.origin+'/api/pipeline/runner';
}
module.exports={pipelineRunnerEndpoint};
