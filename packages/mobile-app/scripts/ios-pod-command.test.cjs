'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {iosPodCommand}=require('./ios-pod-command.cjs');
test('GUI PATH cannot override the installed pinned CocoaPods shim',()=>{
 assert.equal(iosPodCommand({home:'/Users/example',exists:p=>p==='/Users/example/.local/bin/pod'}),'/Users/example/.local/bin/pod');
});
test('without a pinned installation the normal pod retains its version check',()=>{
 assert.equal(iosPodCommand({home:'/Users/example',exists:()=>false}),'pod');
});
