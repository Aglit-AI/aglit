import {app,type BrowserWindow} from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {buildRemoteBrowserRoutePath} from '../../types/src/generated/runtime-api-types';
import {CUSTOMER_HOST_CONSOLE_ORIGIN,CUSTOMER_HOST_CONSOLE_SETUP} from '../../host-setup-shared/src/contracts/customer-host-console';
import type {CustomerHostRequest,CustomerHostResponse} from '../../host-setup-shared/src/contracts/customer-host-sdk';

type DesktopVideoSample={width:number;height:number;frames:number|null};
// The publisher sends a 2x2 initialization frame before a desktop capture exists.
function desktopVideo(sample:DesktopVideoSample|undefined):sample is DesktopVideoSample&{frames:number}{
 return Boolean(sample&&sample.width>2&&sample.height>2&&sample.frames!==null);
}
function advancingDesktopVideo(before:DesktopVideoSample[],after:DesktopVideoSample[]):boolean{
 return after.some((sample,index)=>desktopVideo(sample)&&desktopVideo(before[index])&&sample.frames>before[index].frames!);
}

/** One bounded native-binding and exact-tab focus check through the real tool. */
function nativeFocusBindingQuery(nonce:string){
 return `Use your browser tool to open https://example.org and read its title. Omit the optional visible setting for Chrome. Read the documented native browser API first. In a separate browser execute call, bind that exact observed tab using cua.getTab(observedTabId,{browser:observedBrowserId}); assign its returned Tab object to a variable. Use only those actual observed IDs, never another tab. In the following separate browser execute call, read that bound tab's documented getAXState method. In another separate execute call, capture that same bound tab with nodeRepl.emitImage(await originalTab.screenshot()). Do not navigate, focus, close, or change any other tab, use CDP, or install another extension. Then invoke the browser tool focus action on that same observed native stream and report its actual result; do not use a workaround if it fails. After that use the browser management capability to read the original tab and original window, and emit nodeRepl.write(${JSON.stringify(nonce+'_BROWSER_FOCUS:')}+JSON.stringify({tabId:tab.id,windowId:tab.windowId,active:tab.active,focused:window.focused})) with the actual returned objects. Only the exact observed tab may be focused. Do not attempt a workaround if an operation is unavailable. Use the terminal tool to print ${nonce}. Reply with ${nonce}, the page title and actual observed focus flags. Do not speak or play audio, read credentials, or interact with the physical host. All activity stays inside this mini computer.`;
}

function focusBindingObservation(value:any){
 if(!value||typeof value!=='object'||Array.isArray(value))return null;
 const id=(item:unknown)=>typeof item==='string'?item.slice(0,160):typeof item==='number'&&Number.isSafeInteger(item)?String(item):null;
 return {keys:Object.keys(value).slice(0,20).map(key=>key.slice(0,80)),kind:id(value.kind),browserId:id(value.browserId),extensionInstanceId:id(value.extensionInstanceId),screenshotTabId:id(value.screenshot?.tabId)};
}

/** Explicit bounded operator workflow. Every call uses the real renderer preload,
 * native sender checks, enrolled VM and guest SDK; no credential or grant override. */
