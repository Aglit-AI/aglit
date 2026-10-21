'use strict';
// Private durable metadata only. This ledger neither admits a native process
// nor proves an original physical owner, source, grant, input or task handoff.
const fs=require('node:fs'),path=require('node:path');
const {randomUUID,createHash}=require('node:crypto');
const {DatabaseSync}=require('node:sqlite');
const {pipelineHostCommandDigest}=require('@aglit-ai/host-setup-shared/pipeline-command');
const privateWindows=require('../../../scripts/deploy/pipeline-windows-private.cjs');
const uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/,sha256=/^[a-f0-9]{64}$/;
const hash=value=>createHash('sha256').update(value).digest('hex');
const identity=stat=>[stat.dev,stat.ino,stat.nlink].map(String).join(':');
function closed(value,keys){return value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).length===keys.length&&keys.every(key=>Object.hasOwn(value,key));}
function commandBytes(command){
 if(!closed(command,['receiptId','admissionSha256','authorization','admission'])||!uuid.test(command.receiptId||'')||!sha256.test(command.admissionSha256||'')||
  !closed(command.authorization,['id','sourceDeviceId','sourcePipelineId','repositoryUrl','branch','configPath','workspaceId','actorEmail','sourceKeyFingerprint','targetDeviceId','createdAt'])||
  !closed(command.admission,['authorizationId','pipelineId','runId','nodeKey','sourceCommit','configRevision','kind','sourceAttemptId','command','scriptSha256'])||
  command.admission.kind!=='command'||command.authorization.id!==command.admission.authorizationId||command.authorization.sourcePipelineId!==command.admission.pipelineId||
  command.authorization.sourceDeviceId===command.authorization.targetDeviceId||!/^[a-f0-9]{16}$/.test(command.authorization.sourceDeviceId)||!/^[a-f0-9]{16}$/.test(command.authorization.targetDeviceId)||
  !uuid.test(command.admission.authorizationId)||!uuid.test(command.admission.runId)||!uuid.test(command.admission.sourceAttemptId)||!sha256.test(command.authorization.sourceKeyFingerprint)||
  !/^[a-f0-9]{40}$/.test(command.admission.sourceCommit)||!sha256.test(command.admission.configRevision)||!sha256.test(command.admission.scriptSha256)||
  !/^[a-z0-9][a-z0-9:-]{0,127}$/.test(command.admission.command)||pipelineHostCommandDigest(command)!==command.admissionSha256)throw Error('Closed immutable physical command metadata required');
 const bytes=JSON.stringify(command);
 if(Buffer.byteLength(bytes)>32768)throw Error('Physical command metadata exceeds bound');
 return bytes;
}
function immutable(value){if(value&&typeof value==='object'){for(const child of Object.values(value))immutable(child);Object.freeze(value);}return value;}
/** assertOwner must independently check current enrolled physical hardware,
 * SID/profile and original owner. Its existence is not an execution grant. */
