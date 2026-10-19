'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {openPipelineDeviceStorage}=require('./pipeline-device-storage.cjs');
const digest=value=>crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
const identifier=value=>{if(typeof value!=='string'||!/^[a-z][a-z0-9_]{0,80}$/.test(value))throw Error('Unsupported Pipeline table or column');return '"'+value+'"';};
const privateDirectory=directory=>{const st=fs.lstatSync(directory);if(!st.isDirectory()||st.isSymbolicLink()||st.uid!==process.getuid()||(st.mode&0o077)||fs.realpathSync(directory)!==directory)throw Error('Private original Pipeline transfer directory required');};
const uuid=value=>typeof value==='string'&&/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(value);
function checkManifest(value,transferId){
 if(!value||Object.keys(value).sort().join(',')!=='alarmAt,deviceId,schema,tables,transferId,values,version'||value.version!==1||value.transferId!==transferId||value.deviceId!=='6274c588cc041450'||!Array.isArray(value.schema)||!Array.isArray(value.tables)||!Array.isArray(value.values)||value.schema.length>500||value.tables.length>100||value.values.length>1000||value.alarmAt!==null&&(!Number.isSafeInteger(value.alarmAt)||value.alarmAt<0))throw Error('Closed original Pipeline manifest required');
 if(Buffer.byteLength(JSON.stringify(value))>4*1024*1024)throw Error('Pipeline manifest exceeds bound');
 const names=new Set();for(const table of value.tables){
  if(!table||Object.keys(table).sort().join(',')!=='columns,count,name'||names.has(table.name)||!Array.isArray(table.columns)||!table.columns.length||table.columns.length>128||new Set(table.columns).size!==table.columns.length||!Number.isSafeInteger(table.count)||table.count<0)throw Error('Invalid Pipeline table manifest');
  identifier(table.name);table.columns.forEach(identifier);names.add(table.name);
 }
 if(value.tables.reduce((sum,table)=>sum+table.count,0)>1000000)throw Error('Pipeline copy exceeds the bounded move');
 const schemaNames=new Set();for(const row of value.schema){
  if(!row||Object.keys(row).sort().join(',')!=='name,sql,table_name,type'||!['table','index','trigger'].includes(row.type)||typeof row.sql!=='string'||row.sql.length>131072||schemaNames.has(row.name)||!names.has(row.table_name)||!new RegExp('^CREATE\\s+(?:UNIQUE\\s+)?'+row.type+'\\b','i').test(row.sql)||/WITHOUT\s+ROWID|AUTOINCREMENT/i.test(row.sql))throw Error('Unsupported Pipeline source schema');
  identifier(row.name);identifier(row.table_name);schemaNames.add(row.name);
 }
 if(value.schema.filter(row=>row.type==='table').length!==names.size)throw Error('Pipeline table schema mismatch');
 const keys=new Set();for(const entry of value.values){if(!Array.isArray(entry)||entry.length!==2||typeof entry[0]!=='string'||keys.has(entry[0])||entry[0].startsWith('pipeline-device:')||entry[0].startsWith('__device_')||entry[0]==='__alarm')throw Error('Invalid Pipeline stored value');keys.add(entry[0]);}
}
const cell=value=>{
 if(value===null||typeof value==='string'||typeof value==='number'&&Number.isFinite(value))return value;
 if(value&&typeof value==='object'&&Object.keys(value).join(',')==='blob'&&typeof value.blob==='string'&&/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value.blob))return Buffer.from(value.blob,'base64');
 throw Error('Unsupported Pipeline transferred cell');
};
/** The caller holds the original machine lease; this routine never executes a job. */
async function copyPipelineToDevice({directory,transferId,requestAuthority}){
 if(!uuid(transferId))throw Error('Original Pipeline transfer required');privateDirectory(directory);
 const opened=openPipelineDeviceStorage({directory}),storage=opened.storage;
 let sourceCommitted=false;
 try{
  const result=await requestAuthority({action:'manifest',transferId}),manifest=result.manifest;
  checkManifest(manifest,transferId);
  const manifestHash=digest(manifest);if(manifestHash!==result.manifestHash)throw Error('Pipeline manifest digest changed');
  const previous=await storage.get('__device_manifest');
  if(previous&&previous.hash!==manifestHash)throw Error('Original Pipeline import changed');
  storage.sql.exec('PRAGMA foreign_keys=OFF');
  if(!previous)await storage.transaction(async tx=>{
   for(const row of manifest.schema.filter(row=>row.type==='table'))tx.sql.exec(row.sql);
   await tx.put('__device_manifest',{hash:manifestHash,manifest});
   await tx.put('__device_progress',{transferId,manifestHash,chain:manifestHash,cursor:{tableIndex:0,afterRowId:null},phase:'copying',bytesCopied:Buffer.byteLength(JSON.stringify(manifest))});
  });
  let progress=await storage.get('__device_progress');
  if(!progress||progress.transferId!==transferId||progress.manifestHash!==manifestHash||!Number.isSafeInteger(progress.bytesCopied)||progress.bytesCopied<0||progress.bytesCopied>256*1024*1024)throw Error('Original Pipeline import checkpoint unavailable');
  while(progress.phase==='copying'&&progress.cursor.tableIndex<manifest.tables.length){
   const response=await requestAuthority({action:'page',transferId,chain:progress.chain,...progress.cursor}),page=response.page,table=manifest.tables[progress.cursor.tableIndex];
   if(!page||Object.keys(page).sort().join(',')!=='before,done,next,rows,table'||page.table!==table.name||JSON.stringify(page.before)!==JSON.stringify(progress.cursor)||!Array.isArray(page.rows)||page.rows.length>20||response.manifestHash!==manifestHash||digest([progress.chain,page])!==response.chain)throw Error('Original Pipeline page digest or cursor changed');
   const next=page.next;
   if(!next||Object.keys(next).sort().join(',')!=='afterRowId,tableIndex'||!Number.isSafeInteger(next.tableIndex)||!(next.tableIndex===progress.cursor.tableIndex&&Number.isSafeInteger(next.afterRowId)&&page.rows.length>0||next.tableIndex===progress.cursor.tableIndex+1&&next.afterRowId===null)||page.done!==(next.tableIndex===manifest.tables.length))throw Error('Invalid Pipeline page boundary');
   let last=progress.cursor.afterRowId;
   const statement='INSERT INTO '+identifier(table.name)+' (rowid,'+table.columns.map(identifier).join(',')+') VALUES ('+Array.from({length:table.columns.length+1},()=>'?').join(',')+')';
   const bytesCopied=progress.bytesCopied+Buffer.byteLength(JSON.stringify(page.rows));if(bytesCopied>256*1024*1024)throw Error('Pipeline copy exceeds the bounded device allocation');
   const nextProgress={...progress,chain:response.chain,cursor:next,bytesCopied};
   await storage.transaction(async tx=>{
    for(const row of page.rows){
     if(!row||Object.keys(row).sort().join(',')!=='rowId,values'||!Number.isSafeInteger(row.rowId)||last!==null&&row.rowId<=last||!Array.isArray(row.values)||row.values.length!==table.columns.length)throw Error('Invalid preserved Pipeline row');
     tx.sql.exec(statement,row.rowId,...row.values.map(cell));last=row.rowId;
    }
    if(next.tableIndex===progress.cursor.tableIndex&&last!==next.afterRowId)throw Error('Pipeline page row boundary changed');
    await tx.put('__device_progress',nextProgress);
   });progress=nextProgress;
  }
  if(progress.phase==='copying'){
   await storage.transaction(async tx=>{
    for(const table of manifest.tables){const row=tx.sql.exec('SELECT COUNT(*) AS count FROM '+identifier(table.name)).one();if(row.count!==table.count)throw Error('Pipeline import table count mismatch');}
    for(const row of manifest.schema.filter(row=>row.type!=='table'))tx.sql.exec(row.sql);
    if(tx.sql.exec('PRAGMA foreign_key_check').toArray().length)throw Error('Pipeline imported references are invalid');
    await tx.put(Object.fromEntries(manifest.values));
    if(manifest.alarmAt!==null)await tx.setAlarm(manifest.alarmAt);
    progress={...progress,phase:'staged'};await tx.put('__device_progress',progress);
   });
  }
  storage.sql.exec('PRAGMA foreign_keys=ON');
  const authority=await requestAuthority({action:'activate',transferId,manifestHash,chain:progress.chain});
  if(authority.location!=='device'||authority.epoch!==transferId||authority.manifestHash!==manifestHash)throw Error('Original Pipeline authority commit is unconfirmed');
  sourceCommitted=true;progress={...progress,phase:'committed'};await storage.put('__device_progress',progress);
  return {epoch:transferId,manifestHash,chain:progress.chain,tableCount:manifest.tables.length};
 }catch(error){
  // The authority endpoint permits abort only before its atomic commit. A lost
  // commit response can never resume the archived cloud scheduler.
  if(!sourceCommitted)try{await requestAuthority({action:'abort',transferId});}catch{}
  throw error;
 }finally{opened.close();}
}
module.exports={copyPipelineToDevice,checkManifest};
