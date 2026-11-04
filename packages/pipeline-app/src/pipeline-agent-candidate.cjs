'use strict';
// Native release commands publish this only after their existing custody and
// channel checks succeed. Agent text and stdout never create this authority.
const path=require('node:path');
const files=require('../../../scripts/deploy/package-receipt-files.cjs');
const {validateCandidate}=require('./pipeline-agent-acceptance.cjs');
function writeCandidate(value,environment=process.env,preparation){
 validateCandidate(value);
 if(preparation&&(preparation.kind!=='aglit-windows-store-submission-preparation-v1'||preparation.prepared!==true||preparation.source!==value.sourceCommit||preparation.version!==value.version||preparation.uploadSha256!==value.artifactSha256))throw Error('Original Windows preparation differs');
 const file=environment.AGLIT_PIPELINE_RESULT_FILE;
 if(file===undefined)return value;
 if(typeof file!=='string'||!path.isAbsolute(file)||environment.AGLIT_PIPELINE_SOURCE_COMMIT!==value.sourceCommit||environment.AGLIT_PIPELINE_PENDING_RESULT_VERSION!=='1'||!/^[a-f0-9-]{36}$/.test(environment.AGLIT_PIPELINE_RUN_ID||''))throw Error('Bound native candidate result context required');
 files.directory(path.dirname(file),true);
 const previous=files.read(file),bytes=JSON.stringify({version:1,message:JSON.stringify(preparation?{...preparation,candidate:value}:value)})+'\n';
 if(previous)files.replace(file,bytes,previous);else files.exclusive(file,bytes);
 return value;
}
module.exports={writeCandidate};
