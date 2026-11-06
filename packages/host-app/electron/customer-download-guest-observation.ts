import {spawn} from 'node:child_process';
import {guestProgram,guestPrelude,guestEnd} from './customer-guest-configuration';
import {readCustomerCliGuestBuildInfo} from './customer-cli-guest-build-info';
import {control} from '../../cli/src/control.cjs';

/** Closed private native observation, never a renderer readiness assertion. */
export const CUSTOMER_DOWNLOAD_DRAIN_PENDING_SCHEMA={type:'object',additionalProperties:false,
 required:['kind','providerInvocations','taskRuns','webRtcSessions','hostReadStartedAt','hostReadCompletedAt'],properties:{
 hostReadStartedAt:{type:'integer',minimum:1},hostReadCompletedAt:{type:'integer',minimum:1},
 kind:{const:'aglit-customer-native-drain-pending-v1'},providerInvocations:{type:'integer',minimum:0,maximum:1024},
 taskRuns:{type:'integer',minimum:0,maximum:1024},webRtcSessions:{type:'integer',minimum:0,maximum:1024}}} as const;

/** Fixed read-only program. The native transport supplies the original owner;
 * there is no renderer-selected path, command, token or readiness assertion.
 * Only digests and bounded binding fields leave the guest. */
export const CUSTOMER_DOWNLOAD_GUEST_OBSERVATION='const readCliBuildInfo='+readCustomerCliGuestBuildInfo.toString()+';const nativeCliControl='+control.toString()+';\n'+String.raw`
const crypto=require('crypto'),guestReadStartedAt=Date.now();
const digest=x=>crypto.createHash('sha256').update(x).digest('hex');
const canonical=x=>JSON.stringify(x,(_k,v)=>v&&typeof v==='object'&&!Array.isArray(v)?Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v);
const need=x=>{if(!x)throw Error('Original native observation unavailable')};
const stamp=s=>[s.dev,s.ino,s.nlink,s.size,s.mtimeMs,s.ctimeMs].join(':');
const privateWindows=new Set();
const checkWindows=file=>{
 if(process.platform!=='win32')return;
 const source="$ErrorActionPreference='Stop';$r=[Console]::In.ReadToEnd()|ConvertFrom-Json;$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value;$i=Get-Item -LiteralPath $r.file -Force;$a=Get-Acl -LiteralPath $r.file;if(($i.Attributes -band [IO.FileAttributes]::ReparsePoint)-or $a.GetOwner([Security.Principal.SecurityIdentifier]).Value -cne $sid){throw 'Private original native observation required'};foreach($rule in $a.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($rule.AccessControlType -ne 'Allow' -or $rule.IdentityReference.Value -notin @($sid,'S-1-5-18')){throw 'Private original native observation required'}};[Console]::Write('private')";
 const binary=path.join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe');
 need(require('child_process').execFileSync(binary,['-NoLogo','-NoProfile','-NonInteractive','-Command',source],{input:JSON.stringify({file}),encoding:'utf8',timeout:10000,maxBuffer:1024,windowsHide:true}).trim()==='private');privateWindows.add(file);
};
const bytes=(relative,max)=>{
 need(typeof relative==='string'&&!path.isAbsolute(relative)&&!relative.split(/[\\/]/).some(x=>!x||x==='.'||x==='..'));
 const file=path.join(root,relative);let parent=path.dirname(file);
 for(;;){const s=fs.lstatSync(parent);need(s.isDirectory()&&!s.isSymbolicLink()&&fs.realpathSync(parent)===parent);if(process.platform!=='win32')need(s.uid===process.getuid()&&!(s.mode&18));if(process.platform==='win32'&&!privateWindows.has(parent))checkWindows(parent);if(parent===root)break;need(parent.startsWith(root+path.sep));parent=path.dirname(parent)}
 if(process.platform==='win32')checkWindows(file);const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);try{const s=fs.fstatSync(fd);need(s.isFile()&&s.nlink===1&&s.size>0&&s.size<=max&&fs.realpathSync(file)===file);if(process.platform!=='win32')need(s.uid===process.getuid()&&!(s.mode&18));const b=fs.readFileSync(fd);need(stamp(s)===stamp(fs.fstatSync(fd))&&stamp(s)===stamp(fs.lstatSync(file)));return b}finally{fs.closeSync(fd)}
};
const json=(relative,max=16384)=>{const b=bytes(relative,max);try{return JSON.parse(b.toString('utf8'))}finally{b.fill(0)}};
const rootStat=fs.lstatSync(root);need(rootStat.isDirectory()&&!rootStat.isSymbolicLink()&&fs.realpathSync(root)===root);if(process.platform!=='win32')need(rootStat.uid===process.getuid()&&!(rootStat.mode&63));
const owner=json('native-local-owner.json');
need(canonical(owner)===canonical(process.platform==='darwin'?{...data.owner,guestUid:process.getuid()}:data.owner));
if(process.platform==='darwin')need(owner.guestUid===process.getuid()&&/^VirtualMac[0-9,]+$/.test(require('child_process').execFileSync('/usr/sbin/sysctl',['-n','hw.model'],{encoding:'utf8',timeout:5000,maxBuffer:256}).trim()));
const cliBuild=await readCliBuildInfo(root,nativeCliControl);let buildIdentity;
if(cliBuild)buildIdentity={sourceCommit:cliBuild.sourceCommit,fingerprint:cliBuild.fingerprint};
else{
 const infoFile=process.platform==='win32'?path.join(path.dirname(root),'application/resources/app.asar.unpacked/dist-electron/desktop-app/build-info.json'):path.join(path.dirname(root),'Aglit AI.app/Contents/Resources/app.asar.unpacked/dist-electron/desktop-app/build-info.json');
 const infoFd=fs.openSync(infoFile,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);try{const st=fs.fstatSync(infoFd);need(st.isFile()&&st.nlink===1&&st.size<65536&&fs.realpathSync(infoFile)===infoFile);const info=JSON.parse(fs.readFileSync(infoFd,'utf8'));need(info.gitCommit===data.baseline?.sourceCommit&&info.fingerprint===data.baseline?.fingerprint&&info.dirty===false&&stamp(st)===stamp(fs.fstatSync(infoFd))&&stamp(st)===stamp(fs.lstatSync(infoFile)));buildIdentity={sourceCommit:info.gitCommit,fingerprint:info.fingerprint}}finally{fs.closeSync(infoFd)};
}
const selection=json(process.platform==='win32'?'windows-model-selection.json':'mac-model-selection.json');
for(const key of ['installationId','vmId','enrollmentRevision'])need(selection[key]===owner[key]);
need(selection.provider===data.provider&&selection.model===data.model&&typeof selection.accountId==='string'&&/^[a-f0-9-]{36}$/.test(selection.accountId));
if(process.platform==='darwin')need(selection.hostBinding===owner.hostBinding&&selection.guestUid===owner.guestUid);else need(selection.guestSid===owner.guestSid);
const account=json('provider-account-copies/'+selection.provider+'.json');
for(const key of ['installationId','vmId','provider','accountId'])need(account[key]===selection[key]);
if(process.platform==='darwin')need(account.version===1&&account.state==='ready'&&/^[a-f0-9]{64}$/.test(account.sha)&&account.hostBinding===owner.hostBinding);
else need(account.guestSid===owner.guestSid&&((account.kind==='customer-windows-provider-copy-v1'&&/^[a-f0-9]{64}$/.test(account.sha256))||(selection.provider==='claude'&&account.kind==='customer-windows-claude-import-v1'&&account.configSlot==='profile-claude'&&/^[a-f0-9]{64}$/.test(account.initialSha256))));
const cfg=json('ipc/sdk-ipc.json');need(typeof cfg.token==='string'&&cfg.token.length>0);
const sdk=async(route,body)=>{const r=await fetch('http://127.0.0.1:49117'+route,{method:body?'POST':'GET',headers:{'x-aglit-sdk-authorization':cfg.token,...(body?{'content-type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{}),redirect:'error',signal:AbortSignal.timeout(12000)});need(r.ok);need(r.body);const reader=r.body.getReader(),chunks=[];let size=0;try{for(;;){const next=await reader.read();if(next.done)break;size+=next.value.byteLength;if(size>8388608){await reader.cancel();throw Error('Bounded native SDK evidence required')}chunks.push(Buffer.from(next.value))}const raw=Buffer.concat(chunks);try{return JSON.parse(raw.toString('utf8'))}finally{raw.fill(0)}}finally{reader.releaseLock();for(const chunk of chunks)chunk.fill(0)}};
// Fixed native qualification shutdown checks the existing runtime drain authority.
// No renderer field or model assertion can make a busy guest idle.
const readIdle=async()=>{
 const value=await sdk('/system/deploy/drain-status');
 need(value&&Object.keys(value).sort().join(',')==='activeProviderInvocations,activeProviderSessionIds,activeTaskRuns,activeWebRtcSessionIds,activeWebRtcSessions,generationId,providerTaskLinkages,success,timestamp,unknownProviderLinkages');
 need(value.success===true&&value.unknownProviderLinkages===0&&
  ['activeProviderInvocations','activeWebRtcSessions'].every(k=>Number.isSafeInteger(value[k])&&value[k]>=0&&value[k]<=1024)&&
  ['activeProviderSessionIds','activeTaskRuns','activeWebRtcSessionIds','providerTaskLinkages'].every(k=>Array.isArray(value[k])&&value[k].length<=1024)&&
  (value.generationId===null||typeof value.generationId==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(value.generationId))&&
  typeof value.timestamp==='string'&&Date.parse(value.timestamp)>=guestReadStartedAt&&Date.parse(value.timestamp)<=Date.now());
 return value;
};
const pendingDrain=value=>{
 if(value.activeProviderInvocations===0&&value.activeWebRtcSessions===0&&['activeProviderSessionIds','activeTaskRuns','activeWebRtcSessionIds','providerTaskLinkages'].every(k=>value[k].length===0))return false;
 // Inconsistent/unknown runtime projections are a hold, never a retry signal.
 need(value.activeProviderInvocations>0||value.activeWebRtcSessions>0);
 process.stdout.write(JSON.stringify({kind:'aglit-customer-native-drain-pending-v1',providerInvocations:value.activeProviderInvocations,taskRuns:value.activeTaskRuns.length,webRtcSessions:value.activeWebRtcSessions}));return true;
};
const idleBefore=data.requireIdle===true?await readIdle():undefined;
if(idleBefore&&pendingDrain(idleBefore))return;
const proof=await sdk('/customer-guest/session-authority',{action:'status'});
need(proof.state==='validated'&&proof.reason==='verified'&&proof.local_installation_id===owner.installationId&&Number.isSafeInteger(proof.validatedAt)&&proof.validatedAt<=Date.now());
const asset=/^\/session-assets\/([A-Za-z0-9_-]+)\/([A-Za-z0-9_-]+)\/native-control\/browser\/([1-9][0-9]{0,15})\/([a-f0-9]{64})\.(png|jpg)$/.exec(proof.imageAssetUri);need(asset&&asset[2]===proof.sessionId);
const sessionId=proof.sessionId,employeeId=asset[1];
const image=bytes('agents/'+employeeId+'/sessions/'+sessionId+'/native-control/browser/'+asset[3]+'/'+asset[4]+'.'+asset[5],14680064);let nativeImageSha256;try{need(asset[5]==='png'?image.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])):image[0]===255&&image[1]===216&&image[2]===255&&image.at(-2)===255&&image.at(-1)===217);nativeImageSha256=digest(image)}finally{image.fill(0)};
const agent=(await sdk('/agents/'+encodeURIComponent(employeeId))).agent;need(agent&&agent.id===employeeId&&agent.name===data.employeeName);
const snapshot=json('agents/'+employeeId+'/sessions/'+sessionId+'/agent.json',2097152);
const sessionConfigPath='agents/'+employeeId+'/sessions/'+sessionId+'/session-config.json';
const sessionConfig=json(sessionConfigPath,2097152);
// These durable dispatch projections do not grant authority: the runtime-local
// native proof above separately admits the original live provider invocation.
// Together they bind its recorded provider/model to the saved customer choice.
const harnessProvider=selection.provider==='grok'?'codex':selection.provider;
for(const projection of [snapshot,sessionConfig])need(projection.providerSettings?.chatProvider===harnessProvider&&projection.providerSettings?.chatModel===selection.model);
const dispatchSha256=digest(canonical({snapshot,sessionConfig}));
const reasonRequired=Object.values(snapshot.toolIdToAgentSpecificToolContext||{}).some(x=>x&&(x.reason===true||typeof x.reason==='string'&&x.reason.trim()));
const reasonInstruction='When calling any tool, include \`x_aglit_ai_tool_reason\` with a brief justification (e.g., "checking current page state", "clicking submit button").';
const expectedPrompt=reasonRequired&&!data.systemPrompt.includes('reason')?(data.systemPrompt?data.systemPrompt.trim()+'\n\nCRITICAL: '+reasonInstruction:'CRITICAL: '+reasonInstruction):data.systemPrompt;
need(snapshot.id===employeeId&&snapshot.name===data.employeeName&&snapshot.systemPrompt===expectedPrompt);
const configurationSha256=digest(canonical({name:snapshot.name,systemPrompt:data.systemPrompt,provider:selection.provider,model:selection.model,employeeId}));
const job=await sdk('/customer-guest/session-job-state',{sessionId});
need(job.kind==='customer-local-session-job-state-v1'&&job.local_installation_id===owner.installationId&&job.sessionId===sessionId&&job.state==='completed');
const chat=(await sdk('/chats/'+encodeURIComponent(sessionId)+'?includeMessages=true&includeToolExecutions=true&includeFullToolData=true')).conversation;
need(chat&&chat.id===sessionId&&chat.employeeId===employeeId&&!chat.sessionContext?.__aglitPlaceholderSnapshot);
const tools=(chat.toolExecutions||[]).filter(x=>typeof x.id==='string'&&x.id.startsWith('codex-native-')&&x.arguments?.native_server==='cua_repl'&&x.arguments?.native_tool==='js'&&x.metadata?.imageAssetUri===proof.imageAssetUri&&x.isError!==true&&x.approvalStatus!=='pending'&&x.approvalStatus!=='rejected'&&x.toolExecutionContext?.status==='completed'&&(x.fullToolData?.response??x.result)?.isError!==true&&(x.fullToolData?.response??x.result)?.structuredContent?.success===true);
need(tools.length===1);
// A completed controller turn is not a model answer. Require the canonical
// selected-provider producer and the latest real user boundary; never promote
// AIDE controller/status/review prose or a reasoning/progress projection.
const users=(chat.messages||[]).filter(x=>x.role==='user'&&x.hidden!==true&&typeof x.content==='string'&&x.content.trim()&&Number.isFinite(Date.parse(x.timestamp)));
need(users.length>0);const latestUserAt=Math.max(...users.map(x=>Date.parse(x.timestamp)));
const candidateReplies=(chat.messages||[]).filter(x=>{
 const m=x.metadata||{},time=Date.parse(x.timestamp);
 return x.role==='assistant'&&x.messageType==='message'&&x.hidden!==true&&typeof x.content==='string'&&x.content.trim()&&Number.isFinite(time)&&time>=proof.validatedAt&&time>=latestUserAt&&
  typeof x.id==='string'&&x.id.length>0&&m.isReasoning!==true&&m.channel!=='analysis'&&m.providerExitProgressFallback!==true&&m.progress!==true;
});
const replyArtifacts=new Map(),replies=[];
for(const message of candidateReplies){
 const m=message.metadata||{};
 // This marker was ambiguous in older producers. Admit it only from the same
 // frozen source as this native observer, whose package entry/payload is held
 // by the actual maintenance scope. The guest build-info source/fingerprint
 // above is separately bound to its admitted baseline, never caller evidence.
 if(selection.provider==='codex'&&m.provider==='codex'&&m.source===undefined&&m.chatDelivery!=='progress'&&m.fromProviderFinalAnswer===true&&typeof data.producerSourceCommit==='string'&&/^[a-f0-9]{40}$/.test(data.producerSourceCommit)&&data.producerSourceCommit===buildIdentity.sourceCommit){
  const prefix=sessionId+':'+employeeId+':codex:';
  need(m.messageId===message.id&&message.id.startsWith(prefix));
  const parts=message.id.slice(prefix.length).split(':');
  need(parts.length===2&&/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(parts[0])&&/^[A-Za-z0-9_-]{1,256}$/.test(parts[1]));
  const nativeItemId=tools[0].arguments.native_item_id;
  need(typeof nativeItemId==='string'&&/^[A-Za-z0-9_-]{1,256}$/.test(nativeItemId)&&tools[0].id==='codex-native-'+digest(sessionId+':'+parts[0]+':'+nativeItemId));
  replies.push({message,producer:'codex-explicit-final-answer',producerSourceCommit:data.producerSourceCommit,dispatchSha256,nativeToolId:tools[0].id,turnId:parts[0]});continue;
 }
 if(m.provider===harnessProvider&&m.source===undefined&&m.providerExitAutoFinalized===true){
  replies.push({message,producer:'provider-finalization',dispatchSha256});continue;
 }
 // The flag alone is not proof. Join the exact canonical completed tool-use
 // artifact and the SDK ledger to this delivered message identity and text.
 // Controller progress and ambiguous provider agent_message records never enter.
 if(m.source!=='respond_to_user'||m.fromRespondToUserTool!==true)continue;
 const matches=[];
 for(const tool of chat.toolExecutions||[]){
  if(tool.toolName!=='p1_system'||tool.arguments?.action!=='respond_to_user'||tool.isError!==false||tool.toolExecutionContext?.status!=='completed'||tool.metadata?.isExecuting!==false||tool.approvalStatus==='pending'||tool.approvalStatus==='rejected'||tool.requiresApproval===true&&tool.approvalStatus!=='approved')continue;
  const name=tool.metadata?.toolUseFileName;
  need(tool.metadata?.employeeId===employeeId&&tool.metadata?.provider==='mcp'&&typeof tool.id==='string'&&/^[A-Za-z0-9_-]{1,256}$/.test(tool.id)&&typeof name==='string'&&/^[A-Za-z0-9_.-]{1,384}\.json$/.test(name)&&name.endsWith('_'+tool.id+'.json'));
  const relative='agents/'+employeeId+'/sessions/'+sessionId+'/tool-use/'+name;
  const raw=bytes(relative,2097152);let artifact,artifactSha256;try{artifact=JSON.parse(raw.toString('utf8'));artifactSha256=digest(raw)}finally{raw.fill(0)};
  const a=artifact,response=a.response,meta=response?._meta,ledger=tool.fullToolData;
  if(meta?.finalMessage!==message.content.trim())continue;
  const time=Date.parse(a.timestamp),completed=Date.parse(a.metadata?.completedAt),began=Date.parse(tool.timestamp);
  const success=r=>r&&r.isError===false&&!r.error&&r.status!=='pending_approval'&&r.status!=='pending_execution'&&r.approvalRequired!==true&&Array.isArray(r.content)&&r.content.length===1&&r.content[0]?.type==='text'&&r.content[0]?.text==='Response delivered to the user.'&&r._meta?.toolName==='p1_system'&&r._meta?.action==='respond_to_user';
  // The SDK row owns the canonical filename selector. Completion metadata in
  // the actual private artifact does not redundantly store that filename.
  need(a.request?.toolName==='p1_system'&&a.request.arguments?.action==='respond_to_user'&&canonical(a.request.arguments)===canonical(tool.arguments)&&a.isError===false&&a.metadata?.employeeId===employeeId&&a.metadata?.provider==='mcp'&&a.metadata?.status==='completed'&&a.metadata?.isExecuting===false&&a.metadata?.approvalStatus!=='pending'&&a.metadata?.approvalStatus!=='rejected'&&(a.approvalRequired!==true||a.metadata?.approvalStatus==='approved')&&success(response)&&ledger&&success(ledger.response));
  // SDK history deliberately retains the original start timestamp when merging
  // the completion row. The private artifact's completedAt is the terminal
  // observation; the delivered message must lie inside that real execution.
  need(Number.isFinite(time)&&Number.isFinite(began)&&time===completed&&began>=latestUserAt&&began>=proof.validatedAt&&began<=Date.parse(message.timestamp)&&time>=Date.parse(message.timestamp)&&time<=Date.now());
  need(['reply','complete_task'].includes(meta.responseIntent)&&meta.responseIntent===m.responseIntent&&meta.finalMessage===message.content.trim()&&canonical(ledger.response._meta)===canonical(meta)&&canonical(ledger.request)===canonical(a.request)&&ledger.timestamp===a.timestamp&&ledger.metadata?.completedAt===a.metadata.completedAt);
  replyArtifacts.set(relative,artifactSha256);matches.push({toolId:tool.id,artifactSha256,responseSha256:digest(canonical(response)),dispatchSha256});
 }
 need(matches.length===1);replies.push({message,producer:'canonical-respond-to-user',receipt:matches[0]});
}
need(replies.length>0&&!chat.hasPendingApproval&&(!chat.pendingApprovals||chat.pendingApprovals.length===0)&&!chat.pausedAction);
// Fresh public acceptance additionally joins the actual completed native
// browser/computer/terminal artifacts. Model prose and JS source are not proof.
const freshNativeTools=()=>{
 const rows=chat.toolExecutions||[];
 const completed=x=>x&&x.isError===false&&x.toolExecutionContext?.status==='completed'&&x.metadata?.isExecuting===false&&x.approvalStatus!=='pending'&&x.approvalStatus!=='rejected'&&x.arguments?.userInitiated!==true&&x.metadata?.source!=='user';
 const response=x=>x.fullToolData?.response??x.result;
 const visual=(name,type)=>rows.filter(x=>completed(x)&&x.toolName===name&&x.id?.startsWith('codex-native-')&&x.arguments?.native_server==='cua_repl'&&x.arguments?.native_tool==='js'&&x.metadata?.provider==='codex'&&x.metadata?.source==='codex_native_control'&&x.metadata?.imageAssetUri?.includes('/native-control/'+type+'/')&&response(x)?.isError===false&&response(x)?.structuredContent?.success===true&&response(x)?.structuredContent?.imageAssetUri===x.metadata.imageAssetUri);
 const browser=visual('codex_native_browser','browser').find(x=>x.metadata.imageAssetUri===proof.imageAssetUri);
 const computer=visual('codex_native_cua','app').at(-1);
 if(!browser||!computer)return;
 let nonce;try{const url=new URL(browser.metadata.url);if(url.origin!=='https://example.com')return;nonce=url.searchParams.get('aglit-native-proof');}catch{return;}
 if(typeof nonce!=='string'||!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(nonce))return;
 const marker='AGLIT_FRESH_TERMINAL_'+nonce;
 const terminal=rows.find(x=>{
  if(!completed(x)||response(x)?.isError!==false)return false;
  const original=response(x),result=original?._meta?.result;
  if(x.toolName==='p1_terminal'&&x.arguments?.action==='type'&&x.metadata?.provider==='mcp')return result?.commandExitCode===0&&result?.isProcessRunning===false&&result?.submitCommand===true&&result?.commandAlreadyRunning===false&&result?.inputAppendedNotExecuted===false&&typeof result?.output==='string'&&result.output.trim()===marker;
  // Admit native exec only when the original provider result carries typed
  // stdout and exit status. A human-readable 'exit 0' string is insufficient.
  const native=original?.structuredContent;
  return x.id?.startsWith('codex-native-')&&x.metadata?.source==='codex-lifecycle-hook'&&['exec_command','functions.exec_command','Bash'].includes(x.metadata?.nativeToolName)&&native?.exit_code===0&&typeof native?.stdout==='string'&&native.stdout.trim()===marker;
 });
 if(!terminal)return;
 const artifact=x=>{
  const name=x.metadata.toolUseFileName;need(typeof name==='string'&&/^[A-Za-z0-9_.-]{1,384}\.json$/.test(name)&&name.endsWith('_'+x.id+'.json'));
  const raw=bytes('agents/'+employeeId+'/sessions/'+sessionId+'/tool-use/'+name,2097152);let a,sha;try{a=JSON.parse(raw.toString('utf8'));sha=digest(raw)}finally{raw.fill(0)};
  replyArtifacts.set('agents/'+employeeId+'/sessions/'+sessionId+'/tool-use/'+name,sha);
  need(a.request?.toolName===x.toolName&&canonical(a.request.arguments)===canonical(x.arguments)&&a.isError===false&&a.metadata?.employeeId===employeeId&&a.metadata?.isExecuting===false&&a.response?.isError===false&&canonical(a.response)===canonical(response(x))&&canonical(a.request)===canonical(x.fullToolData?.request));
  return{executionId:x.id,artifactSha256:sha,resultSha256:digest(canonical(a.response))};
 };
 const image=x=>{
  const prefix='/session-assets/'+encodeURIComponent(employeeId)+'/'+encodeURIComponent(sessionId)+'/';
  need(x.metadata.imageAssetUri.startsWith(prefix));const relative=x.metadata.imageAssetUri.slice(prefix.length);
  need(/^native-control\/(?:browser|app)\/[A-Za-z0-9_-]{1,256}\/[a-f0-9]{64}\.(?:png|jpg)$/.test(relative));
  const b=bytes('agents/'+employeeId+'/sessions/'+sessionId+'/'+relative,14680064);let sha;try{need(b.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))||b[0]===255&&b[1]===216&&b.at(-2)===255&&b.at(-1)===217);sha=digest(b)}finally{b.fill(0)};
  replyArtifacts.set('agents/'+employeeId+'/sessions/'+sessionId+'/'+relative,sha);
  return{...artifact(x),imageSha256:sha};
 };
 const nonceSha256=digest(nonce);return{kind:'aglit-customer-fresh-native-tools-v1',sessionId,nonceSha256,ledgerSha256:digest(canonical([browser,computer,terminal])),browser:image(browser),computer:image(computer),terminal:{...artifact(terminal),stdoutSha256:digest(marker),nonceSha256,exitCode:0}};
};
const nativeToolChecks=freshNativeTools();
const taskId=chat.taskId||chat.sessionContext?.taskId||null;need(taskId===null||typeof taskId==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(taskId));
const result={buildIdentity,configurationSha256,guestIdentitySha256:digest(canonical({...owner,enrollmentRevision:null})),providerIdentitySha256:digest(canonical({provider:account.provider,accountId:account.accountId,installationId:account.installationId,vmId:account.vmId,hostBinding:owner.hostBinding})),ownerSha256:digest(canonical(owner)),selectionSha256:digest(canonical(selection)),accountSha256:digest(canonical(account)),
 runtime:{sessionId,employeeId,conversationSha256:digest(canonical(chat)),toolLedgerSha256:digest(canonical(tools)),modelReplySha256:digest(canonical(replies)),taskId,sessionState:'completed',nativeProofSha256:digest(canonical(proof)),nativeImageSha256,validatedAt:proof.validatedAt,provider:selection.provider,model:selection.model,...(nativeToolChecks?{nativeToolChecks}:{})}};
if(data.viewer){
 const view=data.viewer;need(['chatSessionId','sessionId','streamId'].every(k=>typeof view[k]==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(view[k])));
 const log=json('sessions/'+view.chatSessionId+'/user-actions.json',1048576);need(log.sessionId===view.chatSessionId&&Array.isArray(log.actions));
 const actions=log.actions.filter(x=>x.source==='webrtc'&&['key','type','click'].includes(x.type)&&x.timestampMs>=view.createdAt&&x.target?.chatSessionId===view.chatSessionId&&x.target?.webrtcSessionId===view.sessionId&&x.target?.streamId===view.streamId&&x.target?.streamType==='desktop'&&typeof x.inputDebugId==='string'&&x.inputDebugId.length>0);
 need(actions.length>0);const action=actions[actions.length-1];result.input={sessionId:view.chatSessionId,webRtcSessionId:view.sessionId,streamId:view.streamId,inputDebugId:action.inputDebugId,action:action.type,nativeActionSha256:digest(canonical(action)),dispatchedAt:action.timestampMs};
}
need(canonical(chat)===canonical((await sdk('/chats/'+encodeURIComponent(sessionId)+'?includeMessages=true&includeToolExecutions=true&includeFullToolData=true')).conversation));
need(canonical(proof)===canonical(await sdk('/customer-guest/session-authority',{action:'status'}))&&canonical(job)===canonical(await sdk('/customer-guest/session-job-state',{sessionId})));
need(canonical(owner)===canonical(json('native-local-owner.json'))&&canonical(selection)===canonical(json(process.platform==='win32'?'windows-model-selection.json':'mac-model-selection.json')));
if(cliBuild)need(canonical(await readCliBuildInfo(root,nativeCliControl))===canonical(cliBuild));
need(dispatchSha256===digest(canonical({snapshot:json('agents/'+employeeId+'/sessions/'+sessionId+'/agent.json',2097152),sessionConfig:json(sessionConfigPath,2097152)})));
for(const [relative,expected] of replyArtifacts){const b=bytes(relative,2097152);try{need(digest(b)===expected)}finally{b.fill(0)}}
if(idleBefore){const after=await readIdle();need(after.generationId===idleBefore.generationId&&Date.parse(after.timestamp)>=Date.parse(idleBefore.timestamp));if(pendingDrain(after))return;}
for(const file of privateWindows)checkWindows(file);result.guestReadStartedAt=guestReadStartedAt;result.guestReadCompletedAt=Date.now();process.stdout.write(JSON.stringify(result));`;

