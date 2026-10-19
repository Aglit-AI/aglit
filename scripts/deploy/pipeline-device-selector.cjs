'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),{execFileSync}=require('node:child_process');
const {regular,atomicBytes}=require('./pipeline-device-files.cjs');
/** The real service selector pins current/pending sources even while stopped.
 * These references preserve tooling; they never authorize an engine or a job. */
function createDeviceEngineSelector({root,config,configPath}){
 const file=path.join(os.homedir(),'Library/LaunchAgents/ai.aglit.pipeline.service.plist'),base=path.join(require('./pipeline-build-lane.cjs').pipelineRoot(config),'release-tooling');
 const active='AGLIT_PIPELINE_DEVICE_ENGINE_SOURCE_ROOT',pending='AGLIT_PIPELINE_DEVICE_ENGINE_NEXT_SOURCE_ROOT';
 const canonical=value=>{if(typeof value!=='string'||path.dirname(path.dirname(value))!==base||path.basename(value)!=='source'||!/^runner-[a-f0-9]{40}$/.test(path.basename(path.dirname(value))))throw Error('Original selected engine source required');return value;};
 function read(){const bytes=regular(file,128000),plist=JSON.parse(execFileSync('/usr/bin/plutil',['-convert','json','-o','-','-'],{input:bytes,encoding:'utf8',timeout:5000,maxBuffer:128000})),env=plist.EnvironmentVariables;
  if(plist.Label!=='ai.aglit.pipeline.service'||JSON.stringify(plist.ProgramArguments)!==JSON.stringify([process.execPath,path.join(root,'scripts/deploy/pipeline-device-service.cjs')])||!env||env.AGLIT_PIPELINE_RUNNER_CONFIG!==configPath||Object.keys(env).some(k=>!['AGLIT_PIPELINE_RUNNER_CONFIG','PATH',active,pending].includes(k)))throw Error('Original device service selector changed');
  canonical(env[active]);if(env[pending]!==undefined)canonical(env[pending]);return {bytes,plist,env};
 }
 function select(current,next){canonical(current);if(next!==undefined)canonical(next);const before=read();if(![before.env[active],before.env[pending]].includes(current))throw Error('Original engine selection requires inspection');
  if(before.env[active]===current&&before.env[pending]===next)return;
  const env={...before.env,[active]:current};if(next===undefined)delete env[pending];else env[pending]=next;
  const bytes=Buffer.from(execFileSync('/usr/bin/plutil',['-convert','xml1','-o','-','-'],{input:JSON.stringify({...before.plist,EnvironmentVariables:env}),encoding:'utf8',timeout:5000,maxBuffer:128000}));
  if(!regular(file,128000).equals(before.bytes))throw Error('Original engine selector owner changed');atomicBytes(file,bytes);
 }
 read();return {select};
}
module.exports={createDeviceEngineSelector};
