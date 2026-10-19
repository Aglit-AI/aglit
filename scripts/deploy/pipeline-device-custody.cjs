'use strict';
const crypto=require('node:crypto');
const hash=value=>crypto.createHash('sha256').update(value).digest('hex');
// Logical snapshots include every retained table and row, rather than live
// SQLite/WAL bytes. Only the engine pointer and this operation's receipt are
// excluded; each is independently bound by the maintenance intent.
function custody(sql,operationId=null,names){
 const definitions=sql.exec("SELECT name,sql FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").toArray();
 if(definitions.length>256||names&&names.some(name=>!definitions.some(row=>row.name===name)))throw Error('Original bounded tables required');
 let rows=0,bytes=0;
 const tables=definitions.filter(row=>!names||names.includes(row.name)).map(definition=>{
  const name=definition.name,quoted='"'+name.replace(/"/g,'""')+'"',digests=[];let tableBytes=0;
  const engineMetadata=name==='_pipeline_values'&&operationId!==null;
  const query='SELECT * FROM '+quoted+(engineMetadata?" WHERE key NOT IN ('__device_engine',?)":'');
  for(const row of sql.exec(query,...(engineMetadata?['__device_engine_recovery:'+operationId]:[]))){
   const value=JSON.stringify(row),size=Buffer.byteLength(value);
   if(++rows>1000000||(bytes+=size)>256*1024*1024)throw Error('Original custody exceeds its bound');
   tableBytes+=size;digests.push(hash(value));
  }
  return {name,schemaSha256:hash(definition.sql),sha256:hash(digests.sort().join('\n')),rows:digests.length,bytes:tableBytes};
 });
 return {version:1,tables,sha256:hash(JSON.stringify(tables))};
}
function readonlyCustody(file,operationId){
 const {DatabaseSync}=require('node:sqlite'),db=new DatabaseSync(file,{readOnly:true});
 try{db.exec('BEGIN');return custody({exec(query,...args){const statement=db.prepare(query);return Object.assign(statement.iterate(...args),{toArray(){return [...this];}});}},operationId);}
 finally{db.close();}
}
module.exports={custody,readonlyCustody};
