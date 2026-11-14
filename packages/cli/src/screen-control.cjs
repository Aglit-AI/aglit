'use strict';
const path=require('node:path');
const {descriptor}=require('./screen-control-identity.cjs');
function inspectScreenControl(state,environment,platform=process.platform){
 const identity=descriptor(environment);
 if(state?.running!==true||!Number.isSafeInteger(state.pid)||state.pid<=1)throw Error('The original Desktop runtime is not running. Start it with aglit ui, then retry Screen Control.');
 const base={environment,deviceId:state.deviceId||null,component:identity};
 if(platform!=='darwin')return {...base,supported:false,ready:false,reason:'macos-permission-component-not-applicable'};
 const permissions=state.permissions?.permissions||state.permissions;
 const owner=permissions?.permissionOwner;
 const valid=permissions?.supported===true&&owner?.environment===identity.environment&&owner.appId===identity.appId&&owner.productName===identity.productName&&
  typeof owner.bundlePath==='string'&&path.posix.isAbsolute(owner.bundlePath)&&path.posix.basename(owner.bundlePath)===identity.productName+'.app'&&Number.isSafeInteger(owner.servicePid)&&owner.servicePid>1;
 if(!valid)return {...base,supported:true,ready:false,requiresUpdate:true,reason:'screen-control-identity-unavailable',nextAction:'Run aglit update for this environment, then aglit screen-control setup.'};
 const screenRecording=permissions.screenRecording,accessibility=permissions.accessibility;
 const ready=screenRecording==='granted'&&accessibility==='granted';
 return {...base,supported:true,ready,permissionOwner:{...identity,bundlePath:owner.bundlePath,servicePid:owner.servicePid},screenRecording,accessibility,
  ...(ready?{}:{nextAction:'Run aglit screen-control setup and approve the displayed Screen Control permissions in System Settings.'})};
}
async function screenControlCommand(control,action,{environment,platform=process.platform}={}){
 if(!['status','setup'].includes(action))throw Error('Use aglit screen-control status|setup [--json].');
 descriptor(environment);
 const before=await control('status'),initial=inspectScreenControl(before,environment,platform);
 if(action==='status'||!initial.supported||initial.requiresUpdate||initial.ready)return initial;
 await control('permissions');
 const after=await control('status');
 if(after.pid!==before.pid||after.deviceId!==before.deviceId||after.email!==before.email)throw Error('The original runtime, account or device changed during permission setup; retry after verifying its owner.');
 return inspectScreenControl(after,environment,platform);
}
module.exports={inspectScreenControl,screenControlCommand};
