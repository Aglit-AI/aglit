'use strict';
const fs=require('node:fs'),path=require('node:path'),{execFileSync}=require('node:child_process');
const trustedOrigin='https://github.com/Aglit-AI/monorepo.git';
const git=(repo,args)=>execFileSync('git',['-c','core.hooksPath=/dev/null',...args],{cwd:repo,encoding:'utf8',timeout:5000,stdio:['ignore','pipe','pipe']}).trim();
const common=repo=>fs.realpathSync(git(repo,['rev-parse','--path-format=absolute','--git-common-dir']));

// A tooling clone can replace the operator checkout without taking custody of
// another repository's cached source. Keep the original private ownership record.
function sourceOwnerMatches(config,source,owner){
 try{
  const marker=path.join(path.dirname(source),'source-owner.json'),stat=fs.lstatSync(marker);
  if(!stat.isFile()||stat.isSymbolicLink()||process.platform!=='win32'&&(stat.mode&0o077)||stat.size>32768||(process.getuid&&stat.uid!==process.getuid())||owner.version!==1)return false;
  if(process.platform==='win32'&&JSON.stringify(JSON.parse(require('./pipeline-windows-private.cjs').heldPrivateBytes(marker,32768)))!==JSON.stringify(owner))return false;
  const repository=fs.realpathSync(config.repo),currentCommon=common(repository);
  if(owner.commonDirectory?owner.commonDirectory===currentCommon:owner.repository===repository)return true;
  if(typeof owner.repository!=='string'||!path.isAbsolute(owner.repository)||fs.realpathSync(owner.repository)!==owner.repository||typeof owner.commonDirectory!=='string'||common(owner.repository)!==owner.commonDirectory)return false;
  if(git(repository,['remote','get-url','origin'])!==trustedOrigin||git(owner.repository,['remote','get-url','origin'])!==trustedOrigin)return false;
  const sourceOrigin=git(source,['remote','get-url','origin']);
  return sourceOrigin===owner.repository||sourceOrigin===trustedOrigin;
 }catch{return false;}
}
module.exports={sourceOwnerMatches};
