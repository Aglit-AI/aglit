'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path'),cp=require('node:child_process');
const {stagingVersion}=require('./npm-package-release.cjs');
const {compareVersions}=require('../../packages/cli/src/updates.cjs');
const revision='bdead99d65d16e1fa868a94cb46b459f7c24400c';
test('the real updater orders same-native-source CLI staging iterations',()=>{
 const base=stagingVersion('1.0.18813',revision);
 const seed=stagingVersion('1.0.18813',revision,undefined,'0');
 const final=stagingVersion('1.0.18813',revision,undefined,'1');
 const later=stagingVersion('1.0.18813',revision,undefined,'10');
 assert.equal(base,'1.0.18813-staging.bdead99d65d1');
 assert.equal(compareVersions(base,seed),-1);
 assert.equal(compareVersions(seed,final),-1);
 assert.equal(compareVersions(final,later),-1);
 assert.equal(compareVersions(later,'1.0.18814-staging.bdead99d65d1.0'),-1);
});
test('partial-platform releases and malformed iterations cannot enter the paired sequence',()=>{
 for(const value of ['', '-1','01','1.0','1000',0])assert.throws(()=>stagingVersion('1.0.18813',revision,undefined,value),/RELEASE_STAGING_ITERATION/);
 for(const platform of ['mac','win'])assert.throws(()=>stagingVersion('1.0.18813',revision,platform,'0'),/RELEASE_STAGING_ITERATION/);
 assert.equal(stagingVersion('1.0.18813',revision,'mac'),'1.0.18813-staging.bdead99d65d1.darwin-arm64');
});
test('the entry point admits valid staging iterations and rejects production misuse before publication',()=>{
 const script=path.join(__dirname,'npm-package-release.cjs');
 for(const iteration of ['0','1','10','999']){
  const result=cp.spawnSync(process.execPath,[script,'--staging-check'],{encoding:'utf8',env:{...process.env,AGLIT_CLI_STAGING_ITERATION:iteration,AGLIT_CLI_STAGING_SOURCE_COMMIT:'not-a-source'}});
  assert.equal(result.status,1);assert.match(result.stderr,/RELEASE_SOURCE_REVISION/);
 }
 const result=cp.spawnSync(process.execPath,[script,'--check'],{encoding:'utf8',env:{...process.env,AGLIT_CLI_STAGING_ITERATION:'1'}});
 assert.equal(result.status,1);assert.match(result.stderr,/RELEASE_STAGING_ITERATION/);
});
