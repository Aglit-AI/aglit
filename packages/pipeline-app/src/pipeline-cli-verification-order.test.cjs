'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),YAML=require('yaml');
const {compilePipelineConfig}=require('./pipeline-config.cjs');
const {ancestors}=require('../../../scripts/deploy/cli-device-acceptance-report.cjs');

test('CLI verification is sequential before parallel QA and the production gate joins both platforms',()=>{
 const file=path.resolve(__dirname,'../../cli/.aglit/pipelines.yaml');
 const document=YAML.parseDocument(fs.readFileSync(file,'utf8'),{uniqueKeys:true,maxAliasCount:0});
 assert.equal(document.errors.length,0);
 const {nodes}=compilePipelineConfig(document.toJS({maxAliasCount:0}));
 const run={nodes},byKey=new Map(nodes.map(node=>[node.key,node]));
 const verification=byKey.get('verify-staging');
 assert.equal(verification.command,'deploy:staging-verify');
 assert.notEqual(verification.workflow,true);
 assert.deepEqual(verification.needs,['staging']);
 assert.equal(verification.platform,'darwin');
 for(const [key,platform] of [['qa-mac','darwin'],['qa-windows','win32']]){
  const qa=byKey.get(key);assert.deepEqual(qa.needs,['verify-staging']);
  assert.equal(qa.platform,platform);assert.equal(qa.acceptance.target,'cli');
  const candidates=ancestors(run,qa).filter(node=>node.command==='deploy:staging-verify');
  assert.deepEqual(candidates.map(node=>node.key),['verify-staging']);
 }
 const production=byKey.get('default');
 assert.deepEqual(production.needs,['qa-mac','qa-windows']);
 assert.equal(production.manualApproval,true);assert.equal(production.enabledByDefault,false);
 const completed=new Set(['staging']);
 const ready=node=>node.needs.every(key=>completed.has(key));
 assert.equal(ready(verification),true);
 assert.equal(ready(byKey.get('qa-mac')),false);assert.equal(ready(byKey.get('qa-windows')),false);
 completed.add('verify-staging');
 assert.equal(ready(byKey.get('qa-mac')),true);assert.equal(ready(byKey.get('qa-windows')),true);
 completed.add('qa-mac');assert.equal(ready(production),false);
 completed.add('qa-windows');assert.equal(ready(production),true);
});
