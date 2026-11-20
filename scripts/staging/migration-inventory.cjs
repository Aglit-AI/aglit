#!/usr/bin/env node
'use strict';
// Read-only metadata inventory. This is not an export or a consistent backup.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {DatabaseSync}=require('node:sqlite');
function inventory(root){
 const original=fs.lstatSync(root);
 if(!original.isDirectory()||original.isSymbolicLink()||fs.realpathSync(root)!==root||original.uid!==process.getuid())throw Error('Original private storage directory required');
 const result={version:1,consistentSnapshot:false,stores:{},databaseSchemas:[],limits:{files:5000,databases:40,depth:8}};
 let files=0,databases=0;
 const schemas=new Map();
 function visit(directory,store,depth){
  const directoryStat=fs.lstatSync(directory);
  if(!directoryStat.isDirectory()||directoryStat.isSymbolicLink()||directoryStat.uid!==process.getuid())throw Error('Unexpected storage directory');
  if(depth>result.limits.depth)throw Error('Inventory depth limit exceeded');
  for(const entry of fs.readdirSync(directory,{withFileTypes:true})){
   const file=path.join(directory,entry.name),stat=fs.lstatSync(file);
   if(stat.isSymbolicLink()||stat.uid!==process.getuid())throw Error('Unexpected storage ownership or link');
   if(stat.isDirectory()){
    if(entry.name==='blobs'){store.blobDirectoryEntries=(store.blobDirectoryEntries||0)+fs.readdirSync(file).length;store.blobContentsInspected=false;continue;}
    visit(file,store,depth+1);continue;
   }
   if(!stat.isFile())throw Error('Unexpected storage entry');
   if(++files>result.limits.files)throw Error('Inventory file limit exceeded');
   store.files++;store.bytes+=stat.size;
   if(!/\.(sqlite|sqlite3|db)$/.test(entry.name))continue;
   if(++databases>result.limits.databases)throw Error('Database inspection limit exceeded');
   store.databases++;
   const database=new DatabaseSync(file,{readOnly:true});
   try{
    database.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=1000');
    const tables=database.prepare("SELECT name FROM sqlite_schema WHERE type='table' ORDER BY name LIMIT 101").all();
    if(tables.length>100)throw Error('Schema inspection limit exceeded');
    if(tables.some(({name})=>name==='_mf_entries'))store.kvRecords=(store.kvRecords||0)+database.prepare('SELECT COUNT(*) AS count FROM _mf_entries').get().count;
    if(tables.some(({name})=>name==='_mf_objects')){
     const objects=database.prepare('SELECT COUNT(*) AS count,COALESCE(SUM(size),0) AS bytes FROM _mf_objects').get();
     store.objectRecords=(store.objectRecords||0)+objects.count;store.referencedObjectBytes=(store.referencedObjectBytes||0)+objects.bytes;
    }
    const schema=tables.map(({name})=>({table:name,columns:database.prepare('SELECT name,type FROM pragma_table_info(?) ORDER BY cid').all(name)}));
    const signature=JSON.stringify(schema),known=schemas.get(signature);
    if(known)known.databases++;else schemas.set(signature,{databases:1,tables:schema});
   }finally{database.close();}
  }
 }
 for(const name of ['kv','r2','do']){
  const directory=path.join(root,name),store={present:fs.existsSync(directory),files:0,bytes:0,databases:0};
  result.stores[name]=store;
  if(store.present)visit(directory,store,0);
 }
 result.databaseSchemas=[...schemas.values()];
 return result;
}
if(require.main===module||process.argv[1]==='-'){
 try{console.log(JSON.stringify(inventory(path.join(os.homedir(),'.aglit-ai/staging/server')),null,2));}
 catch(error){
  const messages=['Original private storage directory required','Unexpected storage directory','Inventory depth limit exceeded','Unexpected storage ownership or link','Unexpected storage entry','Inventory file limit exceeded','Database inspection limit exceeded','Schema inspection limit exceeded'];
  console.error('Storage inventory failed: '+(messages.includes(error.message)?error.message:typeof error.code==='string'?error.code:'inventory_check_failed')+'. No record values were emitted.');process.exitCode=1;
 }
}
module.exports={inventory};
