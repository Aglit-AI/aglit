'use strict';

// Automerge provides the replication protocol, causal history and concurrent
// registers. File contents are deduplicated blocks; a file version is one atomic
// byte-valued register, so concurrent edits never splice unrelated binary data.
const A = require('@automerge/automerge');
const crypto = require('node:crypto');
const digest = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const key = name => Buffer.from(name).toString('base64').replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
const encode = value => new Uint8Array(Buffer.from(JSON.stringify(value)));
function decode(value) {
  if(!(value instanceof Uint8Array))throw Error('Invalid synchronized file version');
  const result=JSON.parse(Buffer.from(value).toString('utf8'));
  if(typeof result.path!=='string'||typeof result.deleted!=='boolean'||typeof result.executable!=='boolean'||!Number.isSafeInteger(result.size)||result.size<0||typeof result.hash!=='string'||!Array.isArray(result.blocks)||result.blocks.length!==Math.ceil(result.size/65536)||result.blocks.some(block=>!/^[a-f0-9]{64}$/.test(block))||!result.deleted&&!/^[a-f0-9]{64}$/.test(result.hash)||result.deleted&&(result.size!==0||result.hash!==''))throw Error('Invalid synchronized file version');
  return result;
}
function decodeEntry(files,name,value) {
  const entry=decode(value);
  if(key(entry.path)!==name)throw Error('Synchronized path binding changed');
  // Independent registers with the same complete manifest are one semantic version.
  const conflicts=Object.values(A.getConflicts(files,name)||{}).map(decode);
  const versions=[...new Map(conflicts.map(version=>[
    JSON.stringify(Object.keys(version).sort().map(field=>[field,version[field]])),version,
  ])).values()];
  if(versions.some(version=>version.path!==entry.path))throw Error('Conflicting path binding');
  return {entry,versions:versions.length>1?versions:[]};
}
// Every replica starts with exactly the same root object identities. Separately
// creating root maps would itself be an Automerge conflict.
const seed=A.change(A.init({actor:'00000000000000000000000000000001'}),{time:0},doc=>{doc.files={};doc.blocks={};doc.members={};});
class FolderDocument {
  constructor(bytes){this.doc=bytes?A.load(new Uint8Array(bytes)):A.clone(seed);}
  save(){return Buffer.from(A.save(this.doc));}
  heads(){return A.getHeads(this.doc).join(',');}
  members(){return Object.values(this.doc.members).map(value=>{
    if(!(value instanceof Uint8Array)||value.length>4096)throw Error('Invalid synchronized member');
    return JSON.parse(Buffer.from(value).toString('utf8'));
  });}
  entry(filePath){
    const files=this.doc.files,name=key(filePath),value=files[name];
    return value===undefined?undefined:decodeEntry(files,name,value);
  }
  entries(){
    const files=this.doc.files;
    return Object.entries(files).map(([name,value])=>decodeEntry(files,name,value));
  }
  block(id){
    const value=this.doc.blocks[id];if(value===undefined)return null;
    if(!(value instanceof Uint8Array)||value.length>65536||digest(value)!==id)throw Error('Synchronized block integrity check failed');
    return Buffer.from(value);
  }
  bytes(entry){
    if(entry.deleted)return null;
    const chunks=entry.blocks.map((id,index)=>{const block=this.doc.blocks[id];if(!(block instanceof Uint8Array)||block.length!==Math.min(65536,entry.size-index*65536)||digest(block)!==id)throw Error('Synchronized block integrity check failed');return Buffer.from(block);});
    const bytes=Buffer.concat(chunks);if(bytes.length!==entry.size||digest(bytes)!==entry.hash)throw Error('Synchronized file integrity check failed');return bytes;
  }
  update(changes,member){
    this.doc=A.change(this.doc,{time:0},doc=>{
      for(const {entry,bytes}of changes){if(bytes)for(let offset=0;offset<bytes.length;offset+=65536){const block=bytes.subarray(offset,offset+65536),id=digest(block);if(!doc.blocks[id])doc.blocks[id]=new Uint8Array(block);}
        doc.files[key(entry.path)]=encode(entry);
      }
      if(member){const id=key(JSON.stringify([member.device_id,member.employee_id,member.folder_id]));const encoded=encode(member);
        if(!doc.members[id]||!Buffer.from(doc.members[id]).equals(Buffer.from(encoded)))doc.members[id]=encoded;
      }
    });
  }
  initSync(){return A.initSyncState();}
  generate(state){return A.generateSyncMessage(this.doc,state);}
  receive(state,message){const result=A.receiveSyncMessage(this.doc,state,new Uint8Array(message));this.doc=result[0];return result[1];}
}
module.exports={FolderDocument};
