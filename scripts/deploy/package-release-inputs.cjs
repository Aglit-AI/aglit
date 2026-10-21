'use strict';
// Frozen source scopes for the normal native package producers. This module
// only classifies source; it cannot admit an artifact or perform publication.
function releaseInputs(packageName,platform,readManifest){
 if(!['host-app','desktop-app'].includes(packageName)||!['mac','win'].includes(platform)||typeof readManifest!=='function')throw Error('release-input-scope');
 const paths=new Set(),seen=new Set();
 const include=(folder,expected)=>{
  if(!/^[a-z0-9][a-z0-9-]*$/.test(folder)||seen.size>=32&&!seen.has(folder))throw Error('release-input-scope');
  if(seen.has(folder))return;seen.add(folder);
  const relative='packages/'+folder,manifest=readManifest(relative+'/package.json');
  if(!manifest||typeof manifest!=='object'||Array.isArray(manifest)||manifest.name!==expected)throw Error('release-input-scope');
  paths.add(relative);
  for(const field of ['dependencies','devDependencies','optionalDependencies']){
   const entries=manifest[field]??{};
   if(!entries||typeof entries!=='object'||Array.isArray(entries)||Object.keys(entries).length>512)throw Error('release-input-scope');
   for(const[name,value]of Object.entries(entries)){
    if(typeof value!=='string')throw Error('release-input-scope');
    if(name.startsWith('@aglit-ai/')||/^(?:workspace:|file:|link:)/.test(value)){
     if(!/^@aglit-ai\/[a-z0-9][a-z0-9-]*$/.test(name))throw Error('release-input-scope');
     include(name.slice('@aglit-ai/'.length),name);
    }
   }
  }
 };
 include(packageName,'@aglit-ai/'+packageName);
 for(const relative of ['assets/icons','patches'])paths.add(relative);
 if(packageName==='desktop-app'){
  // Native runtime/workspace inputs already watched by normal package CD.
  for(const relative of ['scripts','packages/public-api/src/worker','packages/host-app/electron','packages/pipeline-app/data/managed-device-registry.json','packages/pipeline-app/workspaces','packages/model-proxy-service/src'])paths.add(relative);
 }else{
  // These relative/native imports are outside host-app's npm dependency graph.
  for(const relative of ['packages/host-setup-shared','packages/types','scripts/deploy','scripts/vm/'+(platform==='mac'?'mac':'windows'),'scripts/sync','scripts/dev','scripts/install','packages/desktop-app/scripts/utils/build-info-fingerprint.js'])paths.add(relative);
  if(platform==='win'){
   paths.add('packages/desktop-app/native');
   // Public fleet exclusions derive from this registry; full setup copies this signer.
   paths.add('packages/pipeline-app/data/managed-device-registry.json');
   paths.add('scripts/tools/aglit-codex-signed-proxy.js');
   // Windows checks the mirrored vendor contracts and may use the existing GCP signer.
   paths.add('scripts/vm/mac/customer-vendor-bootstrap.schema.json');
   paths.add('scripts/vm/mac/customer-vendor-consumer.schema.json');
   paths.add('packages/desktop-app/scripts/gcp-sign-windows.js');
   // Exact physical Pipeline inputs bundled/pinned by host-app/scripts/compile.cjs.
   // Other Pipeline UI/controller source does not enter the Windows Host artifact.
   for(const relative of [
    'packages/pipeline-app/package.json',
    'packages/pipeline-app/scripts/package-cd-command-log.cjs',
    'packages/pipeline-app/scripts/package-cd-dispatcher.cjs',
    'packages/pipeline-app/scripts/package-cd-storage.cjs',
    'packages/pipeline-app/scripts/package-cd-windows-runner.cjs',
    'packages/pipeline-app/src/device-pipeline-command-entry.cjs',
    'packages/pipeline-app/src/device-pipeline-command.cjs',
    'packages/pipeline-app/src/device-pipeline-execution-context.cjs',
    'packages/pipeline-app/src/device-pipeline-repository.cjs',
    'packages/pipeline-app/src/device-pipeline-result.cjs',
    'packages/pipeline-app/src/original-windows-handoff-install-entry.cjs',
    'packages/pipeline-app/src/original-windows-handoff-receipt.cjs',
    'packages/pipeline-app/src/original-windows-launch-context.cjs',
    'packages/pipeline-app/src/original-windows-launch-readiness.cjs',
    'packages/pipeline-app/src/original-windows-pipeline-custody.cjs',
    'packages/pipeline-app/src/original-windows-pipeline-snapshot.cjs',
    'packages/pipeline-app/src/package-cd-report.cjs',
    'packages/pipeline-app/src/physical-pipeline-artifacts.cjs',
    'packages/pipeline-app/src/physical-pipeline-command-executor.cjs',
    'packages/pipeline-app/src/physical-pipeline-executor.cjs',
    'packages/pipeline-app/src/physical-pipeline-host-worker-entry.cjs',
    'packages/pipeline-app/src/physical-pipeline-host-worker.cjs',
    'packages/pipeline-app/src/pipeline-config.cjs',
   ])paths.add(relative);
  }
 }
 return Object.freeze([...paths].sort());
}
function affectsRelease(inputs,file){
 if(!Array.isArray(inputs)||typeof file!=='string'||!file||file.length>4096||file.startsWith('/')||file.includes('\\')||/[\x00-\x1f\x7f]/.test(file)||file.split('/').some(part=>part==='.'||part==='..'||!part))throw Error('release-input-scope');
 // Package documents/skills may be shipped resources. Only repository guidance
 // and conventional root documentation can prove no distributable input changed.
 if(/^(?:docs|skills|\.agents)\//.test(file)||file==='AGENTS.md'||/^(?:README|CHANGELOG|CONTRIBUTING)(?:\.(?:md|mdx|rst|txt))?$/i.test(file))return false;
 return inputs.some(prefix=>file===prefix||file.startsWith(prefix+'/'))||/^(?:package\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml|nx\.json|tsconfig[^/]*|\.npmrc|\.nvmrc)$/.test(file);
}
module.exports={releaseInputs,affectsRelease};
