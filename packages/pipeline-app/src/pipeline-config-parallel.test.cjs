'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {compilePipelineConfig} = require('./pipeline-config.cjs');
const config = stages => ({version:1,name:'Parallel workflows',stages});

test('manual promotion preserves the legacy approval semantics during migration', () => {
  const stages = (gate) => config([{ id: 'production', command: 'publish', ...gate }]);
  const oldOnly = compilePipelineConfig(stages({ manualApproval: true })).nodes;
  const newOnly = compilePipelineConfig(stages({ manualPromotion: true })).nodes;
  const both = compilePipelineConfig(stages({ manualPromotion: true, manualApproval: true })).nodes;
  assert.deepEqual(newOnly, oldOnly);
  assert.deepEqual(both, oldOnly);
  assert.equal(newOnly[0].manualApproval, true);
  assert.equal(compilePipelineConfig(stages({ manualPromotion: false, manualApproval: false })).nodes[0].manualApproval, undefined);
  assert.throws(() => compilePipelineConfig(stages({ manualPromotion: false, manualApproval: true })), /must agree/);
  assert.throws(() => compilePipelineConfig(stages({ manualPromotion: 'true' })), /manual promotion/);
});

test('same-stage workflows fork after the stage and all join before the next stage', () => {
  const {nodes} = compilePipelineConfig(config([
    {id:'staging',command:'deploy',workflows:[{id:'health',command:'verify:health'},{id:'browser',task:{employeeId:'browser-employee',message:'Inspect the staged app'}}]},
    {id:'production',command:'publish',manualPromotion:true}
  ]));
  const byKey = Object.fromEntries(nodes.map(node => [node.key,node]));
  assert.deepEqual(byKey.health.needs,['staging']);
  assert.deepEqual(byKey.browser.needs,['staging']);
  assert.deepEqual(byKey.production.needs,['health','browser']);
  assert.equal(byKey.production.manualApproval,true);
  assert.equal(byKey.production.enabledByDefault,false);
});

test('parallel platform branches retain independent workflow fan-out and their outer join', () => {
  const {nodes} = compilePipelineConfig(config([
    {id:'build',command:'build'},
    {parallel:{mac:[{id:'stage',command:'stage',employeeId:'fixture-mac',workflows:[{id:'a',command:'verify:a'},{id:'b',command:'verify:b'}]}],windows:[{id:'stage',command:'stage',employeeId:'fixture-win',workflows:[{id:'qa',task:{employeeId:'fixture-win',message:'Inspect Windows'}}]}]}},
    {id:'publish',command:'publish'}
  ]));
  const byKey = Object.fromEntries(nodes.map(node => [node.key,node]));
  assert.deepEqual(byKey['mac/a'].needs,['mac/stage']);
  assert.deepEqual(byKey['mac/b'].needs,['mac/stage']);
  assert.equal(byKey['mac/b'].employeeId,'fixture-mac');
  assert.equal(byKey['windows/qa'].employeeId,'fixture-win');
  assert.deepEqual(byKey['windows/qa'].needs,['windows/stage']);
  assert.deepEqual(byKey.publish.needs,['mac/a','mac/b','windows/qa']);
});

test('a stage with no workflows remains sequential', () => {
  const {nodes} = compilePipelineConfig(config([{id:'build',command:'build'},{id:'stage',command:'stage'}]));
  assert.deepEqual(nodes[1].needs,['build']);
});

test('an explicit-needs terminal stage retains earlier independent workflows in an outer join', () => {
  const {nodes} = compilePipelineConfig(config([
    {parallel:{mac:[
      {id:'stage',command:'stage',workflows:[{id:'health',command:'verify:health'},{id:'browser',task:{employeeId:'browser-employee',message:'Inspect browser'}}]},
      {id:'optional',command:'capture',needs:['stage'],enabledByDefault:false}
    ],windows:[{id:'stage',command:'stage'}]}},
    {id:'publish',command:'publish'}
  ]));
  const byKey = Object.fromEntries(nodes.map(node => [node.key,node]));
  assert.deepEqual(byKey['mac/optional'].needs,['mac/stage']);
  assert.deepEqual(byKey.publish.needs,['mac/health','mac/browser','mac/optional','windows/stage']);
  assert.equal(byKey['mac/optional'].enabledByDefault,false);
  // Explicit-needs stages currently cannot own workflows; retain that admission guard.
  assert.throws(() => compilePipelineConfig(config([
    {id:'stage',command:'stage'},
    {id:'optional',command:'capture',needs:['stage'],enabledByDefault:false,workflows:[{id:'qa',command:'verify'}]}
  ])), /Optional terminal stage/);
});
