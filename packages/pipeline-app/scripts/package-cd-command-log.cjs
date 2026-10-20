'use strict';
const {StringDecoder}=require('node:string_decoder');

// Capture only command output. Paths and credentials never identify a log.
// Complete lines prevent a secret split across stdout chunks from escaping.
function commandLog({environment=process.env,onChange=()=>{}}={}) {
  const allSecrets=[...new Set(Object.entries(environment)
    .filter(([name])=>/(?:TOKEN|SECRET|PASSWORD|CREDENTIAL|PRIVATE_KEY|API_KEY|ACCESS_KEY)/i.test(name))
    .flatMap(([,value])=>String(value).split(/\r?\n/))
    .filter(value=>value.length>=4&&value.length<=8192))].sort((a,b)=>b.length-a.length);
  const secretValues=allSecrets.slice(0,256),redactionLimited=allSecrets.length>256;
  const streams=Object.fromEntries(['stdout','stderr'].map(name=>[name,{decoder:new StringDecoder('utf8'),pending:'',oversized:false}]));
  let sequence=0,bytes=0,truncated=false,complete=false,finished=false,privateBlock=false;
  const chunks=[];
  const clean=text=>text.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g,'').replace(/[\x00-\x08\x0b-\x1f\x7f]/g,'');
  function redact(text) {
    text=clean(text);
    if(redactionLimited)return '[Output omitted: credential redaction limit exceeded]';
    if(privateBlock){if(/-----END (?:[A-Z ]+ )?PRIVATE KEY-----/.test(text))privateBlock=false;return '[redacted private key output]';}
    if(/-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----/.test(text)){privateBlock=true;return '[redacted private key output]';}
    for(const value of secretValues)text=text.split(value).join('[REDACTED]');
    if(/(?:authorization\s*[:=]|(?:["']?(?:token|secret|access[_-]?token|refresh[_-]?token|client[_-]?secret|api[_-]?key|private[_-]?key|password|credential)["']?)\s*[:=])/i.test(text))return '[redacted credential output]';
    return text.replace(/\b(?:sk-[A-Za-z0-9_-]{8,}|gh[pousr]_[A-Za-z0-9_]{12,}|github_pat_[A-Za-z0-9_]{12,}|pcd_[A-Za-z0-9_-]{20,})\b/g,'[REDACTED]')
      .replace(/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,'[REDACTED]')
      .replace(/\b(?:Bearer|Basic)\s+[A-Za-z0-9_.+/=-]{8,}/gi,'[REDACTED]')
      .replace(/(https?:\/\/)[^\s/@]+:[^\s/@]+@/gi,'$1[REDACTED]@')
      .replace(/([?&](?:token|key|signature|x-amz-signature|x-goog-signature)=)[^&\s]+/gi,'$1[REDACTED]');
  }
  function append(name,text) {
    text=redact(text);
    if(text.length>4095){truncated=true;text='[Output line omitted: exceeds log limit]';}
    const chunk={sequence:++sequence,stream:name,text:text+'\n'};
    const size=Buffer.byteLength(JSON.stringify(chunk),'utf8');
    chunks.push({chunk,size});bytes+=size;
    while(chunks.length>256||bytes>49152){bytes-=chunks.shift().size;truncated=true;}
    try{onChange();}catch{truncated=true;}
  }
  function consume(name,text,flush=false) {
    const stream=streams[name];stream.pending+=text.replace(/\r\n?/g,'\n');
    let end;
    while((end=stream.pending.indexOf('\n'))>=0){
      const line=stream.pending.slice(0,end);stream.pending=stream.pending.slice(end+1);
      if(stream.oversized){append(name,'[Output line omitted: exceeds log limit]');stream.oversized=false;}
      else append(name,line);
    }
    if(Buffer.byteLength(stream.pending,'utf8')>16384){if(/-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----/.test(clean(stream.pending)))privateBlock=true;stream.pending='';stream.oversized=true;truncated=true;}
    if(flush&&(stream.pending||stream.oversized)){
      append(name,stream.oversized?'[Output line omitted: exceeds log limit]':stream.pending);
      stream.pending='';stream.oversized=false;
    }
  }
  return {
    feed(name,data){if(finished||!streams[name])return;consume(name,streams[name].decoder.write(data));},
    finish(closed){if(finished)return;finished=true;for(const name of Object.keys(streams))consume(name,streams[name].decoder.end(),true);complete=closed===true;try{onChange();}catch{truncated=true;}},
    snapshot(){return {chunks:chunks.map(value=>({...value.chunk})),complete,truncated};},
  };
}
module.exports={commandLog};
