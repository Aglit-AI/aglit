'use strict';
const registry=require('./data/managed-device-registry.json');
const workspaces=require('./data/generated-enterprise-workspaces.json');
const catalog=require('./data/registered-device-catalog.json');
function withoutSecrets(value){
 if(Array.isArray(value))return value.map(withoutSecrets);
 if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).filter(([key])=>!/(password|passcode|secret|token|private.?key|api.?key|credential)/i.test(key)).map(([key,value])=>[key,withoutSecrets(value)]));
 return value;
}
/** Export only the installed device's team. This is setup data, never a code artifact. */
function runtimeDeviceData(deviceId){
 if(!/^[a-f0-9]{16}$/.test(deviceId))throw Error('Invalid managed device');
 const matches=workspaces.workspaces.flatMap(workspace=>(workspace.employeeTeams||[]).filter(team=>[team.managerDeviceId,...team.icDeviceIds].includes(deviceId)).map(team=>({workspace,team})));
 if(matches.length!==1)throw Error('Unique managed team required');
 const {workspace,team}=matches[0],ids=new Set([team.managerDeviceId,...team.icDeviceIds]);
 const assignments=(workspace.deviceAssignments||[]).filter(entry=>ids.has(entry.primaryLaptopDeviceId)).map(entry=>({agentId:entry.agentId,primaryLaptopDeviceId:entry.primaryLaptopDeviceId,primaryLaptopPublicKey:entry.primaryLaptopPublicKey,workspaceId:entry.workspaceId}));
 const selected=registry.filter(entry=>ids.has(entry.deviceId)).map(entry=>withoutSecrets({deviceId:entry.deviceId,deviceName:entry.deviceName,platform:entry.platform,runtimeTarget:entry.runtimeTarget,sourceAccess:entry.sourceAccess,tags:entry.tags,deviceIdentity:entry.deviceIdentity,remoteAccess:entry.remoteAccess,remoteAccessAllowedEmailPatterns:[],workspaces:entry.workspaces?.map(value=>({primaryAssistantAgentId:value.primaryAssistantAgentId}))}));
 if(!selected.some(entry=>entry.deviceId===deviceId&&entry.deviceIdentity?.publicKey))throw Error('Managed identity missing');
 const workspaceIds=new Set([workspace.id,...assignments.map(entry=>entry.workspaceId)].filter(Boolean));
 const devices=catalog.devices.filter(entry=>ids.has(entry.descriptor.deviceId)||(entry.workspaceIds||[]).some(id=>workspaceIds.has(id)));
 const runtimeIds=new Set(devices.map(entry=>entry.descriptor.deviceId));
 const result={version:1,deviceId,registry:selected,workspaces:{companies:[],workspaces:[{companyId:workspace.companyId,employeeTeams:[team],deviceAssignments:assignments,retiredEmployeeDeviceIds:(workspace.retiredEmployeeDeviceIds||[]).filter(id=>ids.has(id))}],workspaceIdByVanityToken:{}},catalog:withoutSecrets({devices,runtimeRegistrations:catalog.runtimeRegistrations.filter(entry=>runtimeIds.has(entry.deviceId))})};
 if(Buffer.byteLength(JSON.stringify(result))>128000)throw Error('Managed setup data exceeds budget');
 return withoutSecrets(result);
}
module.exports={runtimeDeviceData};
