'use strict';
const folderWorkspace=record=>record.folder.role==='follow' ? record.folder.source?.workspace_id ?? record.scope.workspaceId : record.scope.workspaceId;
const key=scope=>JSON.stringify([scope.ownerId,scope.deviceId,scope.employeeId,scope.employeeId,scope.workspaceId??null]);
function managementRecords(records,scope){return records.filter(record=>record.scope.ownerId===scope.ownerId&&record.scope.deviceId===scope.deviceId&&record.scope.employeeId===scope.employeeId&&folderWorkspace(record)===scope.workspaceId&&(record.employeeId===scope.employeeId||Boolean(record.folder.account_group_id)));}
function configurationBatches(records,scope,folders,config){
 const before=managementRecords(records,scope),selected=new Set(before),batches=new Map();
 const add=target=>{const id=key(target);if(!batches.has(id))batches.set(id,{scope:target,folders:records.filter(record=>key(record.scope)===id&&!selected.has(record)).map(record=>config(record.folder))});return batches.get(id);};
 add(scope);for(const record of before)add(record.scope);
 for(const folder of folders){const original=before.find(record=>record.folder.id===folder.id&&record.folder.account_group_id===folder.account_group_id);add(original?.scope??scope).folders.push(folder);}
 return {before,batches:[...batches.values()]};
}
module.exports={folderWorkspace,managementRecords,configurationBatches};
