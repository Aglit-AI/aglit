'use strict';
const fs=require('node:fs'),path=require('node:path');
const {DatabaseSync}=require('node:sqlite');

// This adapter runs the existing Pipeline engine on its original device. Cloud
// billing cursor counters deliberately remain unavailable for local SQLite.
function openPipelineDeviceStorage({directory}){
 if(!path.isAbsolute(directory)||fs.realpathSync(directory)!==directory)throw Error('Canonical Pipeline service directory required');
 const parent=fs.lstatSync(directory);
 if(!parent.isDirectory()||parent.isSymbolicLink()||parent.uid!==process.getuid()||(parent.mode&0o077))throw Error('Private original Pipeline service directory required');
 const openDatabase=name=>{
  const file=path.join(directory,name);
  try{const fd=fs.openSync(file,fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_WRONLY|(fs.constants.O_NOFOLLOW||0),0o600);fs.closeSync(fd);}catch(error){if(error.code!=='EEXIST')throw error;}
  const before=fs.lstatSync(file);
  if(!before.isFile()||before.isSymbolicLink()||before.nlink!==1||before.uid!==process.getuid()||(before.mode&0o077))throw Error('Private Pipeline database required');
  const db=new DatabaseSync(file),after=fs.lstatSync(file);
  if(['dev','ino','uid','mode','nlink'].some(key=>before[key]!==after[key])){db.close();throw Error('Pipeline database changed during open');}
  return db;
 };
 // A separate SQLite exclusive transaction is an OS-owned lifetime lock. It is
 // released on process death/reboot and never requires clearing another PID.
 const owner=openDatabase('controller-owner.sqlite');
 try{owner.exec('PRAGMA busy_timeout=0; BEGIN EXCLUSIVE');}catch(error){owner.close();throw Error('The original Pipeline service already has an owner');}
 let db;
 try{db=openDatabase('controller.sqlite');db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS _pipeline_values(key TEXT PRIMARY KEY,value TEXT NOT NULL)');}
 catch(error){owner.close();throw error;}
 let closed=false,sequence=0,alarmHandler,timer;
 const assertOpen=()=>{if(closed)throw Error('Pipeline service storage is closed');};
 const unavailable=()=>{throw Error('Cloudflare SQL billing counters are unavailable on device-local SQLite');};
 function cursor(iterator,columns=[]){
  return {next:()=>iterator.next(),[Symbol.iterator](){return this;},return(){return iterator.return?.()??{done:true};},
   toArray(){return [...this];},one(){const rows=[...this];if(rows.length!==1)throw Error('Expected exactly one Pipeline row');return rows[0];},
   get columnNames(){return columns;},get rowsRead(){return unavailable();},get rowsWritten(){return unavailable();}};
 }
 const sql={exec(query,...bindings){
  assertOpen();
  // Existing migrations use multi-statement CREATE/DROP scripts. Data queries
  // retain prepared bindings; none are interpolated into SQL text.
  if(!bindings.length&&/^\s*(?:CREATE|DROP)\b/i.test(query)){db.exec(query);return cursor([][Symbol.iterator]());}
  const statement=db.prepare(query),columns=statement.columns().map(column=>column.name);
  if(!columns.length){statement.run(...bindings);return cursor([][Symbol.iterator]());}
  return cursor(statement.iterate(...bindings),columns);
 }};
 const values={
  async get(key){assertOpen();const row=db.prepare('SELECT value FROM _pipeline_values WHERE key=?').get(key);return row?JSON.parse(row.value):undefined;},
  async put(key,value){assertOpen();const entries=typeof key==='string'?[[key,value]]:Object.entries(key);return transactionSync(()=>{for(const[k,v]of entries){const encoded=JSON.stringify(v);if(encoded===undefined)throw Error('Serializable Pipeline state required');db.prepare('INSERT INTO _pipeline_values VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(k,encoded);}});},
  async delete(key){assertOpen();return db.prepare('DELETE FROM _pipeline_values WHERE key=?').run(key).changes>0;},
 };
 function transactionSync(work){
  assertOpen();const savepoint='pipeline_'+ ++sequence;db.exec('SAVEPOINT '+savepoint);
  try{const value=work();if(value&&typeof value.then==='function')throw Error('Synchronous Pipeline transaction required');db.exec('RELEASE '+savepoint);return value;}
  catch(error){db.exec('ROLLBACK TO '+savepoint+'; RELEASE '+savepoint);throw error;}
  finally{schedule();}
 }
 async function transaction(work){
  assertOpen();const savepoint='pipeline_'+ ++sequence;db.exec('SAVEPOINT '+savepoint);
  try{const result=await work(storage);db.exec('RELEASE '+savepoint);return result;}
  catch(error){db.exec('ROLLBACK TO '+savepoint+'; RELEASE '+savepoint);throw error;}
  finally{schedule();}
 }
 const alarm=()=>{const row=db.prepare("SELECT value FROM _pipeline_values WHERE key='__alarm'").get();return row?JSON.parse(row.value):null;};
 function schedule(){
  clearTimeout(timer);if(!alarmHandler||closed)return;const at=alarm();if(at===null)return;
  timer=setTimeout(()=>{timer=undefined;if(closed)return;if(Date.now()<at||alarm()!==at)return schedule();
   db.prepare("DELETE FROM _pipeline_values WHERE key='__alarm' AND value=?").run(JSON.stringify(at));
   void Promise.resolve().then(()=>alarmHandler()).catch(()=>{if(!closed&&alarm()===null)void storage.setAlarm(Date.now()+1000);});
  },Math.max(0,Math.min(2147483647,at-Date.now())));timer.unref?.();
 }
 const storage={sql,...values,transactionSync,transaction,async getAlarm(){assertOpen();return alarm();},async setAlarm(at){assertOpen();if(!Number.isSafeInteger(at)||at<0)throw Error('Valid Pipeline alarm required');await values.put('__alarm',at);schedule();},async deleteAlarm(){assertOpen();await values.delete('__alarm');clearTimeout(timer);}};
 return {storage,startAlarms(handler){assertOpen();if(alarmHandler)throw Error('Pipeline alarms already have an owner');alarmHandler=handler;schedule();},
  pauseAlarms(){clearTimeout(timer);alarmHandler=undefined;},
  close(){if(closed)return;closed=true;clearTimeout(timer);try{db.close();}finally{owner.close();}},
 };
}
module.exports={openPipelineDeviceStorage};
