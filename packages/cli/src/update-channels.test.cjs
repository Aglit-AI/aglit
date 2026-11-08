'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const policy=require('./update-channels.cjs');
const record={kind:'aglit-cli-update-settings-v1',channel:'canary',automatic:false,revision:15};
test('canary is not offered as an update channel',()=>{assert.deepEqual(policy.channels,['latest','embedded','staging']);assert.equal(policy.channels.includes('canary'),false);});
test('legacy settings migrate by environment and preserve a manual pause',()=>{for(const [environment,channel] of [['production','latest'],['dev','latest'],['staging','staging']]){const migrated=policy.migrateSettings(record,environment);assert.deepEqual(migrated,{...record,channel,revision:16});assert.equal(record.channel,'canary');}});
test('migration is idempotent and preserves automatic updates',()=>{const first=policy.migrateSettings({...record,automatic:true},'staging');assert.equal(policy.migrateSettings(first,'staging'),first);assert.equal(first.automatic,true);});
test('invalid persisted settings fail closed',()=>{for(const value of [{...record,channel:'unknown'},{...record,automatic:'true'},{...record,revision:-1},{...record,owner:'other'}])assert.throws(()=>policy.readSettings(value),/Invalid/);assert.throws(()=>policy.defaultChannel('other'),/Unknown/);assert.throws(()=>policy.migrateSettings({...record,revision:Number.MAX_SAFE_INTEGER}),/exhausted/);});
