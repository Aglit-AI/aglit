'use strict';
// Owner-authorized retirement only: never provisions a Cloudflare resource.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {resolveCloudflareDeployToken}=require('./cloudflare-deploy-auth.cjs');
const accountId='8ccd8a0c0c37fbe50594937c55680004',namespaceId='99aecf1a9c394b069baf7342883406de';
const durableNamespaceId='0895ef2b9a044393b4688e4cca3c4200',objectId='bf2c3aee6e6cca59a7c13e65a052a8900e24b1e6bcb51183630e52f58a9d63de';
const prefixes=['package-cd:','package-cd-build:','package-cd-gate:','package-cd-recovery:','package-cd-credential:','pipeline-run:','pipeline-run-index:','pipeline-current:','pipeline-log:'];
const allowed=key=>typeof key==='string'&&prefixes.some(prefix=>key.startsWith(prefix));
const digest=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
const canonical=value=>JSON.stringify(value,(_key,item)=>item&&typeof item==='object'&&!Array.isArray(item)?Object.fromEntries(Object.entries(item).sort(([a],[b])=>a<b?-1:a>b?1:0)):item);
const need=(value,message)=>{if(!value)throw Error(message);};
const identifier=name=>{need(typeof name==='string'&&/^[A-Za-z_][A-Za-z0-9_]*$/.test(name),'Unsupported archive SQL identifier');return '"'+name+'"';};
function privateDirectory(directory){
 need(path.isAbsolute(directory)&&path.resolve(directory)===directory,'Canonical private archive path required');
 fs.mkdirSync(directory,{recursive:true,mode:0o700});const stat=fs.lstatSync(directory);
 need(stat.isDirectory()&&!stat.isSymbolicLink()&&fs.realpathSync(directory)===directory&&(process.platform==='win32'||stat.uid===process.getuid()&&!(stat.mode&0o077)),'Private archive directory required');
}
function write(directory,name,value){const bytes=Buffer.from(JSON.stringify(value));need(bytes.length<=128*1024*1024,'Archive exceeds bound');const file=path.join(directory,name);fs.writeFileSync(file,bytes,{flag:'wx',mode:0o600});return {file:name,sha256:digest(bytes),bytes:bytes.length};}
async function session(){
 const token=resolveCloudflareDeployToken(),base='https://api.cloudflare.com/client/v4/accounts/'+accountId;
 async function api(suffix,body,method=body?'POST':'GET'){
  const result=await fetch(base+suffix,{method,headers:{Authorization:'Bearer '+token,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{}),redirect:'error',signal:AbortSignal.timeout(30000)});
  const text=await result.text();need(Buffer.byteLength(text)<=128*1024*1024,'Cloud archive response exceeds bound');
  let parsed;try{parsed=JSON.parse(text);}catch{throw Error('Cloud archive response unavailable');}
  need(result.ok&&parsed.success===true,'Cloud archive request failed ('+result.status+')');return parsed;
 }
 const kv='/storage/kv/namespaces/'+namespaceId;
 async function keys(){const output=[];for(const prefix of prefixes){let cursor;do{const result=await api(kv+'/keys?'+new URLSearchParams({prefix,limit:'1000',...(cursor?{cursor}:{})}));need(Array.isArray(result.result)&&result.result.every(row=>allowed(row.name)&&row.name.startsWith(prefix)),'Archive key scope differs');output.push(...result.result);need(output.length<=20000,'Archive key bound exceeded');const next=result.result_info?.cursor;need(!next||next!==cursor,'Archive cursor did not advance');cursor=next;}while(cursor);}return output.sort((a,b)=>a.name.localeCompare(b.name));}
 async function sql(statement){need(/^(SELECT|PRAGMA table_info\()/i.test(statement),'Read-only archive SQL required');const result=await api('/workers/durable_objects/namespaces/'+durableNamespaceId+'/query/v2',{queries:[{sql:statement}],durable_object_id:objectId});const query=result.result?.results?.[0];need(query&&Array.isArray(query.columns)&&Array.isArray(query.rows),'SQL archive result unavailable: '+statement.slice(0,120)+' '+JSON.stringify(result.result?.error||result.result?.errors||query?.error||null));return query;}
 return {api,keys,sql,kv};
}
async function exportArchive(directory){
 privateDirectory(directory);const io=await session(),listed=await io.keys(),records=[];
 for(let at=0;at<listed.length;at+=100){const batch=listed.slice(at,at+100),response=await io.api(io.kv+'/bulk/get',{keys:batch.map(row=>row.name),type:'text'});const values=response.result?.values;need(values&&batch.every(row=>Object.hasOwn(values,row.name)),'Archive KV batch incomplete');for(const row of batch){const value=values[row.name];need(value===null||typeof value==='string','Archive KV encoding differs');records.push({...row,value});}}
 need(canonical(await io.keys())===canonical(listed),'Cloud Pipeline keys changed during export');
 const schema=await io.sql('SELECT name,type,sql FROM sqlite_master WHERE sql IS NOT NULL ORDER BY type,name');
 // Provider-internal KV tables are intentionally inaccessible to SQL. Export
 // their application values through the authenticated original Worker instead.
 const tables=schema.rows.filter(row=>row[1]==='table'&&!row[0].startsWith('_cf_')),exported=[];let total=0;
 for(const [name]of tables){
  const columns=(await io.sql('PRAGMA table_info('+identifier(name)+')')).rows.map(row=>row[1]);need(columns.length>0&&columns.length<=128,'Archive columns exceed bound');
  const count=(await io.sql('SELECT COUNT(*) AS count FROM '+identifier(name))).rows[0]?.[0];need(Number.isSafeInteger(count)&&count>=0&&count<=1000000,'Archive row count exceeds bound');
  const rows=[];for(let at=0;at<count;at+=100){const query=await io.sql('SELECT '+columns.map(column=>'quote('+identifier(column)+')').join(',')+' FROM '+identifier(name)+' LIMIT 100 OFFSET '+at);need(query.rows.length===Math.min(100,count-at)&&query.rows.every(row=>row.length===columns.length&&row.every(value=>typeof value==='string')),'Archive SQL page incomplete');rows.push(...query.rows);}
  need((await io.sql('SELECT COUNT(*) AS count FROM '+identifier(name))).rows[0]?.[0]===count,'Cloud Pipeline table changed during export');
  exported.push({name,columns,rows});total+=count;
 }
 const exportedAt=new Date().toISOString();
 const kvFile=write(directory,'kv.json',{version:1,accountId,namespaceId,exportedAt,records});
 const sqlFile=write(directory,'durable-object.json',{version:1,accountId,namespaceId:durableNamespaceId,objectId,exportedAt,schema: schema.rows,tables:exported});
 const receipt={version:1,exportedAt,accountId,namespaceId,durableNamespaceId,objectId,files:[kvFile,sqlFile],keys:records.length,tables:exported.length,rows:total};
 write(directory,'manifest.json',receipt);return receipt;
}
async function deleteKv(directory){
 privateDirectory(directory);const manifest=JSON.parse(fs.readFileSync(path.join(directory,'manifest.json'))),record=manifest.files?.find(row=>row.file==='kv.json');need(manifest.version===1&&manifest.namespaceId===namespaceId&&manifest.durableNamespaceId===durableNamespaceId&&record,'Original retirement manifest required');
 need(manifest.files.length===3&&manifest.files.some(row=>row.file==='durable-object-kv.json'),'Preserve original Durable Object application values before deleting cloud records');
 for(const row of manifest.files){need(['kv.json','durable-object.json','durable-object-kv.json'].includes(row.file)&&digest(fs.readFileSync(path.join(directory,row.file)))===row.sha256,'Retirement archive changed');}
 const backup=JSON.parse(fs.readFileSync(path.join(directory,'kv.json')));need(backup.version===1&&backup.namespaceId===namespaceId&&backup.records.every(row=>allowed(row.name)),'Retirement archive scope differs');
 const io=await session(),settings=await io.api('/workers/scripts/aglit-public-api/settings');need(!settings.result.bindings.some(row=>row.name==='PIPELINE_STATE'),'Remove the cloud Pipeline binding before deleting its KV records');
 const namespaces=await io.api('/workers/durable_objects/namespaces');need(!namespaces.result.some(row=>row.id===durableNamespaceId),'Retire the archived Pipeline Durable Object before deleting its KV mirrors');
 const current=await io.keys(),known=new Map(backup.records.map(row=>[row.name,row]));need(current.every(row=>known.has(row.name)),'New cloud Pipeline keys appeared after archival');
 // Preserve concurrent changes: freshly read every value before deleting a batch.
 let deleted=0;for(let at=0;at<current.length;at+=100){const batch=current.slice(at,at+100),values=(await io.api(io.kv+'/bulk/get',{keys:batch.map(row=>row.name),type:'text'})).result.values;need(batch.every(row=>values[row.name]===known.get(row.name).value),'Cloud Pipeline value changed after archival');await io.api(io.kv+'/bulk',batch.map(row=>row.name),'DELETE');deleted+=batch.length;}
 need((await io.keys()).length===0,'Cloud Pipeline keys were recreated; retire the remaining caller');return {deleted,sharedNamespacePreserved:true};
}
async function completeApplicationKv(directory,download){
 privateDirectory(directory);need(path.isAbsolute(download),'Original private archive download required');
 const bytes=fs.readFileSync(download);need(bytes.length<=4*1024*1024,'Application archive exceeds bound');const value=JSON.parse(bytes);
 need(value.version===1&&value.namespaceId===durableNamespaceId&&value.objectName==='pipeline-v1'&&(value.alarmAt===null||Number.isSafeInteger(value.alarmAt)&&value.alarmAt>=0)&&Array.isArray(value.values)&&value.values.length<1000,'Original application archive scope differs');
 const keys=new Set();for(const row of value.values){need(Array.isArray(row)&&row.length===2&&typeof row[0]==='string'&&!keys.has(row[0]),'Application archive keys differ');keys.add(row[0]);}
 const manifestFile=path.join(directory,'manifest.json'),manifest=JSON.parse(fs.readFileSync(manifestFile));need(manifest.version===1&&manifest.durableNamespaceId===durableNamespaceId&&manifest.files.length===2,'Original SQL/KV archive manifest required');
 for(const row of manifest.files)need(['kv.json','durable-object.json'].includes(row.file)&&digest(fs.readFileSync(path.join(directory,row.file)))===row.sha256,'Retirement archive changed');
 manifest.files.push(write(directory,'durable-object-kv.json',value));manifest.applicationValues=value.values.length;
 const temporary=manifestFile+'.'+process.pid+'.tmp';fs.writeFileSync(temporary,JSON.stringify(manifest),{flag:'wx',mode:0o600});fs.renameSync(temporary,manifestFile);return {complete:true,applicationValues:value.values.length};
}
if(require.main===module){const [action,directory,download]=process.argv.slice(2);if(!['export','complete-kv','delete-kv'].includes(action)||!directory)throw Error('Use export <private-directory>, complete-kv <private-directory> <download>, or delete-kv <verified-private-directory>');(action==='export'?exportArchive(directory):action==='complete-kv'?completeApplicationKv(directory,download):deleteKv(directory)).then(result=>console.log(JSON.stringify(result))).catch(error=>{console.error(error.message);process.exitCode=1;});}
module.exports={exportArchive,completeApplicationKv,deleteKv,prefixes};