// A read whose closure is uncertain blocks further reads; it cannot accumulate
// detached collectors while the host remains open or is trying to quit.
const macObservationChildren=new Set<ReturnType<typeof spawn>>();
const {processIdentity:observationProcessIdentity}=require('../../host-setup-shared/src/native/customer-download-process.cjs');
export async function readCustomerMacDownloadObservation(deps:{sshArgs:readonly string[];destination:string;signal:AbortSignal;assertLive():Promise<void>},data:object):Promise<any>{
 await deps.assertLive();if(deps.signal.aborted||macObservationChildren.size)throw Error('Original guest observation revoked or closure unconfirmed');
 const hostReadStartedAt=Date.now();
 const result=await new Promise<string>((resolve,reject)=>{
  const child=spawn('/usr/bin/ssh',[...deps.sshArgs,deps.destination,guestProgram(guestPrelude+CUSTOMER_DOWNLOAD_GUEST_OBSERVATION+guestEnd)],{stdio:['pipe','pipe','ignore']});
  macObservationChildren.add(child);
  let output='',failed=false,closed=false,settled=false,stopping=false,original:any;
  const timers:ReturnType<typeof setTimeout>[]=[];
  const fail=()=>{if(!settled){settled=true;reject(Error('Original guest observation unavailable; preserve any uncertain owned collector'));}};
  const signalOwned=(signal:'SIGTERM'|'SIGKILL')=>{
   if(closed||child.exitCode!==null||!original)return;
   try{const current=observationProcessIdentity(child.pid);if(current.birthDigest===original.birthDigest&&current.executable===original.executable&&current.executable==='/usr/bin/ssh')child.kill(signal);}catch{/* Uncertain identity never authorizes a signal. */}
  };
  const stop=()=>{
   failed=true;if(stopping)return;stopping=true;signalOwned('SIGTERM');
   timers.push(setTimeout(()=>signalOwned('SIGKILL'),3000));
   timers.push(setTimeout(fail,6000));
  };
  child.once('spawn',()=>{try{original=observationProcessIdentity(child.pid);if(original.executable!=='/usr/bin/ssh')throw Error();if(stopping)signalOwned('SIGTERM');}catch{stop();}});
  child.stdout.on('data',b=>{if(Buffer.byteLength(output)+b.length>16384){output='';stop();}else if(!stopping)output+=b;});
  child.once('error',stop);child.stdin.on('error',stop);
  child.once('close',code=>{
   closed=true;macObservationChildren.delete(child);for(const timer of timers)clearTimeout(timer);deps.signal.removeEventListener('abort',stop);
   if(settled)return;settled=true;if(failed||code!==0||deps.signal.aborted)reject(Error('Original guest observation unavailable'));else resolve(output);
  });
  timers.push(setTimeout(stop,45000));deps.signal.addEventListener('abort',stop,{once:true});
  if(deps.signal.aborted)stop();child.stdin.end(JSON.stringify(data));
 });
 await deps.assertLive();if(deps.signal.aborted)throw Error('Original guest observation revoked');return {...JSON.parse(result),hostReadStartedAt,hostReadCompletedAt:Date.now()};
}
