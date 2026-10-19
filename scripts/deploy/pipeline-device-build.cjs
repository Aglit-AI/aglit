'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),{createRequire}=require('node:module');
const {privateDirectory,regular,atomic}=require('./pipeline-device-files.cjs');
async function buildDeviceEngine({root,config,source,directory,existingOnly=false}){
 if(!/^[a-f0-9]{40}$/.test(source)||fs.realpathSync(root)!==root)throw Error('Immutable original device source required');
 const bundles=privateDirectory(path.join(directory,'engines'),true),file=path.join(bundles,source+'.cjs'),manifest=file+'.json';
 if(fs.existsSync(file)||fs.existsSync(manifest)){
  const value=JSON.parse(regular(manifest)),bytes=regular(file,4*1024*1024);
  if(Object.keys(value).sort().join(',')!=='sha256,source,version'||value.version!==1||value.source!==source||crypto.createHash('sha256').update(bytes).digest('hex')!==value.sha256)throw Error('Original engine bundle changed');return {file,source,sha256:value.sha256};
 }
 if(existingOnly)throw Error('Prepare the reviewed engine with the existing listener update before activation');
 const dependency=createRequire(path.join(directory,'compiler/package.json'));
 const esbuild=dependency('esbuild');if(esbuild.version!=='0.27.7')throw Error('Reviewed engine bundler required');
 const result=await esbuild.build({stdin:{contents:`export {PipelineState} from './packages/public-api/src/worker/pipeline-state';export * from './packages/public-api/src/worker/pipeline-device-protocol';export {pipelineRunnerScope} from './packages/public-api/src/worker/pipeline-runner-auth';export {runnerConnectionAttachment} from './packages/public-api/src/worker/pipeline-runner-sockets';`,resolveDir:root,loader:'ts'},bundle:true,platform:'node',target:'node24',format:'cjs',write:false,logLevel:'error',alias:{'@aglit-ai/types/device-registration':path.join(root,'packages/types/src/device-registration.ts')},plugins:[{name:'canonical-workspace-source',setup(build){build.onResolve({filter:/pipeline-app\/workspaces\/aglit\/dist\/src\/workspace-config$/},()=>({path:path.join(root,'packages/pipeline-app/workspaces/aglit/src/workspace-config.ts')}));}}]});
 if(result.outputFiles.length!==1||result.outputFiles[0].contents.length>4*1024*1024)throw Error('Bounded original device engine required');
 const bytes=result.outputFiles[0].contents,sha256=crypto.createHash('sha256').update(bytes).digest('hex');
 const fd=fs.openSync(file,'wx',0o600);try{fs.writeFileSync(fd,bytes);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}atomic(manifest,{version:1,source,sha256});return {file,source,sha256};
}
module.exports={buildDeviceEngine};
