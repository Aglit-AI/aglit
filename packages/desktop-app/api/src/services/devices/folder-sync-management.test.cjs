'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {managementRecords,configurationBatches}=require('./folder-sync-management.cjs');
const scope={ownerId:'owner',deviceId:'device',agentId:'root-agent',employeeId:'employee-a',workspaceId:'team-a'};
const physical={...scope,employeeId:'root-agent',workspaceId:undefined};
const row=(id,workspace)=>({employeeId:'root-agent',scope:physical,folder:{id,account_group_id:id,name:id,role:'follow',enabled:true,source:{workspace_id:workspace},excludes:[]}});
const a=row('a','team-a'),b=row('b','team-b'),personal=row('personal',undefined);
test('team project discovery never returns another team, personal scope or device',()=>{
 const foreign={...a,scope:{...physical,deviceId:'foreign'}};
 assert.deepEqual(managementRecords([a,b,personal,foreign],scope),[a]);
 assert.deepEqual(managementRecords([a,b,personal],{...scope,employeeId:'root-agent',workspaceId:undefined}),[personal]);
});
test('pausing or removing one team project preserves other teams in same physical replica',()=>{
 for(const folders of [[{...a.folder,enabled:false}],[]]){
  const result=configurationBatches([a,b,personal],scope,folders,v=>({...v}));
  const local=result.batches.find(batch=>batch.scope===physical);assert(local);
  assert.deepEqual(local.folders.filter(folder=>folder.id!=='a'),[b.folder,personal.folder]);
  assert.equal(local.folders.find(folder=>folder.id==='a')?.enabled,folders.length?false:undefined);
 }
});
