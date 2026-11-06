import type {BrowserWindow} from 'electron';
import {getDefaultModel} from '@aglit-ai/types';
import {CUSTOMER_HOST_CONSOLE_ORIGIN} from '../../host-setup-shared/src/contracts/customer-host-console';
import type {CustomerDownloadQualification} from './customer-download-observer';

/** Main-only fixed acceptance journey. The source-held capability admits the
 * installed public occurrence; neither an employee selector nor argv is auth.
 * Only the ordinary setup operation produces a VM or copies an existing login.
 * Completion comes exclusively from the independent native event observer. */
export async function runCustomerPublicQualification(deps:{
 qualification:CustomerDownloadQualification;
 invoke(request:{action:string;input?:unknown}):Promise<any>;
 window():BrowserWindow;
}):Promise<void>{
 const {qualification}=deps;
 const assert=async()=>{await qualification.assert();const w=deps.window();if(w.isDestroyed()||w.webContents.isDestroyed()||!w.isVisible())throw Error('Visible original public Host required');return w;};
 const pause=()=>new Promise<void>(resolve=>setTimeout(resolve,1000));
 const invoke=async(action:string,input?:unknown)=>{await assert();const value=await deps.invoke({action,...(input===undefined?{}:{input})});await assert();return value;};
 const wait=async<T>(read:()=>Promise<T|undefined>):Promise<T>=>{for(;;){await assert();const result=await read();if(result!==undefined)return result;await pause();}};
 const ui=async(source:string)=>{const w=await assert();if(new URL(w.webContents.getURL()).origin!==CUSTOMER_HOST_CONSOLE_ORIGIN)throw Error('Original public Console required');const value=await w.webContents.executeJavaScript(source,false);await assert();return value;};
 const visible=String.raw`e=>{const r=e.getBoundingClientRect(),s=getComputedStyle(e);return r.width>0&&r.height>0&&s.visibility!=='hidden'&&s.display!=='none'&&r.left>=0&&r.top>=0&&r.right<=innerWidth&&r.bottom<=innerHeight}`;
 const press=async(labels:readonly string[])=>{
  const box=await ui(`(()=>{const visible=${visible},labels=${JSON.stringify(labels)};const rows=[...document.querySelectorAll('button')].filter(e=>visible(e)&&!e.disabled&&labels.includes(e.getAttribute('aria-label')||e.textContent.trim()));if(rows.length!==1)return null;const r=rows[0].getBoundingClientRect();return{x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)}})()`);
  if(!box)return false;const w=await assert();w.webContents.sendInputEvent({type:'mouseDown',button:'left',clickCount:1,...box});w.webContents.sendInputEvent({type:'mouseUp',button:'left',clickCount:1,...box});return true;
 };
 if(qualification.phase==='first'){
  let state=await invoke('state');
  // The ordinary setup screen owns Mac creation; qualification never starts
  // a second operation underneath its license acceptance or image download.
  if(state.vm?.state==='new'){
   // The ordinary Mac license checkbox owns acceptance before VM creation.
   // Qualification observes that operation rather than manufacturing consent.
   if(process.platform==='darwin')await wait(async()=>{const value=await invoke('state');return value.vm?.state!=='new'?true:undefined;});
   else await invoke('create-vm');
  }
  state=await wait(async()=>{const value=await invoke('state');if(value.vm?.state==='creating'||value.vm?.state==='setup'&&value.vm?.phase==='installing-windows')return;return value;});
  if(state.vm?.configuration?.employeeId||state.draft)throw Error('Entirely fresh customer setup required');
  await invoke('detect-accounts');state=await invoke('state');
  if(!state.detectedAccounts?.some((account:any)=>account.provider==='codex'&&account.status==='available'))throw Error('Existing protected Codex login required for public qualification');
  const model=getDefaultModel('codex')?.id;if(!model)throw Error('Supported Codex model required');
  await invoke('save',{employeeName:'Lucas',providers:['codex'],primaryProvider:'codex',model,systemPrompt:''});
  await invoke('activate-vm');
 }else{
  const state=await invoke('state');
  if(!state.draft||!state.vm?.configuration?.employeeId)throw Error('Original cold-reopen configuration required');
  if(state.vm?.runtime?.state!=='ready')await invoke('activate-vm');
 }
 await wait(async()=>new URL((await assert()).webContents.getURL()).origin===CUSTOMER_HOST_CONSOLE_ORIGIN?true:undefined);
 // The ordinary setup activation (and cold start recovery on reopen) owns
 // Console handoff. Native UI readiness, never a fixed delay, gates the chat.
 if(qualification.phase==='reopen')await wait(async()=>await press(['New chat'])?true:undefined);
 const prompt='Verify this freshly installed mini computer with actual tools. Capture a real nonblank app screenshot using the native computer tool. Aglit will queue the canonical native browser verification into this same running conversation. Follow that queued verification exactly, including its terminal marker. Keep the same conversation and do not change files, settings, accounts, or credentials.';
 await wait(async()=>{
  const ready=await ui(`(()=>{const visible=${visible};const rows=[...document.querySelectorAll('.pasted-content-input[contenteditable="true"]')].filter(visible);if(rows.length!==1||rows[0].textContent.trim())return false;rows[0].focus();return document.activeElement===rows[0]})()`);
  return ready?true:undefined;
 });
 const w=await assert();await w.webContents.insertText(prompt);await assert();
 await wait(async()=>await press(['Send message','Send follow-up'])?true:undefined);
 await wait(async()=>{
  await invoke('check-native-setup');
  const state=await invoke('state');
  const status=state.vm?.nativeValidation;
  if(status?.reason==='browser-action-rejected'||status?.state==='revoked')throw Error('Actual native verification rejected');
  return ['validating','validated'].includes(status?.state)?true:undefined;
 });
 await wait(async()=>{await qualification.observe();return qualification.progress().runtime?true:undefined;});
 await wait(async()=>await press(['Open desktop'])?true:undefined);
 await wait(async()=>{
  const box=await ui(`(()=>{const visible=${visible};const rows=[...document.querySelectorAll('video')].filter(e=>visible(e)&&e.srcObject instanceof MediaStream&&e.srcObject.active&&!e.paused&&e.readyState>=2&&e.videoWidth>=64&&e.videoHeight>=64);if(rows.length!==1)return null;const r=rows[0].getBoundingClientRect();return{x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)}})()`);
  if(!box)return;const current=await assert();current.webContents.sendInputEvent({type:'mouseDown',button:'left',clickCount:1,...box});current.webContents.sendInputEvent({type:'mouseUp',button:'left',clickCount:1,...box});return true;
 });
 // Observer independently verifies changing decoded/nonblank frames and the
 // guest's original WebRTC input ledger; the driver cannot assert either.
 await wait(async()=>{await qualification.observe();return Object.values(qualification.progress()).every(Boolean)?true:undefined;});
 // Exercise ordinary close/join. The collector verifies native process closure
 // before LaunchServices/the installed executable performs the cold reopen.
 if(process.platform==='win32'){
  await wait(async()=>await press(['Close desktop'])?true:undefined);
  await invoke('stop-vm');
 }
 (await assert()).close();
}
