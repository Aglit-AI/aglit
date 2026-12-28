'use strict';
// Both the Tasks page and CLI submit the same chunk boundaries. Retrying
// validates the full prefix in order instead of trusting a changed file.
async function importQueue(bytes,send) {
  const decoder=new TextDecoder('utf-8',{fatal:true});
  let pending='',header='',rows=[],size=0,offset=0;
  async function flush(){
    if(!rows.length)return;
    const receipt=await send({op:'append',header,chunk:rows.join('\n'),offset});
    if(receipt.offset<offset+rows.length)throw Error('Manifest checkpoint not confirmed');
    offset+=rows.length;rows=[];size=0;
  }
  async function accept(raw){
    const line=raw.replace(/\r$/,'')||'null';
    if(!header){
      if(line.length>16000)throw Error('Header exceeds 16000 characters');
      header=line;return;
    }
    if(line.length>48000)throw Error('Oversized record at row '+(offset+rows.length+1));
    if(rows.length===100||size+line.length>48000)await flush();
    rows.push(line);size+=line.length+1;
  }
  for await(const chunk of bytes){
    pending+=decoder.decode(chunk,{stream:true});
    const parts=pending.split('\n');
    pending=parts.pop();
    for(const part of parts)await accept(part);
    if(pending.length>48001)throw Error('Oversized manifest record');
  }
  pending+=decoder.decode();
  if(pending)await accept(pending);
  await flush();
  if(!offset)throw Error('Manifest needs a header and at least one task');
  const result=await send({op:'seal',offset});
  if(result.offset!==offset||result.mode==='importing')throw Error('Incomplete or truncated manifest');
  return result;
}
module.exports={importQueue};

