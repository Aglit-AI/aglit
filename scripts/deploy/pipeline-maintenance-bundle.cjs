'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),cp=require('node:child_process');
const paths={
  'SKILL.md':'skills/aglit-computer-cleanup/SKILL.md',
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
