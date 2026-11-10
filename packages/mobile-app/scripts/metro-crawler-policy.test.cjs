'use strict';
const test=require('node:test'),assert=require('node:assert/strict');const {metroUseWatchman}=require('./metro-crawler-policy.cjs');
test('interactive development preserves the inherited Metro default',()=>{for(const env of [{},{CI:'0'},{CI:'false'}])assert.equal(metroUseWatchman(env),undefined);});
test('batch CI builds use the Node crawler',()=>{for(const CI of ['1','true','TRUE'])assert.equal(metroUseWatchman({CI}),false);});
test('explicit Watchman selection remains available in CI',()=>{assert.equal(metroUseWatchman({CI:'1',AGLIT_METRO_USE_WATCHMAN:'1'}),true);});
test('the existing explicit Node crawler option still applies in development',()=>{assert.equal(metroUseWatchman({AGLIT_METRO_USE_WATCHMAN:'0'}),false);});
