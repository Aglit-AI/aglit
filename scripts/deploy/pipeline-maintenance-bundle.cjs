'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),cp=require('node:child_process');
const paths={
  'SKILL.md':'skills/aglit-computer-cleanup/SKILL.md',
  'references/allocation.md':'skills/aglit-computer-cleanup/references/allocation.md',
  'references/build-admission.md':'skills/aglit-computer-cleanup/references/build-admission.md',
  'references/dependency-retention.md':'skills/aglit-computer-cleanup/references/dependency-retention.md',
  'references/dependency-sharing.md':'skills/aglit-computer-cleanup/references/dependency-sharing.md',
  'references/desktop-maintenance.md':'skills/aglit-computer-cleanup/references/desktop-maintenance.md',
  'references/diagnostics.md':'skills/aglit-computer-cleanup/references/diagnostics.md',
  'references/generations.md':'skills/aglit-computer-cleanup/references/generations.md',
  'references/mobile-outputs.md':'skills/aglit-computer-cleanup/references/mobile-outputs.md',
  'references/model-packages.md':'skills/aglit-computer-cleanup/references/model-packages.md',
  'references/native-copying.md':'skills/aglit-computer-cleanup/references/native-copying.md',
  'references/pipeline-storage.md':'skills/aglit-computer-cleanup/references/pipeline-storage.md',
  'references/scheduling.md':'skills/aglit-computer-cleanup/references/scheduling.md',
  'references/tooling-lifecycle.md':'skills/aglit-computer-cleanup/references/tooling-lifecycle.md',
  'references/tracked-media.md':'skills/aglit-computer-cleanup/references/tracked-media.md',
  'references/windows-cleanup.md':'skills/aglit-computer-cleanup/references/windows-cleanup.md',
  'references/worktrees.md':'skills/aglit-computer-cleanup/references/worktrees.md',
  'prune-dev-generations.js':'packages/desktop-app/scripts/prune-dev-generations.js',
  'inspect-dev-generation-windows.ps1':'packages/desktop-app/scripts/inspect-dev-generation-windows.ps1',
  'remove-managed-windows-staging.ps1':'scripts/deploy/remove-managed-windows-staging.ps1',
  'remove-managed-windows-deployments.ps1':'scripts/deploy/remove-managed-windows-deployments.ps1',
  'inspect-managed-windows-deployment.ps1':'scripts/deploy/inspect-managed-windows-deployment.ps1',
};
function maintenanceBundle(repo){
  const revision=cp.execFileSync('git',['-C',repo,'rev-parse','HEAD'],{encoding:'utf8',timeout:10000}).trim();
  if(!/^[a-f0-9]{40}$/.test(revision))throw Error('Invalid maintenance source');
  const files=Object.entries(paths).map(([name,relative])=>{
    const expected=cp.execFileSync('git',['-C',repo,'show',revision+':'+relative],{timeout:10000,maxBuffer:1000000});
    const actual=fs.readFileSync(path.join(repo,relative));
    if(!actual.equals(expected))throw Error('Maintenance source changed');
    return {name,sha256:crypto.createHash('sha256').update(actual).digest('hex'),base64:actual.toString('base64')};
  });
  return {revision,files};
}
module.exports={maintenanceBundle};
