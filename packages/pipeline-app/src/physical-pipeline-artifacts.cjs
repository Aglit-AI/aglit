'use strict';
// Authoring/build helper only. No operator state, credentials, handoff
// certificates or live process data are read. Compilation never writes output.
const fs=require('node:fs'),path=require('node:path'),{createHash}=require('node:crypto');
const {builtinModules,isBuiltin}=require('node:module');
const resources=[
 'physical-pipeline-executor.cjs',
 'physical-pipeline-resources/device-pipeline-command.js',
 'physical-pipeline-resources/original-windows-handoff-install.js',
 'physical-pipeline-resources/original-windows-handoff-install.js.gz',
 'physical-pipeline-resources/create-task-worktree.py',
 'physical-pipeline-resources/task-worktree-profile.json',
 'physical-pipeline-host-worker.js',
];
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
async function compilePhysicalPipelineArtifacts({repo,plugins=[],readResource,esbuild,nodePaths=[]}){
 if(typeof repo!=='string'||!path.isAbsolute(repo)||path.resolve(repo)!==repo||!Array.isArray(plugins)||
  readResource!==undefined&&typeof readResource!=='function'||!Array.isArray(nodePaths)||nodePaths.some(value=>typeof value!=='string'||!path.isAbsolute(value)))throw Error('Explicit physical artifact source and compiler resources required');
 const compiler=esbuild||require('esbuild');
 if(typeof compiler.build!=='function')throw Error('Physical artifact compiler required');
 const builtin=new Set([...builtinModules,...builtinModules.map(value=>'node:'+value)]),metafile={},contents=new Map();
 async function bundle(entry,output){
  const result=await compiler.build({absWorkingDir:repo,entryPoints:[path.join(repo,'packages/pipeline-app/src',entry)],
   outfile:path.join(repo,'.physical-pipeline-artifacts',output),bundle:true,write:false,metafile:true,
   platform:'node',target:'node22',format:'cjs',nodePaths,plugins:[...plugins],
   // The registry-only Host toolchain has no workspace node_modules links.
   // Bind this already allowlisted contract to the same frozen source bytes.
   alias:{'@aglit-ai/host-setup-shared/pipeline-command':path.join(repo,'packages/host-setup-shared/src/contracts/customer-host-pipeline-command.cjs')},
   define:{__AGLIT_PHYSICAL_WINDOWS_ARTIFACT__:'true'},logLevel:'silent'});
  for(const record of Object.values(result.metafile.outputs))for(const dependency of record.imports)if(dependency.external&&!builtin.has(dependency.path)&&!isBuiltin(dependency.path))throw Error('Physical artifact has an unresolved runtime dependency');
  if(result.outputFiles.length!==1)throw Error('One standalone physical artifact required');
  contents.set(output,Buffer.from(result.outputFiles[0].contents));metafile[output]=result.metafile;
 }
 await bundle('physical-pipeline-executor.cjs',resources[0]);
 // Explicit entry wrappers invoke their actual mount/supervise functions after
 // CommonJS bundling; a nested require.main check is insufficient.
 await bundle('device-pipeline-command-entry.cjs',resources[1]);
 await bundle('original-windows-handoff-install-entry.cjs',resources[2]);
 contents.set(resources[3],require('node:zlib').gzipSync(contents.get(resources[2]),{level:9}));
 await bundle('physical-pipeline-host-worker-entry.cjs',resources[6]);
 for(const name of ['create-task-worktree.py','task-worktree-profile.json']){
  const relative='scripts/dev/'+name;
  let bytes;
  if(readResource)bytes=await readResource(relative);
  else{
   const file=path.join(repo,relative),before=fs.lstatSync(file);
   if(fs.realpathSync(repo)!==repo||!before.isFile()||before.isSymbolicLink()||before.size<1||before.size>1024*1024)throw Error('Bounded canonical worktree resource required');
   bytes=fs.readFileSync(file);
   const after=fs.lstatSync(file);
   if(['dev','ino','size','mtimeMs','ctimeMs'].some(key=>before[key]!==after[key]))throw Error('Authored worktree resource changed during compilation');
  }
  if(!(bytes instanceof Uint8Array)||bytes.byteLength<1||bytes.byteLength>1024*1024)throw Error('Bounded authored worktree resource bytes required');
  contents.set('physical-pipeline-resources/'+name,Buffer.from(bytes));
 }
 const files=resources.map(relative=>{const bytes=contents.get(relative);return {path:relative,bytes,sha256:digest(bytes)};});
 return {files,inputs:[...new Set([...Object.values(metafile).flatMap(value=>Object.keys(value.inputs)),
  'scripts/dev/create-task-worktree.py','scripts/dev/task-worktree-profile.json'])].sort(),metafile};
}
async function buildPhysicalPipelineArtifacts({sourceRoot,outputDirectory,esbuild,nodePaths=[]}){
 if(typeof sourceRoot!=='string'||!path.isAbsolute(sourceRoot)||fs.realpathSync(sourceRoot)!==sourceRoot||typeof outputDirectory!=='string'||!path.isAbsolute(outputDirectory)||fs.existsSync(outputDirectory))throw Error('Fresh explicit physical executor artifact directory required');
 const compiled=await compilePhysicalPipelineArtifacts({repo:sourceRoot,esbuild,nodePaths});
 fs.mkdirSync(outputDirectory,{mode:0o700});
 fs.mkdirSync(path.join(outputDirectory,'physical-pipeline-resources'),{mode:0o700});
 for(const file of compiled.files)fs.writeFileSync(path.join(outputDirectory,file.path),file.bytes,{flag:'wx',mode:0o600});
 const manifest={version:1,kind:'aglit-physical-pipeline-artifacts-v1',files:compiled.files.map(file=>({path:file.path,bytes:file.bytes.length,sha256:file.sha256}))};
 fs.writeFileSync(path.join(outputDirectory,'physical-pipeline-artifacts.json'),JSON.stringify(manifest)+'\n',{flag:'wx',mode:0o600});
 return manifest;
}
module.exports={compilePhysicalPipelineArtifacts,buildPhysicalPipelineArtifacts};
