/** Joe's outbound generation adapter. Uses the installed Suno tool and its existing auth. */
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const root=path.join(process.env.APPDATA,'Aglit AI');
const config=JSON.parse(fs.readFileSync(process.argv[2],'utf8'));
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function api(input){
  const body=JSON.stringify(input),timestamp=new Date().toISOString(),nonce=crypto.randomUUID(),signedPath='/api/users/me/music';
  const digest=crypto.createHash('sha256').update(body).digest('hex');
  const canonical=`method=POST\npath=${signedPath}\ntimestamp=${timestamp}\nnonce=${nonce}\ndeviceId=${config.device_id}\nbodySha256=${digest}`;
  const key=fs.readFileSync(path.join(root,'app-rsa-key.pem'));
  const headers={'content-type':'application/json'};
  for(const [k,v]of Object.entries({'device-id':config.device_id,'request-timestamp':timestamp,'request-nonce':nonce,'signed-path':signedPath,'body-sha256':digest,'signature-version':'v1','signature-algorithm':'RSA-SHA256','request-signature':crypto.sign('RSA-SHA256',Buffer.from(canonical),key).toString('base64url')}))headers['x-aglit-'+k]=v;
  const r=await fetch('https://console.aglit.ai'+signedPath,{method:'POST',headers,body,signal:AbortSignal.timeout(45000)});
  if(!r.ok)throw Error('Music API '+r.status);
  return r.json();
}
async function tool(args,sessionId){
  const r=await fetch(`http://127.0.0.1:${config.port}/agents/${config.agent_id}/tools/execute`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:crypto.randomUUID(),method:'tools/call',params:{name:'custom_web_suno',arguments:{...args,x_aglit_ai_tool_reason:'Run queued Music generation through Suno'}},_meta:{sessionId}}),signal:AbortSignal.timeout(190000)});
  const envelope=await r.json();if(!r.ok||envelope.error||envelope.result?.isError)throw Error('Suno tool execution failed');
  const text=envelope.result?.content?.find(c=>c.type==='text')?.text||'';
  const output=JSON.parse(text.split('\n\n')[0]);
  if(!output.success)throw Error('Suno tool failed: '+String(output.error||'Unknown provider error').slice(0,1200));
  if(!output.outputFile)return output;
  const allowed=path.resolve(root,'agents',config.agent_id,'sessions',sessionId,'artifacts')+path.sep;
  const file=path.resolve(output.outputFile.absolutePath);
  if(!file.startsWith(allowed))throw Error('Suno output outside job session');
  const result=JSON.parse(fs.readFileSync(file,'utf8'));
  if(!result.success)throw Error('Suno provider failed');
  return result;
}
function summarize(clip){
  const out={id:clip.id,status:clip.status};
  for(const k of ['audio_url','video_url','image_url'])if(clip[k]){
    const u=new URL(clip[k]);if(u.protocol!=='https:'||!(['suno.com','suno.ai'].some(host=>u.hostname===host||u.hostname.endsWith('.'+host))))throw Error('Unexpected Suno output origin');out[k]=u.href;
  }
  if(clip.title)out.title=String(clip.title).slice(0,300);
  return out;
}
async function execute(claim){
  const scope={job_id:claim.job.job_id,lease_token:claim.lease_token};
  const session=crypto.randomUUID();let stopped=false;
  const journal=path.join(path.dirname(process.argv[2]),'generation-'+claim.job.job_id+'.json');
  const submission={job_id:claim.job.job_id,session_id:session};
  fs.writeFileSync(journal,JSON.stringify(submission));
  const heartbeat=setInterval(()=>api({action:'renew_generation',...scope}).catch(()=>{stopped=true;}),5000);
  try{
    await api({action:'renew_generation',...scope});
    const submitted=await tool({action:'api_generate_song',prompt:claim.job.request.prompt},session);
    const ids=submitted.clipIds;submission.clip_ids=ids;fs.writeFileSync(journal,JSON.stringify(submission));if(!Array.isArray(ids)||!ids.length||ids.length>4)throw Error('Suno returned no bounded clip IDs; inspect before resubmitting');
    const deadline=Date.now()+8*60000;let clips=[];
    while(Date.now()<deadline){
      if(stopped)throw Error('Generation cancelled or lease unavailable; provider generation may continue');
      clips=[];
      for(const clipId of ids){const result=await tool({action:'api_get_clip',clipId},session);clips.push(summarize(result.data));}
      if(clips.some(c=>c.status==='error'))throw Error('Suno generation failed');
      if(clips.every(c=>c.status==='complete'&&c.audio_url)){
        await api({action:'finish_generation',...scope,result:{provider:'suno',clips,session_id:session}});return;
      }
      await sleep(10000);
    }
    throw Error('Suno generation did not complete within eight minutes; inspect provider before resubmitting');
  }catch(e){await api({action:'fail_generation',...scope,error:String(e.message).slice(0,1800)}).catch(()=>{});console.error('Generation stopped',scope.job_id,e.message);}
  finally{clearInterval(heartbeat);}
}
(async()=>{do{try{const c=await api({action:'claim_generation'});if(c.job)await execute(c);}catch(e){console.error('Generation poll failed',e.message);}if(process.argv.includes('--once'))break;await sleep(10000);}while(true);})().catch(e=>{console.error(e.message);process.exitCode=1;});
