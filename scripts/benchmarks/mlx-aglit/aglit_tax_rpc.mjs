/** One audited Aglit browser operation for the compact local tax actor. */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {createRequire} from 'node:module';
import {aglitRuntimeSource} from './native_tax_frontend.mjs';

const argv=process.argv.slice(2);
const option=name=>{const i=argv.indexOf(name);return i<0?null:argv[i+1];};
const repository=option('--repository'),profile=option('--profile'),sessionFile=option('--session'),
 requestFile=option('--request'),directory=option('--output'),phase=option('--phase');
const observeAfter=argv.includes('--observe-after');
if(observeAfter&&phase!=='act')throw Error('--observe-after requires an action');
if(!repository||!profile||!sessionFile||!requestFile||!directory||
 !['init','open','bind','observe','act','close'].includes(phase))throw Error('Explicit source, profile, session, request, new output directory and phase required');
const require=createRequire(import.meta.url);
const receipt=require(path.join(repository,'packages/desktop-app/shared/computer-use-development.cjs')).readComputerUseDevelopment();
const st=fs.lstatSync(profile);
if(receipt?.profile!==profile||receipt.sourceRoot!==repository||st.isSymbolicLink()||st.uid!==process.getuid()||st.mode&0o077||fs.realpathSync(profile)!==profile)throw Error('Original private source profile required');
const session=JSON.parse(fs.readFileSync(sessionFile,'utf8'));
if(![session.employeeId,session.sessionId].every(v=>typeof v==='string'&&/^[a-zA-Z0-9_-]{1,160}$/.test(v))||
 session.provider!=='custom'||session.model!=='mlx-community/Qwen3.5-9B-4bit')throw Error('Pinned local-model session required');
const request=JSON.parse(fs.readFileSync(requestFile,'utf8'));
const runtimeSource=aglitRuntimeSource('compactTaxTab',request);
fs.mkdirSync(directory,{mode:0o700});
const save=(name,value)=>fs.writeFileSync(path.join(directory,name),JSON.stringify(value,null,2)+'\n',{flag:'wx',mode:0o600});
const nonce=crypto.randomUUID();
let args;
if(phase==='init')args={action:'execute',code:'await cua.getState();',title:'Initialize compact tax browser'};
if(phase==='open'){
 const browserId=option('--browser');if(!browserId||!/^[a-zA-Z0-9_-]{1,160}$/.test(browserId))throw Error('Observed Chrome browser ID required');
 args={action:'execute',code:`var compactTaxTab = await cua.createBrowserTab(${JSON.stringify(browserId)},${JSON.stringify(request.portal_url)},{sessionName:'🧾 Local tax benchmark'});`,title:'Open requested public tax portal'};
}
if(phase==='bind')args={action:'execute',code:runtimeSource,title:'Bind validated compact tax controls'};
if(phase==='observe')args={action:'execute',code:`nodeRepl.write(JSON.stringify({nonce:${JSON.stringify(nonce)},snapshot:await aglitTaxRuntime.inspect()})); await nodeRepl.emitImage(await compactTaxTab.getScreenshot({emit:false}));`,title:'Observe owned public tax page'};
if(phase==='act'){
 const predictionFile=option('--prediction');if(!predictionFile)throw Error('Prediction artifact required');
 const prediction=JSON.parse(fs.readFileSync(predictionFile,'utf8'));
 if(prediction.status!=='predicted'||prediction.parse_valid!==true||!prediction.command||typeof prediction.command!=='object')throw Error('A validated model prediction is required');
 args={action:'execute',code:`nodeRepl.write(JSON.stringify({nonce:${JSON.stringify(nonce)},feedback:await aglitTaxRuntime.execute(${JSON.stringify(prediction.command)})}));`,title:'Execute validated local-model tax action'};
 if(observeAfter)args={action:'execute',code:`var compactTaxFeedback = await aglitTaxRuntime.execute(${JSON.stringify(prediction.command)}); nodeRepl.write(JSON.stringify({nonce:${JSON.stringify(nonce)},feedback:compactTaxFeedback,snapshot:await aglitTaxRuntime.inspect()})); await nodeRepl.emitImage(await compactTaxTab.getScreenshot({emit:false}));`,title:'Execute validated tax action and inspect its actual result'};
}
if(phase==='close')args={action:'close'};
args.x_aglit_ai_tool_reason=`Compact local benchmark: ${phase}; use only the requested public portal and preserve native approvals.`;
save('operation.json',{phase,nonce,sessionId:session.sessionId,employeeId:session.employeeId,status:'dispatching',codeSha256:args.code?crypto.createHash('sha256').update(args.code).digest('hex'):null});

