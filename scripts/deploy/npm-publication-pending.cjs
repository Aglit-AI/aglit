'use strict';
const path=require('node:path'),files=require('./package-receipt-files.cjs');
// Called only after the source/artifact-bound npm intent confirms acceptance.
// A slow registry scan retains this frozen Pipeline run; it never authorizes
// another upload or reports public availability. Manual CLI keeps its own wait.
function retainAcceptedPublication(name,version,environment=process.env){
 if(!['@aglit-ai/cli','@aglit-ai/sdk'].includes(name)||!/^\d+\.\d+\.\d+$/.test(version))throw Error('Exact npm publication required');
 const file=environment.AGLIT_PIPELINE_RESULT_FILE;if(file===undefined)return false;
 if(typeof file!=='string'||!path.isAbsolute(file)||environment.AGLIT_PIPELINE_PENDING_RESULT_VERSION!=='1'||!/^[a-f0-9]{40}$/.test(environment.AGLIT_PIPELINE_SOURCE_COMMIT||'')||!/^[a-f0-9-]{36}$/.test(environment.AGLIT_PIPELINE_RUN_ID||''))throw Error('Bound Pipeline npm continuation required');
 files.directory(path.dirname(file),true);
 const previous=files.read(file),bytes=JSON.stringify({version:1,pending:true,message:name+'@'+version+' accepted by npm; waiting for public registry verification'})+'\n';
 if(previous)files.replace(file,bytes,previous);else files.exclusive(file,bytes);
 return true;
}
module.exports={retainAcceptedPublication};
