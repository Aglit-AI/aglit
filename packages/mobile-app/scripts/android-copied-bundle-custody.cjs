'use strict';
// Immediate original-producer witness only. No Store or retirement authority.
const path=require('node:path');
const {execFileSync}=require('node:child_process');
const custody=require('./package-receipt-custody.cjs');
const POLICY='original-android-copied-bundle-custody-v1';
const native=path.join(__dirname,'android-copied-bundle-custody.py');
const need=(value,message)=>{if(!value)throw Error(message);};
function command(args){
 need(process.platform==='darwin','Original Darwin Android producer required');
 return JSON.parse(execFileSync('/usr/bin/python3',[native,...args],{encoding:'utf8',timeout:240000,maxBuffer:1024*1024,stdio:['ignore','pipe','pipe'],env:{...process.env,GIT_NO_LAZY_FETCH:'1',GIT_OPTIONAL_LOCKS:'0'}}));
}
function originalOwner(){
 const value=command(['owner']),owner=value?.owner;
 need(value?.policy===POLICY&&Object.keys(value).sort().join(',')==='owner,policy'&&owner&&Object.keys(owner).sort().join(',')==='pgid,pid,ppid,startMicroseconds,startSeconds,uid'&&owner.pid===process.pid&&owner.ppid===process.ppid&&owner.uid===process.getuid()&&Number.isSafeInteger(owner.pgid)&&owner.pgid>0&&/^[1-9][0-9]*$/.test(owner.startSeconds)&&/^(?:0|[1-9][0-9]{0,5})$/.test(owner.startMicroseconds),'Exact original Android native owner required');
 return value;
}
function seal({operation}){
 need(path.isAbsolute(operation)&&path.basename(operation)==='operation.json','Original Android operation required');
 const original=custody.read(operation);need(original,'Original Android operation unavailable');
 const op=JSON.parse(original.bytes);
 need(op.platform==='android'&&op.owner?.pid===process.pid&&op.state==='built','Actual successful original Android producer required');
 const value=command(['--operation',path.dirname(operation),'seal']);
 need(value&&Object.keys(value).sort().join(',')==='nativeDescendantClosureVerified,nativeTreeSchema,operationId,policy,sealSha256,sourceRetirementAuthorized,state,version,witness,witnessSha256'&&value.state==='captured'&&value.version===1&&value.nativeTreeSchema==='aglit-native-output-tree-custody-v1'&&value.policy===POLICY&&value.operationId===op.id&&value.sourceRetirementAuthorized===false&&value.nativeDescendantClosureVerified===false&&/^[a-f0-9]{64}$/.test(value.witnessSha256)&&/^[a-f0-9]{64}$/.test(value.sealSha256)&&value.witness===path.join(path.dirname(operation),'copied-android-bundle-witness.json'),'Original Android native witness differs');
 const summary=custody.read(path.join(path.dirname(operation),'copied-android-bundle-seal.json'));
 const {sealSha256,...record}=value;
 const saved=summary&&JSON.parse(summary.bytes);
 need(summary?.sha256===sealSha256&&saved&&Object.keys(saved).sort().join(',')===Object.keys(record).sort().join(',')&&Object.keys(record).every(key=>saved[key]===record[key]),'Original Android seal bytes differ');
 const next=custody.read(operation);need(next&&next.bytes.equals(original.bytes)&&next.stamp===original.stamp,'Original Android producer changed during capture');
 return value;
}
module.exports={originalOwner,seal,POLICY};