async function createPhysicalPipelineLedger({stateRoot,assertOwner,ownerSha256}){
 if(process.platform!=='win32'||process.arch!=='x64'||typeof stateRoot!=='string'||!path.isAbsolute(stateRoot)||path.resolve(stateRoot)!==stateRoot||typeof assertOwner!=='function'||!sha256.test(ownerSha256||''))throw Error('Original private physical Windows ledger context required');
 await assertOwner();
 privateWindows.admitPrivateDirectory(stateRoot);
 const root=path.join(stateRoot,'physical-pipeline-ledger-v1');
 await privateWindows.ensurePrivateDirectory(root,assertOwner);
 const rootIdentity=identity(fs.lstatSync(root)),held=[];
 let lease,database,closedLedger=false,closing=false,closingPromise,pending=Promise.resolve();
 async function custody(){
  if(closedLedger)throw Error('Physical pipeline ledger closed');
  await assertOwner();
  privateWindows.admitPrivateDirectory(root);
  if(identity(fs.lstatSync(root))!==rootIdentity)throw Error('Physical ledger directory changed');
  for(const record of held){const named=fs.lstatSync(record.file),descriptor=fs.fstatSync(record.fd);
   if(!named.isFile()||named.isSymbolicLink()||named.nlink!==1||identity(named)!==record.identity||identity(descriptor)!==record.identity||fs.realpathSync(record.file).toLowerCase()!==record.file.toLowerCase())throw Error('Physical ledger native file custody changed');
  }
 }
 function open(name,initialize){
  const file=path.join(root,name);let created=false,fd;
  try{fd=fs.openSync(file,fs.constants.O_RDWR|fs.constants.O_CREAT|fs.constants.O_EXCL|(fs.constants.O_NOFOLLOW||0),0o600);created=true;}
  catch(error){if(error.code!=='EEXIST')throw error;privateWindows.heldPrivateBytes(file,16*1024*1024);fd=fs.openSync(file,fs.constants.O_RDWR|(fs.constants.O_NOFOLLOW||0));}
  const stat=fs.fstatSync(fd);
  if(!stat.isFile()||stat.nlink!==1||identity(fs.lstatSync(file))!==identity(stat)||fs.realpathSync(file).toLowerCase()!==file.toLowerCase()){fs.closeSync(fd);throw Error('Original physical ledger file required');}
  held.push({file,fd,identity:identity(stat)});
  const db=new DatabaseSync(file);
  try{
   if(!created){
    const expectedTable=name==='lease.sqlite'?'custody':'commands';
    const tables=db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all();
    if(tables.map(row=>row.name).join(',')!==expectedTable||db.prepare('PRAGMA journal_mode').get().journal_mode!=='delete')throw Error('Existing physical ledger schema or journal mode differs; preserve it');
   }
   db.exec('PRAGMA busy_timeout=0; PRAGMA synchronous=FULL; PRAGMA max_page_count=4096;');
   initialize(db,created);
   privateWindows.heldPrivateBytes(file,16*1024*1024);
   return db;
  }catch(error){db.close();throw error;}
 }
 try{
  lease=open('lease.sqlite',(db,created)=>{
   if(created){db.exec('CREATE TABLE custody (version INTEGER PRIMARY KEY CHECK(version=2),lease_id TEXT NOT NULL,owner_sha256 TEXT NOT NULL)');db.prepare('INSERT INTO custody VALUES (2,?,?)').run(randomUUID(),ownerSha256);}
   if(db.prepare('PRAGMA table_info(custody)').all().map(row=>row.name).join(' ')!=='version lease_id owner_sha256')throw Error('Physical ledger lease schema differs');
   const rows=db.prepare('SELECT * FROM custody').all();
   if(rows.length!==1||rows[0].version!==2||!uuid.test(rows[0].lease_id)||rows[0].owner_sha256!==ownerSha256)throw Error('Physical ledger retained lease owner binding differs');
   db.exec('BEGIN EXCLUSIVE');
  });
  database=open('commands.sqlite',(db,created)=>{
   if(created)db.exec('BEGIN IMMEDIATE; CREATE TABLE commands (sequence INTEGER PRIMARY KEY,receipt_id TEXT NOT NULL UNIQUE,admission_sha256 TEXT NOT NULL UNIQUE,authorization_id TEXT NOT NULL,pipeline_id TEXT NOT NULL,source_attempt_id TEXT NOT NULL,owner_sha256 TEXT NOT NULL,command_bytes TEXT NOT NULL,command_sha256 TEXT NOT NULL,retained_at TEXT NOT NULL); CREATE UNIQUE INDEX command_occurrence ON commands(authorization_id,pipeline_id,source_attempt_id); COMMIT;');
   const expected='sequence receipt_id admission_sha256 authorization_id pipeline_id source_attempt_id owner_sha256 command_bytes command_sha256 retained_at';
   if(db.prepare('PRAGMA table_info(commands)').all().map(row=>row.name).join(' ')!==expected)throw Error('Physical ledger command schema differs');
   const rows=db.prepare('SELECT COUNT(*) AS count,MAX(length(CAST(command_bytes AS BLOB))) AS maximum FROM (SELECT command_bytes FROM commands LIMIT 1001)').get();
   if(rows.count>1000||rows.maximum>32768)throw Error('Physical ledger historical bound exceeded');
  });
  await custody();
 }catch(error){try{database?.close();}finally{lease?.close();for(const record of held)fs.closeSync(record.fd);}throw error;}
 const leaseId=lease.prepare('SELECT lease_id FROM custody WHERE version=2').get().lease_id;
 function decode(row){
  if(!row)return null;
  if(!sha256.test(row.owner_sha256)||hash(row.command_bytes)!==row.command_sha256)throw Error('Physical ledger retained bytes differ');
  const command=JSON.parse(row.command_bytes);
  if(commandBytes(command)!==row.command_bytes||command.receiptId!==row.receipt_id||command.admissionSha256!==row.admission_sha256||command.authorization.id!==row.authorization_id||command.admission.pipelineId!==row.pipeline_id||command.admission.sourceAttemptId!==row.source_attempt_id)throw Error('Physical ledger occurrence binding differs');
  return immutable({sequence:row.sequence,ownerSha256:row.owner_sha256,command,commandSha256:row.command_sha256,retainedAt:row.retained_at});
 }
 function serialize(action){if(closing||closedLedger)return Promise.reject(Error('Physical pipeline ledger closing'));const operation=pending.then(async()=>{await custody();const result=await action();await custody();return result;});pending=operation.catch(()=>{});return operation;}
 return {
  leaseId,
  // Retain an immutable delivery BEFORE any separately-authorized preparation.
  // An existing occurrence is returned unchanged, never replaced or readmitted.
  retainCommand(command,{ownerSha256}){return serialize(()=>{
   if(!sha256.test(ownerSha256||''))throw Error('Current independently verified owner evidence digest required');
   const bytes=commandBytes(command),prior=database.prepare('SELECT * FROM commands WHERE receipt_id=?').get(command.receiptId);
   if(prior){if(prior.command_bytes!==bytes||prior.owner_sha256!==ownerSha256)throw Error('Retained physical command binding differs');return decode(prior);}
   database.exec('BEGIN IMMEDIATE');
   try{
    if(database.prepare('SELECT COUNT(*) AS count FROM commands').get().count>=1000)throw Error('Physical ledger budget exhausted; retain original history');
    database.prepare('INSERT INTO commands(receipt_id,admission_sha256,authorization_id,pipeline_id,source_attempt_id,owner_sha256,command_bytes,command_sha256,retained_at) VALUES (?,?,?,?,?,?,?,?,?)').run(command.receiptId,command.admissionSha256,command.authorization.id,command.admission.pipelineId,command.admission.sourceAttemptId,ownerSha256,bytes,hash(bytes),new Date().toISOString());
    database.exec('COMMIT');
   }catch(error){database.exec('ROLLBACK');throw error;}
   return decode(database.prepare('SELECT * FROM commands WHERE receipt_id=?').get(command.receiptId));
  });},
  getCommand(receiptId){return serialize(()=>{if(!uuid.test(receiptId||''))throw Error('Exact physical receipt selector required');return decode(database.prepare('SELECT * FROM commands WHERE receipt_id=?').get(receiptId));});},
  listCommands({after=0,limit=25}={}){return serialize(()=>{
   if(!Number.isSafeInteger(after)||after<0||!Number.isSafeInteger(limit)||limit<1||limit>100)throw Error('Bounded physical ledger cursor required');
   const rows=database.prepare('SELECT * FROM commands WHERE sequence>? ORDER BY sequence LIMIT ?').all(after,limit+1),hasMore=rows.length>limit,records=rows.slice(0,limit).map(decode);
   return immutable({records,hasMore,nextCursor:records.at(-1)?.sequence??null});
  });},
  close(){if(closingPromise)return closingPromise;closing=true;closingPromise=(async()=>{await pending;closedLedger=true;try{database.close();}finally{try{lease.close();}finally{for(const record of held)fs.closeSync(record.fd);}}})();return closingPromise;},
 };
}
async function createPhysicalPipelineExecutor(input){return require('./physical-pipeline-command-executor.cjs').createPhysicalPipelineExecutor(input);}
module.exports={createPhysicalPipelineLedger,createPhysicalPipelineExecutor};
