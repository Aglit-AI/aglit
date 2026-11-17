'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{spawn}=require('node:child_process'),crypto=require('node:crypto'),path=require('node:path');
const {createControllerPeer}=require('./pipeline-controller-peer.cjs');
async function fixture(t){
 const channel=crypto.randomUUID(),entry=path.join(__dirname,'pipeline-controller-peer.cjs'),promotion=path.join(__dirname,'pipeline-promotion.cjs');
 const code=`const {createControllerPeer}=require(${JSON.stringify(entry)}),p=require(${JSON.stringify(promotion)});createControllerPeer({endpoint:process,channel:process.env.PROMOTION_TEST_CHANNEL,dispatch:async(method,args)=>{if(method==='privateFailure')throw Object.assign(Error('private fixture output must stay hidden'),{code:'PIPELINE_CONFLICT'});const [run]=args,nodes=p.promotionNodes(run,'production');p.assertPromotionReady(run,nodes);return nodes.map(n=>n.key);}});`;
 const child=spawn(process.execPath,['-e',code],{env:{...process.env,PROMOTION_TEST_CHANNEL:channel},stdio:['ignore','ignore','inherit','ipc']});
 const exit=new Promise(resolve=>child.once('close',resolve));
 const peer=createControllerPeer({endpoint:child,channel,timeoutMs:5000,dispatch:async()=>{throw Error('No callback issued');}});
 t.after(async()=>{peer.close();if(child.connected)child.disconnect();if(child.exitCode===null&&child.signalCode===null){child.kill('SIGTERM');await Promise.race([exit,new Promise(resolve=>setTimeout(resolve,2000))]);}assert.ok(child.exitCode!==null||child.signalCode!==null,'Owned fixture did not exit');});return peer;
}
function candidate(){return {nodes:['ios','android'].flatMap(p=>[{key:p+'/store-screenshots',stageId:'testflight',workflow:true,needs:[]},{key:p+'/production',stageId:'production',needs:[p+'/store-screenshots']}]),commands:['ios','android'].flatMap(p=>[{id:p+'/store-screenshots',status:'succeeded',attempts:[]},{id:p+'/production',status:'pending',attempts:[]}])};}
test('one production promotion keeps both targets across real controller IPC',async t=>{const peer=await fixture(t);assert.deepEqual(await peer.call('promoteRun',[candidate()]),['ios/production','android/production']);});
test('promotion prerequisite survives real IPC with its typed safe diagnostic',async t=>{const peer=await fixture(t),run=candidate();run.commands.find(c=>c.id==='android/store-screenshots').status='interrupted';await assert.rejects(peer.call('promoteRun',[run]),e=>e.code==='PIPELINE_CONFLICT'&&e.message==='Promotion prerequisites have not completed successfully: android/store-screenshots');});
test('nonallowlisted conflict details stay hidden across controller IPC',async t=>{const peer=await fixture(t);await assert.rejects(peer.call('privateFailure'),e=>!e.code&&e.message==='Controller operation could not be confirmed; inspect saved execution evidence');});