// Only JSON emitted by our fixed wrapper is interpreted. Documentation and page
// text are never executable input, and duplicate wrapper outputs fail closed.
function jsonItem(text){
 const source=text.trimStart();if(!source.startsWith('{'))return null;
 let depth=0,string=false,escape=false;
 for(let i=0;i<source.length;i++){
  const c=source[i];
  if(string){if(escape)escape=false;else if(c==='\\')escape=true;else if(c==='"')string=false;continue;}
  if(c==='"'){string=true;continue;}
  if(c==='{')depth++;else if(c==='}'&&!--depth){
   const tail=source.slice(i+1).trim();
   if(tail&&!/^\[Tool Execution ID: [a-zA-Z0-9-]+\]$/.test(tail))throw Error('Unexpected content after native JSON result');
   return JSON.parse(source.slice(0,i+1));
  }
 }
 return null;
}

process.env.AGLIT_USER_DATA_PATH=profile;process.env.AGLIT_SDK_TRANSPORT='http';
const sdk=require(path.join(repository,'packages/sdk'));
try{
 const response=await sdk.callLocalSdk({method:'POST',path:`/agents/${session.employeeId}/tools/execute`,body:{jsonrpc:'2.0',id:nonce,method:'tools/call',
  params:{name:'p1_codex_browser',arguments:args},_meta:{sessionId:session.sessionId},context:{employeeId:session.employeeId,sessionId:session.sessionId}}},
  {configPath:path.join(profile,'ipc/sdk-ipc.json'),timeoutMs:180000});
 const result=response.result;
 const summary={phase,nonce,isError:result?.isError===true,executionId:result?._meta?.executionId,contentTypes:result?.content?.map(c=>c.type)};
 save('tool-receipt.json',summary);
 if(result)save('native-result.json',result);
 if(!result||result.isError||result._meta?.approvalRejected)throw Error('Tool failed or approval was declined; inspect the original Aglit execution before any retry');
 const objects=(result.content||[]).filter(c=>c.type==='text').map(c=>jsonItem(c.text)).filter(Boolean);
 if(phase==='init'){
  const states=objects.filter(o=>Array.isArray(o.browsers));if(states.length!==1)throw Error('Native browser inventory unavailable');
  const chrome=states[0].browsers.filter(b=>b.name==='Chrome'&&b.type==='extension');
  if(chrome.length!==1)throw Error('Original Chrome is ambiguous or unavailable');
  save('browser.json',{id:chrome[0].id,name:chrome[0].name,type:chrome[0].type});
 }
 if(phase==='observe'||phase==='act'){
  const data=objects.filter(o=>o.nonce===nonce);if(data.length!==1)throw Error('Missing or ambiguous compact result');
  save('data.json',data[0]);
  if(phase==='observe'||observeAfter){
   const asset=result.structuredContent?.imageAssetUri||result._meta?.imageAssetUri;
   const prefix=`/session-assets/${session.employeeId}/${session.sessionId}/`;
   if(typeof asset!=='string'||!asset.startsWith(prefix))throw Error('Original native screenshot proof is missing');
   const root=path.join(profile,'agents',session.employeeId,'sessions',session.sessionId);
   const original=path.resolve(root,asset.slice(prefix.length));
   if(!original.startsWith(root+path.sep)||fs.realpathSync(original)!==original)throw Error('Screenshot escaped its original session');
   const image=fs.readFileSync(original),extension=image[0]===137&&image[1]===80?'png':image[0]===255&&image[1]===216?'jpg':null;
   if(!extension)throw Error('Unsupported native screenshot');
   const screenshot=path.join(directory,'observation.'+extension);fs.writeFileSync(screenshot,image,{flag:'wx',mode:0o600});
   save('observation.json',{...data[0].snapshot,screenshot_path:screenshot,captured_at_utc:new Date().toISOString(),
    harness:'Authenticated Aglit SDK + native Chrome',execution_id:summary.executionId,screenshot_sha256:crypto.createHash('sha256').update(image).digest('hex')});
  }
 }
 save('outcome.json',{...summary,status:'completed'});console.log(JSON.stringify({...summary,status:'completed'}));
}catch(error){
 save('outcome.json',{phase,nonce,status:'failed_or_unknown',error:error.message});console.error(error.message);process.exitCode=1;
}
