'use strict';
// Read only the base AAPT2 protobuf manifest; no SDK, Gradle, upload or extraction.
// Field numbers: https://android.googlesource.com/platform/frameworks/base/+/refs/heads/main/tools/aapt2/Resources.proto
const {execFileSync}=require('node:child_process');
const need=value=>{if(!value)throw Error('Exact AAB native identity unavailable');};
function fields(bytes){
 need(Buffer.isBuffer(bytes)&&bytes.length<=1048576);
 const rows=[];let offset=0;
 const integer=()=>{let value=0,scale=1;for(let n=0;n<8;n++){need(offset<bytes.length);const b=bytes[offset++];value+=(b&127)*scale;need(Number.isSafeInteger(value));if(!(b&128))return value;scale*=128;}throw Error('AAB manifest integer exceeds bound');};
 while(offset<bytes.length){
  need(rows.length<16384);const key=integer(),number=Math.floor(key/8),wire=key%8;need(number>0);
  let value;
  if(wire===0)value=integer();
  else if(wire===2){const size=integer();need(offset+size<=bytes.length);value=bytes.subarray(offset,offset+size);offset+=size;}
  else if(wire===1||wire===5){const size=wire===1?8:4;need(offset+size<=bytes.length);value=bytes.subarray(offset,offset+size);offset+=size;}
  else throw Error('AAB manifest wire type unavailable');
  rows.push({number,wire,value});
 }
 return rows;
}
function one(rows,number,optional=false){const matches=rows.filter(row=>row.number===number);need(matches.length===1||optional&&matches.length===0);return matches[0];}
function text(row){need(row?.wire===2&&row.value.length<=512);const value=new TextDecoder('utf-8',{fatal:true}).decode(row.value);need(!value.includes('\0'));return value;}
function attributeValue(rows){
 const raw=one(rows,3,true),compiled=one(rows,6,true);let interpreted;
 if(compiled){
  need(compiled.wire===2);const item=fields(compiled.value),values=item.filter(row=>row.number>=1&&row.number<=7);need(values.length===1&&values[0].wire===2);
  if([2,3].includes(values[0].number))interpreted=text(one(fields(values[0].value),1));
  else if(values[0].number===7){const primitive=fields(values[0].value);need(primitive.length===1);const value=one(primitive,6);need(value.wire===0);interpreted=String(value.value);}
  else throw Error('AAB manifest identity must be a literal');
 }
 const literal=raw?text(raw):undefined;
 need(interpreted!==undefined||literal!==undefined);
 if(interpreted!==undefined&&literal!==undefined&&literal!=='')need(interpreted===literal);
 return interpreted??literal;
}
function readAndroidIdentity(artifact,{heldFd}={}){
 if(heldFd!==undefined){need(Number.isSafeInteger(heldFd)&&heldFd>2);artifact='/dev/fd/3';}
 const options={timeout:10000,maxBuffer:2*1024*1024,stdio:heldFd===undefined?['ignore','pipe','pipe']:['ignore','pipe','pipe',heldFd]};
 const entry='base/manifest/AndroidManifest.xml';
 const names=execFileSync('unzip',['-Z1',artifact],{...options,encoding:'utf8'}).split('\n');
 need(names.filter(name=>name===entry).length===1);
 const node=fields(execFileSync('unzip',['-p',artifact,entry],options)),element=one(node,1);need(element.wire===2&&!one(node,2,true));
 const root=fields(element.value);need(text(one(root,3))==='manifest');
 const values=new Map();
 for(const row of root.filter(row=>row.number===4)){
  need(row.wire===2);const attrs=fields(row.value),namespace=one(attrs,1,true),name=text(one(attrs,2)),space=namespace?text(namespace):'';
  if(space===''&&name==='package'||space==='http://schemas.android.com/apk/res/android'&&['versionName','versionCode'].includes(name)){
   need(!values.has(name));values.set(name,attributeValue(attrs));
  }
 }
 need(values.get('package')==='ai.aglit.mobile'&&/^\d+\.\d+\.\d+$/.test(values.get('versionName')||'')&&/^[1-9][0-9]{0,9}$/.test(values.get('versionCode')||'')&&Number(values.get('versionCode'))<=2100000000);
 return {version:values.get('versionName'),build:values.get('versionCode')};
}
module.exports={readAndroidIdentity};
