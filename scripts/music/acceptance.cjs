/** Explicit, resumable Joe pilot acceptance. Run only with authorization to generate one Suno song. */
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),assert=require('node:assert/strict');
const config=JSON.parse(fs.readFileSync(process.argv[2],'utf8'));const evidencePath=config.evidence_path;
const evidence=fs.existsSync(evidencePath)?JSON.parse(fs.readFileSync(evidencePath,'utf8')):{run_id:crypto.randomUUID(),session_id:crypto.randomUUID(),steps:{}};
const persist=()=>fs.writeFileSync(evidencePath,JSON.stringify(evidence,null,2));persist();
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function tool(args,expectError=false){
 const response=await fetch(`http://127.0.0.1:49117/agents/aglit-joe-agent/tools/execute`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:crypto.randomUUID(),method:'tools/call',params:{name:'p1_music',arguments:{...args,x_aglit_ai_tool_reason:'Verify Music end to end: '+args.action}},_meta:{sessionId:evidence.session_id}}),signal:AbortSignal.timeout(90000)});
 const envelope=await response.json();const result=envelope.result;const failed=!response.ok||Boolean(envelope.error)||Boolean(result?.isError);
 if(expectError){assert.ok(failed,'Unknown inputs must fail');return;}
 if(failed)throw Error(JSON.stringify(envelope).slice(0,1800));
 return result.structuredContent??JSON.parse(result.content.find(c=>c.type==='text').text.split('\n\n')[0]);
}
async function step(name,fn){if(evidence.steps[name])return evidence.steps[name];console.log('START',name);const value=await fn();evidence.steps[name]=value;persist();console.log('PASS',name);return value;}
async function job(name,args){
 const submitted=await step(name+'_submitted',()=>tool({...args,idempotency_key:evidence.run_id+'-'+name+(name==='generation'&&evidence.generation_retry?'-retry-'+evidence.generation_retry:'')}));
 return step(name,async()=>{const deadline=Date.now()+11*60000;let previous='';while(Date.now()<deadline){const j=await tool({action:'get_job',job_id:submitted.job_id});if(j.status!==previous){console.log(name,j.status);previous=j.status;}if(j.status==='completed')return j;if(['failed','cancelled'].includes(j.status))throw Error(name+': '+JSON.stringify(j));await sleep(5000);}throw Error(name+' timed out');});
}
async function assets(name,result){return step(name,async()=>{const outputs=[];for(const asset_id of result.asset_ids){const a=await tool({action:'get_asset',asset_id});const r=await fetch('http://127.0.0.1:49117/session-assets/read',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({reference:a.asset_url,agentId:'aglit-joe-agent',sessionId:evidence.session_id})});assert.equal(r.status,200);assert.equal(r.headers.get('content-type')?.split(';')[0],a.mime);const bytes=Buffer.from(await r.arrayBuffer());assert.ok(bytes.length>20);const signatures={pdf:'%PDF-',midi:'MThd',wav:'RIFF'};if(signatures[a.format])assert.equal(bytes.subarray(0,signatures[a.format].length).toString(),signatures[a.format]);outputs.push({...a,bytes:bytes.length});}return outputs;});}
(async()=>{
 if(process.argv.includes('--retry-failed-generation')){
  const prior=evidence.steps.generation_submitted;assert.ok(prior,'No prior generation to inspect');
  const failed=await tool({action:'get_job',job_id:prior.job_id});assert.equal(failed.status,'failed','Only an inspected failed generation can be retried');
  evidence.previous_generation_attempts??=[];evidence.previous_generation_attempts.push(failed);evidence.generation_retry=(evidence.generation_retry??0)+1;
  delete evidence.steps.generation_submitted;delete evidence.steps.generation;delete evidence.steps.generation_audio_urls;persist();
 }
 await step('capabilities',()=>tool({action:'capabilities'}));
 await step('unknown_input_rejected',async()=>{await tool({action:'capabilities',owner_id:'forbidden'},true);return {passed:true};});
 const score=await step('score_import',()=>tool({action:'import_score',score_path:config.score_path,format:'musicxml'}));
 const render=await job('render',{action:'render_score',asset_id:score.asset_id});assert.equal(render.result.note_count,8);
 const rendered=await assets('render_assets',render.result);
 const pdf=rendered.find(a=>a.format==='pdf');assert.ok(pdf);
 const importedPdf=await step('pdf_import',()=>tool({action:'import_score',score_path:pdf.asset_path,format:'pdf'}));
 const omr=await job('omr',{action:'transcribe_score',asset_id:importedPdf.asset_id});assert.equal(omr.result.note_count,8);await assets('omr_assets',omr.result);
 const audio=await step('tone_import',()=>tool({action:'import_audio',audio_path:config.tone_path}));
 const notes=await job('notes',{action:'transcribe_notes',asset_id:audio.asset_id,tempo:120});assert.ok(notes.result.note_count>=8);await assets('notes_assets',notes.result);
 await step('cancellation',async()=>{const j=await tool({action:'render_score',asset_id:score.asset_id,idempotency_key:evidence.run_id+'-cancel'});const c=await tool({action:'cancel_job',job_id:j.job_id});assert.equal(c.status,'cancelled');return c;});
 const source=await step('song_import',()=>tool({action:'import_audio',audio_path:config.song_path}));
 const transcript=await job('lyrics',{action:'transcribe_lyrics',asset_id:source.asset_id});assert.ok(transcript.result.transcript.length);
 const stems=await job('stems',{action:'separate',asset_id:source.asset_id});assert.equal(stems.result.asset_ids.length,2);await assets('stem_assets',stems.result);
 const edit=await job('edit',{action:'replace_lyrics',asset_id:source.asset_id,original_text:'We are Charlie Kirk',replacement_text:'We are Brian Laws',start_seconds:1.75,end_seconds:4.35,seed:123});assert.equal(edit.result.preservation.outside_max_abs_error,0);assert.equal(edit.result.requires_listening_review,true);await assets('edit_assets',edit.result);
 const generated=await job('generation',{action:'generate_song',prompt:'[Instrumental]\nA short cheerful piano and acoustic guitar instrumental for testing a music creation tool. No vocals.'});assert.ok(generated.result.clips.every(c=>c.status==='complete'&&c.audio_url));
 await step('generation_audio_urls',async()=>{for(const clip of generated.result.clips){const r=await fetch(clip.audio_url,{method:'HEAD',signal:AbortSignal.timeout(30000)});assert.ok(r.ok);assert.ok(r.headers.get('content-type')?.startsWith('audio/'));}return {passed:true};});
 delete evidence.last_error;evidence.completed_at=new Date().toISOString();persist();console.log('MUSIC_E2E_PASS',JSON.stringify({session_id:evidence.session_id,steps:Object.keys(evidence.steps).length,evidence_path:evidencePath}));
})().catch(e=>{evidence.last_error=e.message;persist();console.error(e.message);process.exitCode=1;});
