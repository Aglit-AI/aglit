'use strict';
// Authoring/build helper only. All output is source-derived; no operator state,
// credentials, native handoff certificates or live process data are read.
const fs=require('node:fs'),path=require('node:path'),{createHash}=require('node:crypto');
const {builtinModules,isBuiltin}=require('node:module');
async function buildPhysicalPipelineArtifacts({sourceRoot,outputDirectory,esbuild,nodePaths=[]}){
 if(!path.isAbsolute(sourceRoot)||fs.realpathSync(sourceRoot)!==sourceRoot||!path.isAbsolute(outputDirectory)||fs.existsSync(outputDirectory)||!esbuild||typeof esbuild.build!=='function'||!Array.isArray(nodePaths)||nodePaths.some(value=>!path.isAbsolute(value)))throw Error('Fresh explicit physical executor artifact directory required');
 fs.mkdirSync(outputDirectory,{mode:0o700});
 const supervisorDirectory=path.join(outputDirectory,'physical-pipeline-resources');fs.mkdirSync(supervisorDirectory,{mode:0o700});
 const packageSource=path.join(sourceRoot,'packages/pipeline-app/src'),rows=[];
 const builtin=new Set([...builtinModules,...builtinModules.map(value=>'node:'+value)]);
 async function bundle(entry,output){
  const result=await esbuild.build({entryPoints:[entry],outfile:output,bundle:true,write:false,metafile:true,platform:'node',target:'node22',format:'cjs',nodePaths,logLevel:'silent'});
  for(const record of Object.values(result.metafile.outputs))for(const dependency of record.imports)if(dependency.external&&!builtin.has(dependency.path)&&!isBuiltin(dependency.path))throw Error('Physical executor artifact has an unresolved runtime dependency');
  if(result.outputFiles.length!==1)throw Error('One standalone physical executor artifact required');
  fs.writeFileSync(output,result.outputFiles[0].contents,{flag:'wx',mode:0o600});
 }
 await bundle(path.join(packageSource,'physical-pipeline-executor.cjs'),path.join(outputDirectory,'physical-pipeline-executor.cjs'));
 // The explicit wrapper invokes supervise even after CommonJS bundling; a
 // require.main test inside a bundled source module is insufficient.
 await bundle(path.join(packageSource,'device-pipeline-command-entry.cjs'),path.join(supervisorDirectory,'device-pipeline-command.js'));
 await bundle(path.join(packageSource,'original-windows-handoff-install-entry.cjs'),path.join(supervisorDirectory,'original-windows-handoff-install.js'));
 fs.writeFileSync(path.join(supervisorDirectory,'original-windows-handoff-install.js.gz'),require('node:zlib').gzipSync(fs.readFileSync(path.join(supervisorDirectory,'original-windows-handoff-install.js')),{level:9}),{flag:'wx',mode:0o600});
 for(const name of ['create-task-worktree.py','task-worktree-profile.json']){
  const source=path.join(sourceRoot,'scripts/dev',name),stat=fs.lstatSync(source);
  if(!stat.isFile()||stat.isSymbolicLink()||stat.size<1||stat.size>1024*1024)throw Error('Bounded canonical worktree resource required');
  fs.copyFileSync(source,path.join(supervisorDirectory,name),fs.constants.COPYFILE_EXCL);
 }
 for(const relative of ['physical-pipeline-executor.cjs','physical-pipeline-resources/device-pipeline-command.js','physical-pipeline-resources/original-windows-handoff-install.js','physical-pipeline-resources/original-windows-handoff-install.js.gz','physical-pipeline-resources/create-task-worktree.py','physical-pipeline-resources/task-worktree-profile.json']){
  const bytes=fs.readFileSync(path.join(outputDirectory,relative));rows.push({path:relative,bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')});
 }
 const manifest={version:1,kind:'aglit-physical-pipeline-artifacts-v1',files:rows};
 fs.writeFileSync(path.join(outputDirectory,'physical-pipeline-artifacts.json'),JSON.stringify(manifest)+'\n',{flag:'wx',mode:0o600});
 return manifest;
}
module.exports={buildPhysicalPipelineArtifacts};