export async function inspectWindowsDevelopmentProduct(window:BrowserWindow,profile:string,entry:string,refreshApplication?:()=>Promise<void>,inspectNativeTabs?:()=>Promise<unknown>){
 if(app.isPackaged||process.platform!=='win32'||!process.argv.includes('--background')||window.webContents.getURL()!==entry)throw Error('Bounded native product inspection required');
 const replyOnly=process.argv.includes('--inspect-chat-reply'),toolReply=process.argv.includes('--inspect-tool-reply');
 const reconnectOnly=process.argv.includes('--inspect-reconnect');
 const stability=process.argv.includes('--inspect-connection-stability')||reconnectOnly;
 const desktopUiOnly=process.argv.includes('--inspect-desktop-ui');
 if(replyOnly&&toolReply)throw Error('Choose one native product inspection');
 const id=randomUUID(),file=path.join(profile,'development-product-'+id+'.json');
 const evidence:Record<string,unknown>={kind:replyOnly?'aglit-windows-development-chat-reply-v1':toolReply?'aglit-windows-development-tool-reply-v1':'aglit-windows-development-product-v1',phase:'accounts',startedAt:new Date().toISOString()};
 const save=()=>fs.writeFileSync(file,JSON.stringify(evidence),{mode:0o600});save();
 const capture=async(suffix='')=>{
  evidence.hostWindow={visible:window.isVisible(),minimized:window.isMinimized(),bounds:window.getBounds()};save();
  evidence.hostLayout=await window.webContents.executeJavaScript(`(()=>{const header=document.querySelector('.aglit-remote-workspace-header');const bounds=header?.getBoundingClientRect();return {classes:document.documentElement.className.slice(0,256),platform:window.electronAPI?.platform??null,header:bounds?{top:bounds.top,height:bounds.height,bottom:bounds.bottom}:null,nativeRowHeight:getComputedStyle(document.body,'::before').height}})()`).catch(()=>({unavailable:true}));
  if(window.isMinimized())window.restore();window.show();window.focus();
  await new Promise(resolve=>setTimeout(resolve,250));
  let timeout:ReturnType<typeof setTimeout>|undefined;
  try{
   const image=await Promise.race([window.webContents.capturePage(undefined,{stayAwake:true}),new Promise<never>((_,reject)=>{timeout=setTimeout(()=>reject(Error('Host capture deadline exceeded')),10000);})]);
   fs.writeFileSync(path.join(profile,'development-product-'+id+suffix+'.png'),image.toPNG(),{flag:'wx',mode:0o600});
   return {captured:true};
  }catch(error){return {captured:false,reason:error instanceof Error&&['UnknownVizError','Host capture deadline exceeded'].includes(error.message)?error.message:'Host capture unavailable'};}
  finally{if(timeout)clearTimeout(timeout);}
 };
 let employeeId:string|undefined,sessionId:string|undefined,auditDeviceId:string|undefined;
 const native=async(expression:string)=>window.webContents.executeJavaScript(expression);
 const request=async(operationId:string,pathParams:Record<string,string>={},query:Record<string,string>={},body?:unknown)=>{
  const packet:CustomerHostRequest={version:1,operationId,pathParams,query,...(operationId==='getChat'?{chatRead:true as const}:{}),...(body===undefined?{}:{body})};
  const response:CustomerHostResponse=await native('window.electronAPI.customerHost.request('+JSON.stringify(packet)+')');
  if(!response||!Number.isInteger(response.status)||response.status<200||response.status>=300)throw Error('Native '+operationId+' returned HTTP '+response?.status);
  if(typeof response.bodyBase64!=='string'||response.bodyBase64.length>4*1024*1024)throw Error('Bounded native response required');
  if(operationId==='getChat'){
   const receipt=response.chatReadReceipt;
   if(receipt?.kind!=='customer-host'||receipt.employeeId!==query.employeeId||receipt.sessionId!==pathParams.sessionId||
      typeof receipt.deviceId!=='string'||!/^[a-zA-Z0-9_-]{1,160}$/.test(receipt.deviceId)||auditDeviceId&&auditDeviceId!==receipt.deviceId)
    throw Error('Original protected chat identity required');
   auditDeviceId=receipt.deviceId;
  }
  return JSON.parse(Buffer.from(response.bodyBase64,'base64').toString('utf8'));
 };
 try{
  const initial=await native('window.electronAPI.customerSetup.getState()');
  if(initial?.vm?.state!=='enrolled'||!initial.draft)throw Error('Existing configured development computer required');
  employeeId=initial.vm.configuration?.employeeId;
  evidence.resources=(await native('window.electronAPI.customerSetup.getVmResources()')).values;
  if(initial.vm.selectionLocked&&employeeId){
   // Match the real renderer: a configured computer keeps its enrolled account.
   // Account detection requires live guest proof and is for editable setup.
   evidence.model=initial.draft.model;evidence.preservedAccount=true;
  }else{
   await native('window.electronAPI.customerSetup.detectAccounts()');
   const state=await native('window.electronAPI.customerSetup.getState()');
   const account=state.modelAccounts?.find((value:any)=>value.provider==='codex'&&value.status==='connected');
   if(!account?.models?.length)throw Error('Connected Codex account models unavailable');
   const model=account.models.some((value:any)=>value.id===state.draft.model)?state.draft.model:account.defaultModel;
   if(typeof model!=='string'||!account.models.some((value:any)=>value.id===model))throw Error('Available account default model required');
   const draft={employeeName:state.draft.employeeName,systemPrompt:state.draft.systemPrompt,providers:['codex'],primaryProvider:'codex',model};
   evidence.model=model;evidence.availableModels=account.models.length;
   await native('window.electronAPI.customerSetup.saveConfiguration('+JSON.stringify(draft)+')');
  }
  evidence.phase='connecting';save();
  let activationFailure:string|undefined;
  void native('window.electronAPI.customerSetup.activateVm()').catch(error=>{activationFailure=error instanceof Error?error.message.slice(0,240):'Native activation unavailable';});
  // Cover the existing two-minute boot and four-minute native-app recovery budgets.
  const deadline=Date.now()+(refreshApplication?45*60000:10*60000);
  while(!window.isDestroyed()&&window.webContents.getURL()!==CUSTOMER_HOST_CONSOLE_SETUP){
   if(activationFailure)throw Error(activationFailure);
   if(Date.now()>deadline)throw Error('Desktop connection deadline exceeded');
   await new Promise(resolve=>setTimeout(resolve,500));
  }
  if(window.isDestroyed())throw Error('Host closed before Desktop connected');
  if(refreshApplication){evidence.phase='updating';save();await refreshApplication();evidence.applicationRefreshed=true;}
  const connection=await native('window.electronAPI.customerHost.getConnectionState()');
  if(connection?.state!=='ready')throw Error('Live native Desktop connection required');
  evidence.connectionState=connection.state;evidence.phase='chat';save();
  // Preserve the actual connected UI before a long model/tool run, so a bad
  // frontend load cannot hide behind an otherwise working native API.
  evidence.connectedUi=await native('({path:location.pathname,title:document.title,headings:[...document.querySelectorAll("h1,h2,[role=alert]")].map(item=>item.textContent?.slice(0,160)).slice(0,8)})');
  evidence.connectedScreenshot=await capture('-connected');save();
  if(inspectNativeTabs){evidence.phase='native-tabs';save();evidence.nativeTabs=await inspectNativeTabs();evidence.phase='chat';save();}
  if(!replyOnly){
   evidence.phase='desktop-ui';save();
   const video='[...document.querySelectorAll("video")].filter(item=>item.getClientRects().length).map(item=>({width:item.videoWidth,height:item.videoHeight,frames:item.getVideoPlaybackQuality?.().totalVideoFrames??null}))';
   const until=Date.now()+90000;let advancing=false;
   while(Date.now()<until){
    const before=await native(video) as DesktopVideoSample[];
    await new Promise(resolve=>setTimeout(resolve,1500));
    const after=await native(video) as Array<{width:number;height:number;frames:number|null}>;
    evidence.videoBefore=before;evidence.videoAfter=after;
    if(advancingDesktopVideo(before,after)){advancing=true;break;}
   }
   evidence.renderer=await native('({path:location.pathname,text:document.body.innerText.slice(-12000),videos:document.querySelectorAll("video").length,frames:document.querySelectorAll("iframe").length,viewerSteps:(window.__aglitRemoteDesktopWebRtcDebugState?.viewerSteps??[]).slice(-20).map(item=>({step:item.step,peer:item.peerConnectionState,ice:item.peerIceConnectionState,httpStatus:item.httpStatus,errorCode:item.errorCode}))})');
   evidence.initialVideo={before:evidence.videoBefore,after:evidence.videoAfter,advancing};
   evidence.initialVideoScreenshot=await capture(desktopUiOnly?'':'-video-ready');save();
   if(desktopUiOnly){
    evidence.screenshot=evidence.initialVideoScreenshot;evidence.acceptance={connection:true,desktopStream:advancing,hostScreenshot:(evidence.screenshot as {captured:boolean}).captured};
    evidence.phase=advancing?'passed':'incomplete';evidence.completedAt=new Date().toISOString();save();return;
   }
   // Collect the independent model/tool proof even when capture is unavailable.
   // Final acceptance still requires real, advancing desktop frames.
   evidence.phase='chat';save();
  }
  const agents=await request('listAgents');
  if(!employeeId||!Array.isArray(agents.agents)||!agents.agents.some((value:any)=>value.id===employeeId))throw Error('Original configured agent not present');
  const initialized=await request('initSession',{}, {},{employeeId,userInitiated:true,focus:false});
  if(initialized.success!==true||typeof initialized.sessionId!=='string'||!/^[a-f0-9-]{36}$/.test(initialized.sessionId))throw Error('Native chat initialization unavailable');
  sessionId=initialized.sessionId;evidence.sessionId=sessionId;evidence.employeeId=employeeId;save();
  const nonce='AGLIT_LOCAL_'+id.replace(/-/g,'');
  const query=replyOnly?'Reply with exactly '+nonce+'. This is a chat-only check; no tools or task list are needed.':toolReply?nativeFocusBindingQuery(nonce):'This is an authorized local mini-computer check. First read the documented browser API, then use your browser tool to open https://example.org. In a separate execute call bind that exact observed tab with cua.getTab(observedTabId,{browser:observedBrowserId}), using only its actual returned IDs, and retain the returned Tab object. In another separate execute call read getAXState on that bound tab and its page title. Then capture that same bound tab with nodeRepl.emitImage(await originalTab.screenshot()), using your actual variable name, and retain its observed native stream for the later focus check. For Chrome, omit the optional visible setting because that browser has no visibility capability; its window stays inside the visible mini-computer desktop. Keep browser interaction in the browser tool. Next use your computer tool to open a new Windows Notepad window, type '+nonce+' into its new unsaved document, and capture that Notepad window. With Notepad in front, use the browser tool focus action on the original observed Chrome stream and confirm that exact tab is active. With Chrome in front, use the computer tool focus action on the observed Notepad stream and confirm that same Notepad window is selected. Select the observed Notepad target from the native inventory. Close only your new unsaved Notepad window without saving after capture. Next use your terminal tool to print '+nonce+'. Keep all operations inside this mini computer. Do not speak or play audio, read credentials, send messages to people, install software, or interact with the physical host. Then reply with '+nonce+' and each observed result.';
  const packet:CustomerHostRequest={version:1,operationId:'providerStreamPublic',pathParams:{},query:{},body:{employeeId,sessionId,query}};
  const runStream=(packet:CustomerHostRequest,timeout:number)=>native('(async()=>{const result={status:null,ended:false,error:false,timedOut:false,bytes:0};let close;await new Promise(async(resolve,reject)=>{const timer=setTimeout(()=>{result.timedOut=true;close?.();resolve(undefined)},'+timeout+');try{close=await window.electronAPI.customerHost.openStream('+JSON.stringify(packet)+',event=>{if(event.type==="open")result.status=event.status;if(event.type==="data")result.bytes+=event.bytesBase64.length;if(event.type==="end"||event.type==="error"){result.ended=event.type==="end";result.error=event.type==="error";clearTimeout(timer);resolve(undefined)}})}catch(error){clearTimeout(timer);reject(error)}});close?.();return result})()');
  evidence.stream=await runStream(packet,replyOnly?90000:20*60000);save();
  evidence.phase='chat-result';save();
  const chat=await request('getChat',{sessionId:sessionId!},{employeeId:employeeId!,messageLimit:'50',toolExecutionLimit:'50',includeMessages:'true',includeToolExecutions:'true',includeFullToolData:'true'});
  const conversation=chat.conversation??{};
  const messages=Array.isArray(chat.messages)?chat.messages:Array.isArray(conversation.messages)?conversation.messages:[];
  evidence.chatKeys=Object.keys(chat);evidence.conversationKeys=Object.keys(conversation);
  evidence.assistantNonce=messages.some((message:any)=>message.role==='assistant'&&JSON.stringify(message.content??message.text??'').includes(nonce));
  evidence.retryNotices=messages.filter((message:any)=>message.role==='assistant'&&JSON.stringify(message.content??message.text??'').includes('Retrying your request; your task is still open.')).length;
  evidence.messageRoles=messages.map((message:any)=>message.role??message.type??'unknown');
  const tools=Array.isArray(conversation.toolExecutions)?conversation.toolExecutions:[];
  const completedTool=(tool:any)=>(tool.toolExecutionContext?.status??tool.status)==='completed'&&tool.isError!==true&&!tool.error;
  const summary=(value:unknown)=>JSON.stringify(value, (key,item)=>/token|password|authorization|secret|cookie/i.test(key)?'[redacted]':typeof item==='string'&&item.length>2000?item.slice(0,2000)+'[truncated]':item)?.slice(0,4000)??null;
  evidence.toolExecutions=tools.map((tool:any)=>({nativeBrowserBinding:focusBindingObservation(tool.result?._meta?.['codex/toolSurface']),name:tool.toolExecutionContext?.resolvedToolId??tool.toolId??tool.toolName??tool.name??null,status:tool.toolExecutionContext?.status??tool.status??null,hasError:tool.isError===true||!!tool.error,arguments:summary(tool.arguments),result:summary(tool.result),nativeCapture:summary(tool.result?._meta?.['aglit/windowsNativeCapture']),presentation:summary(tool.presentation),computerFocus:(tool.toolExecutionContext?.resolvedToolId??tool.toolId??tool.toolName??tool.name)==='p1_codex_computer'&&completedTool(tool)&&tool.result?._meta?.action==='focus'&&tool.result?.structuredContent?.success===true,browserFocus:(tool.toolExecutionContext?.resolvedToolId??tool.toolId??tool.toolName??tool.name)==='p1_codex_browser'&&completedTool(tool)&&tool.result?._meta?.action==='focus'&&tool.result?.structuredContent?.success===true,terminalMarker:(tool.toolExecutionContext?.resolvedToolId??tool.toolId??tool.toolName??tool.name)==='p1_terminal'&&completedTool(tool)&&JSON.stringify(tool.result??{}).includes(nonce),browserTitle:(tool.toolExecutionContext?.resolvedToolId??tool.toolId??tool.toolName??tool.name)==='p1_codex_browser'&&completedTool(tool)&&JSON.stringify(tool.result??{}).includes('Example Domain'),computerCapture:completedTool(tool)&&typeof tool.result?._meta?.['aglit/windowsNativeCapture']?.sha256==='string'&&tool.result._meta['aglit/windowsNativeCapture'].window?.title?.includes(nonce.slice(0,24))===true}));
  evidence.assistantMessages=messages.filter((message:any)=>message.role==='assistant').map((message:any)=>({kind:message.messageType??null,content:summary(message.content)}));
  evidence.pausedAction=summary(conversation.pausedAction);evidence.pendingApprovals=summary(conversation.pendingApprovals);
  evidence.messageToolCalls=messages.flatMap((message:any)=>Array.isArray(message.toolCalls)?message.toolCalls.map((tool:any)=>({name:tool.name,status:tool.status??null})):[]);
  evidence.phase='video-read';save();
  const video='[...document.querySelectorAll("video")].filter(video=>video.getClientRects().length).map(video=>({width:video.videoWidth,height:video.videoHeight,readyState:video.readyState,time:video.currentTime,frames:video.getVideoPlaybackQuality?.().totalVideoFrames??null}))';
  evidence.videoBefore=await native(video);await new Promise(resolve=>setTimeout(resolve,1500));evidence.videoAfter=await native(video);
  evidence.phase='host-capture';save();evidence.screenshot=await capture();
  const before=evidence.videoBefore as DesktopVideoSample[],after=evidence.videoAfter as DesktopVideoSample[];
  const stream=evidence.stream as {status:number|null;ended:boolean;error:boolean;timedOut:boolean};
  evidence.acceptance={computer:(evidence.toolExecutions as Array<{computerCapture:boolean}>).some(tool=>tool.computerCapture),chat:stream.status===200&&stream.ended&&!stream.error&&!stream.timedOut&&evidence.assistantNonce===true,terminal:(evidence.toolExecutions as Array<{terminalMarker:boolean}>).some(tool=>tool.terminalMarker),browser:(evidence.toolExecutions as Array<{browserTitle:boolean}>).some(tool=>tool.browserTitle),desktopStream:advancingDesktopVideo(before,after)};
  if(toolReply){
    const prefix=nonce+'_BROWSER_FOCUS:';
    const receipts=tools.filter((tool:any)=>(tool.toolExecutionContext?.resolvedToolId??tool.toolId??tool.toolName??tool.name)==='p1_codex_browser'&&completedTool(tool)).flatMap((tool:any)=>(tool.result?.content??[]).filter((item:any)=>item.type==='text'&&typeof item.text==='string'&&item.text.startsWith(prefix)));
    let proof:{tabId:number;windowId:number;active:boolean;focused:boolean}|undefined;
    for(const item of receipts){try{const value=JSON.parse(item.text.slice(prefix.length).split(/\r?\n/,1)[0]);if(Object.keys(value).sort().join(',')==='active,focused,tabId,windowId'&&Number.isSafeInteger(value.tabId)&&value.tabId>0&&Number.isSafeInteger(value.windowId)&&value.windowId>0&&value.active===true&&value.focused===true)proof=value;}catch{}}
    evidence.browserManagement=proof??{unverified:true};
    evidence.acceptance={...(evidence.acceptance as Record<string,boolean>),browserManagementFocus:Boolean(proof)};
  }
  if(!replyOnly)evidence.acceptance={...(evidence.acceptance as Record<string,boolean>),...(!toolReply?{computerFocus:(evidence.toolExecutions as Array<{computerFocus:boolean}>).some(tool=>tool.computerFocus)}:{}),browserFocus:(evidence.toolExecutions as Array<{browserFocus:boolean}>).some(tool=>tool.browserFocus)};
  if(toolReply){const {computer,...required}=evidence.acceptance as Record<string,boolean>;evidence.acceptance=required;}
  if(replyOnly)evidence.acceptance={chat:stream.status===200&&stream.ended&&!stream.error&&!stream.timedOut&&evidence.assistantNonce===true};
  evidence.acceptance={...(evidence.acceptance as Record<string,boolean>),retryFree:evidence.retryNotices===0};
  if(!replyOnly)evidence.acceptance={...(evidence.acceptance as Record<string,boolean>),hostScreenshot:(evidence.screenshot as {captured:boolean}).captured};
  // Keep outstanding tool failures in acceptance, but still reproduce an
  // independent transport failure rather than hiding it behind a focus failure.
  if(stability&&(evidence.acceptance as Record<string,boolean>).chat){
    evidence.phase='repeat-replies';const repeated:Array<unknown>=[];evidence.repeatedReplies=repeated;save();
    for(let i=1;i<=2;i++){
      const marker=nonce+'_FOLLOWUP_'+i;
      const result=await runStream({...packet,body:{employeeId,sessionId,query:'Reply with exactly '+marker+'. No tools are needed.'}},90000);
      const stored=await request('getChat',{sessionId:sessionId!},{employeeId:employeeId!,messageLimit:'100',includeMessages:'true'});
      const history=stored.messages??stored.conversation?.messages??[];
      const delivered=history.some((message:any)=>message.role==='assistant'&&JSON.stringify(message.content??message.text??'').includes(marker));
      const retry=history.some((message:any)=>message.role==='assistant'&&JSON.stringify(message.content??message.text??'').includes('Retrying your request; your task is still open.'));
      repeated.push({stream:result,delivered,retry});save();
      if(result.status!==200||!result.ended||result.error||result.timedOut||!delivered||retry)throw Error('Repeated chat reply did not complete cleanly');
    }
    evidence.acceptance={...(evidence.acceptance as Record<string,boolean>),repeatChat:repeated.length===2};
    evidence.phase=reconnectOnly?'pre-reconnect-video':'stream-stability';const samples:Array<{frames:number;time:number}>=[];evidence.stabilitySamples=samples;evidence.fullConnectionHold=!reconnectOnly;save();
    const firstFrameDeadline=Date.now()+60000;
    let firstFrame=false;
    while(Date.now()<firstFrameDeadline){
      const videos=await native(video) as Array<{width:number;height:number;frames:number|null}>;
      if(videos.some(item=>desktopVideo(item)&&item.frames>0)){firstFrame=true;break;}
      await new Promise(resolve=>setTimeout(resolve,2000));
    }
    if(!firstFrame){evidence.renderer=await native('({readyState:document.readyState,visibility:document.visibilityState,title:document.title,videoElements:document.querySelectorAll("video").length,frameElements:document.querySelectorAll("iframe").length,connectingDesktop:document.body.textContent.includes("Connecting to interactive desktop"),reconnecting:document.body.textContent.includes("Reconnecting"),headings:[...document.querySelectorAll("h1,h2,[role=alert]")].map(item=>item.textContent?.slice(0,160)).slice(0,8)})');save();throw Error('Desktop video did not produce a visible first frame');}
    // Cross the original 15-minute native relay deadline with the same session.
    const sampleCount=reconnectOnly?2:72;
    for(let i=0;i<sampleCount;i++){
      await new Promise(resolve=>setTimeout(resolve,15000));
      if((await native('window.electronAPI.customerHost.getConnectionState()'))?.state!=='ready')throw Error('Native connection dropped during stream observation');
      const videos=await native(video) as Array<{width:number;height:number;frames:number|null;time:number}>;
      const current=videos.find(desktopVideo);
      if(!current||samples.length&&current.frames!<=samples[samples.length-1].frames)throw Error('Desktop frames stopped advancing');
      samples.push({frames:current.frames!,time:current.time});save();
    }
    evidence.stableScreenshot=await capture(reconnectOnly?'-before-reopen':'-stable');
    const reopenTiming:{[key:string]:string|number}={stopRequestedAt:new Date().toISOString()};
    evidence.reopenTiming=reopenTiming;
    const stopStarted=performance.now();
    evidence.phase='save-reopen';save();await native('window.electronAPI.customerSetup.stopVm()');
    reopenTiming.stopMs=Math.round(performance.now()-stopStarted);reopenTiming.stoppedAt=new Date().toISOString();save();
    await window.loadURL(entry);
    const preserved=await native('window.electronAPI.customerSetup.getState()');
    if(preserved.vm?.vmId!==initial.vm.vmId||preserved.vm?.configuration?.employeeId!==employeeId)throw Error('Mini computer identity changed after save');
    // Reopen includes the same two-minute guest boot and eight-minute installed
    // app bootstrap budgets. An observation deadline must not imply VM loss.
    const activateStarted=performance.now();reopenTiming.activateRequestedAt=new Date().toISOString();save();
    void native('window.electronAPI.customerSetup.activateVm()').catch(()=>undefined);const until=Date.now()+10*60000;
    while(window.webContents.getURL()!==CUSTOMER_HOST_CONSOLE_SETUP){
      if(window.isDestroyed()||Date.now()>until)throw Error('Mini computer did not reconnect after save');await new Promise(resolve=>setTimeout(resolve,500));
    }
    if((await native('window.electronAPI.customerHost.getConnectionState()'))?.state!=='ready')throw Error('Original Desktop did not reconnect');
    reopenTiming.connectedAt=new Date().toISOString();reopenTiming.activateToReadyMs=Math.round(performance.now()-activateStarted);save();
    const marker=nonce+'_RECONNECTED';
    evidence.reconnectStream=await runStream({...packet,body:{employeeId,sessionId,query:'Reply with exactly '+marker+'. No tools are needed.'}},90000);
    const restored=await request('getChat',{sessionId:sessionId!},{employeeId:employeeId!,messageLimit:'100',includeMessages:'true'});
    const history=restored.messages??restored.conversation?.messages??[];
    const returned=history.some((message:any)=>message.role==='assistant'&&JSON.stringify(message.content??message.text??'').includes(marker));
    const retained=history.some((message:any)=>message.role==='assistant'&&JSON.stringify(message.content??message.text??'').includes(nonce)&&!JSON.stringify(message.content??message.text??'').includes(marker));
    const retry=history.some((message:any)=>message.role==='assistant'&&JSON.stringify(message.content??message.text??'').includes('Retrying your request; your task is still open.'));
    const resumed=evidence.reconnectStream as {status:number;ended:boolean;error:boolean;timedOut:boolean};
    // A fresh reply proves the model path, not the reopened desktop stream.
    const reopenedDeadline=Date.now()+60000;
    let reopenedVideo=false;
    while(Date.now()<reopenedDeadline){
      const before=await native(video) as Array<{width:number;height:number;frames:number|null}>;
      await new Promise(resolve=>setTimeout(resolve,1500));
      const after=await native(video) as Array<{width:number;height:number;frames:number|null}>;
      if(advancingDesktopVideo(before,after)){
        evidence.reopenedVideo={before,after};reopenedVideo=true;break;
      }
    }
    evidence.reopenedScreenshot=await capture('-reopened');
    reopenTiming.replyAndVideoVerifiedAt=new Date().toISOString();reopenTiming.activateToVerifiedMs=Math.round(performance.now()-activateStarted);save();
    evidence.acceptance={...(evidence.acceptance as Record<string,boolean>),desktopStream:true,hostScreenshot:(evidence.stableScreenshot as {captured:boolean}).captured,...(reconnectOnly?{}:{streamStability:samples.length===sampleCount}),reconnect:retained&&returned&&resumed.status===200&&resumed.ended&&!resumed.error&&!resumed.timedOut&&!retry};
    evidence.acceptance={...(evidence.acceptance as Record<string,boolean>),reopenedDesktopStream:reopenedVideo};
  }
  if(!replyOnly&&(evidence.acceptance as Record<string,boolean>).chat){
    evidence.phase='audit-ui';save();
    if(!auditDeviceId)throw Error('Original protected audit device required');
    const auditPath=buildRemoteBrowserRoutePath('deviceChatSession',{deviceId:auditDeviceId,sessionId:sessionId!});
    await window.loadURL(CUSTOMER_HOST_CONSOLE_ORIGIN+auditPath+'?audit=1&employeeId='+encodeURIComponent(employeeId!));
    const until=Date.now()+20000;
    while(Date.now()<until&&!await native('document.body.innerText.includes('+JSON.stringify(nonce)+')'))await new Promise(resolve=>setTimeout(resolve,500));
    if(!await native('document.body.innerText.includes('+JSON.stringify(nonce)+')')){
      evidence.auditRoute=await native('({path:location.pathname,headings:[...document.querySelectorAll("h1,h2,[role=alert]")].map(item=>item.textContent?.slice(0,160)).slice(0,8)})');
      evidence.auditScreenshot=await capture('-audit-unavailable');save();throw Error('Original session is not visible in the audit UI');
    }
    evidence.ui=await native(`({text:document.body.innerText.slice(-24000),images:[...document.images].filter(item=>item.getClientRects().length).slice(0,64).map(item=>({alt:item.alt,title:item.title,label:item.parentElement?.textContent?.slice(0,120),width:item.width,height:item.height,naturalWidth:item.naturalWidth,naturalHeight:item.naturalHeight,source:item.src.startsWith('data:')?item.src.split(';')[0]:new URL(item.src,location.href).pathname})),buttons:[...document.querySelectorAll('button')].filter(item=>item.getClientRects().length).slice(0,100).map(item=>({label:item.getAttribute('aria-label'),title:item.title,text:item.innerText.slice(0,120),disabled:item.disabled}))})`);
    evidence.auditScreenshot=await capture('-audit-ui');save();if(!(evidence.auditScreenshot as {captured:boolean}).captured)throw Error('Host audit UI capture unavailable');
  }
  evidence.phase=Object.values(evidence.acceptance as Record<string,boolean>).every(Boolean)?'passed':'incomplete';evidence.completedAt=new Date().toISOString();save();
 }catch(error){evidence.phase='failed';evidence.reason=error instanceof Error?error.message.replace(/(?:https?|wss?):\/\/\S+/g,'[endpoint]').slice(0,512):'Native product inspection unavailable';save();}
 finally{if(employeeId&&sessionId&&!window.isDestroyed()&&window.webContents.getURL().startsWith(CUSTOMER_HOST_CONSOLE_ORIGIN+'/')){await request('stopChat',{sessionId},{},{source:'stop_button'}).catch(()=>{});}}
}
