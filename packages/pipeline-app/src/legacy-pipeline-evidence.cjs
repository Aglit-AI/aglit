'use strict';
const path=require('node:path'),crypto=require('node:crypto');
const hash=value=>crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
/** Reconstruct only an already committed, immutable native evidence archive.
 * The caller supplies its canonical private-record reader and receipt digests;
 * no path or digest supplied by a remote viewer can select an archive. */
function readLegacyPipelineEvidence({directory,planSha256,snapshotSha256,configurationSha256,readRecord}){
 if(!path.isAbsolute(directory)||typeof planSha256!=='string'||!/^[a-f0-9]{64}$/.test(planSha256)||!/^[a-f0-9]{64}$/.test(snapshotSha256)||!/^[a-f0-9]{64}$/.test(configurationSha256)||typeof readRecord!=='function')throw Error('Committed native archive receipt required');
 const manifest=readRecord(path.join(directory,'manifest.json'));
 if(!manifest||manifest.version!==1||manifest.planSha256!==planSha256||manifest.snapshotSha256!==snapshotSha256||!Array.isArray(manifest.entries)||manifest.entries.length>100000)throw Error('Native evidence manifest differs from committed receipt');
 const entries=new Map();let loadedBytes=0;
 for(const item of manifest.entries){
  if(!item||Object.keys(item).sort().join(',')!=='name,sha256'||typeof item.name!=='string'||item.name.length>1024||!/^[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*$/.test(item.name)||!/^[a-f0-9]{64}$/.test(item.sha256)||entries.has(item.name))throw Error('Native evidence manifest entry differs');
  entries.set(item.name,item.sha256);
 }
 function load(name){
  const expected=entries.get(name);if(!expected)throw Error('Native evidence archive is incomplete');
  const value=readRecord(path.join(directory,name+'.json'));
  loadedBytes+=Buffer.byteLength(JSON.stringify(value));
  if(loadedBytes>80*1024*1024)throw Error('Native evidence reconstruction exceeds bound');
  if(value===null||hash(value)!==expected)throw Error('Native evidence archive record changed');return value;
 }
 function array(prefix){
  const names=[...entries.keys()].filter(name=>name.startsWith(prefix+'/')).sort();
  return names.map((name,index)=>{if(name!==prefix+'/'+String(index).padStart(6,'0'))throw Error('Native evidence archive sequence differs');return load(name);});
 }
 const metadata=load('snapshot'),structure=load('snapshot-structure');
 if(!structure||!Array.isArray(structure.fields)||new Set(structure.fields).size!==structure.fields.length||structure.fields.length>32||!structure.groups||typeof structure.groups!=='object')throw Error('Original native archive structure unavailable; preserve legacy files');
 const snapshot={};
 for(const field of structure.fields){
  if(typeof field!=='string'||['__proto__','prototype','constructor'].includes(field))throw Error('Invalid native archive field');
  if(field==='files')snapshot[field]=array('native-files');
  else if(field==='executions')snapshot[field]=array('native-executions');
  else if(['dispatch','recovery','build'].includes(field)){
   const tables=structure.groups[field];
   if(!Array.isArray(tables)||tables.length>32||new Set(tables).size!==tables.length)throw Error('Native journal structure differs');
   snapshot[field]={};
   for(const table of tables){if(typeof table!=='string'||!/^[a-z0-9_-]{1,64}$/.test(table))throw Error('Native journal table differs');snapshot[field][table]=array('native-'+field+'/'+table);}
  }else{
   if(!Object.hasOwn(metadata,field))throw Error('Native archive metadata is incomplete');snapshot[field]=metadata[field];
  }
 }
 const {sha256,...body}=snapshot;
 if(sha256!==snapshotSha256||hash(body)!==snapshotSha256)throw Error('Reconstructed native snapshot differs from its committed bytes');
 const definitions=array('definitions');if(!definitions.length||definitions.length>32)throw Error('Original pipeline definitions unavailable; preserve legacy files');
 const configuration=load('configuration'),source=load('configuration-source');
 if(!source||typeof source.text!=='string'||Buffer.byteLength(source.text)>1048576||source.sha256!==crypto.createHash('sha256').update(source.text).digest('hex')||source.sha256!==configurationSha256||JSON.stringify(JSON.parse(source.text))!==JSON.stringify(configuration))throw Error('Archived original configuration differs from its native byte receipt');
 const remoteEvidence={gates:array('remote-gates'),runs:array('remote-runs'),logs:array('remote-logs'),archiveReferences:array('remote-archiveReferences')};
 return {snapshot,definitions,manifest,configuration,configurationText:source.text,remoteEvidence};
}
module.exports={readLegacyPipelineEvidence};
