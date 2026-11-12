'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');

function resetGeneratedServerOutput(root,pipelineRoot=path.join(os.homedir(),'.aglit-ai/pipelines')){
 // Source admission runs before this operation. Only this generated checkout's
 // physical output belongs to it; another checkout's shared marker cannot own it.
 if(!root.startsWith(pipelineRoot+path.sep)||fs.realpathSync(root)!==root)throw Error('Generated local/Pipeline build projection required');
 const dist=path.join(root,'packages/server/dist');
 let stat;
 try{stat=fs.lstatSync(dist);}catch(error){if(error.code==='ENOENT')return;throw error;}
 if(!stat.isDirectory()||stat.isSymbolicLink()||fs.realpathSync(dist)!==dist)throw Error('Original generated server output required');
 fs.rmSync(dist,{recursive:true});
}

module.exports={resetGeneratedServerOutput};
