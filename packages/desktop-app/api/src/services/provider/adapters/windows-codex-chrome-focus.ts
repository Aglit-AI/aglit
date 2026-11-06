import {randomUUID} from 'node:crypto';
import {execFile} from 'node:child_process';
import {parseWindowsChromeTabFocusPlan,parseWindowsChromeTabFocusRequest,type WindowsChromeTabFocusRequest,type WindowsNativeChromeWindow} from '../../../../../../host-setup-shared/src/contracts/windows-chrome-tab-focus';
import {windowsChromeTabFocusProgram} from '../../../../../../host-setup-shared/src/native/windows-chrome-tab-focus';
import {withWindowsHideExecFile} from '../../../utils/subprocess';
import {nativeRecord,type CodexNativeTarget,type NativeRecord} from '../../core/browser/codex-browser-extension-service';

type Execute=(code:string,title:string)=>Promise<{result:NativeRecord}>;
/** The provider supplies its original registry context and rechecks BOTH browser
 * and desktop permissions. Target IDs and observations grant no authority. */
export async function focusWindowsCodexChromeTab(target:Readonly<CodexNativeTarget>,execute:Execute,
  activateWindow:(window:Readonly<WindowsNativeChromeWindow>)=>Promise<void>,
  authorize:()=>Promise<void>,signal?:AbortSignal):Promise<{success:boolean;error?:string}>{
  const tabId=Number(target.tabId);
  if(process.platform!=='win32'||target.appId!=='com.google.Chrome'||!Number.isSafeInteger(tabId)||tabId<=0||
    !target.browserId||!target.extensionInstanceId)throw Error('Original native Chrome target required');
  await authorize();signal?.throwIfAborted();
  const nonce=randomUUID().replace(/-/g,''),variable='aglitChromeFocus_'+nonce,prefix='AGLIT_CHROME_FOCUS_'+nonce+':';
  const read=async(code:string,title:string)=>{
    // The pinned native adapter supplies the actual browser context even for
    // read-only calls. Missing or changed identity remains a hard failure.
    const {result}=await execute(code,title);
    if(result.isError)throw Error('Original native Chrome observation unavailable');
    const meta=nativeRecord(nativeRecord(result._meta)['codex/toolSurface']);
    if(meta.kind!=='browserUse'||meta.browserFamily!=='chrome'||String(meta.browserId)!==target.browserId||
      meta.extensionInstanceId!==target.extensionInstanceId)
      throw Error('Original native Chrome instance could not be verified');
    const receipts=(Array.isArray(result.content)?result.content:[]).filter((v:any)=>v?.type==='text'&&typeof v.text==='string'&&v.text.startsWith(prefix));
    if(receipts.length!==1)throw Error('Original native Chrome focus receipt unavailable');
    return JSON.parse(String(receipts[0].text).slice(prefix.length));
  };
  const initialized=await execute('var '+variable+' = await cua.getBrowser();','Identify the original Chrome browser');
  if(initialized.result.isError)throw Error('Original native Chrome browser unavailable');
  const planCode=(prepare:boolean)=>`await (async()=>{
    const browser=${variable};
    if(String(browser.browserId)!==${JSON.stringify(target.browserId)})throw Error("Original browser changed");
    const management=await browser.capabilities.get("management");
    const tab=await management.tabs.get(${tabId});
    if(tab.id!==${tabId}||!Number.isSafeInteger(tab.windowId)||!Number.isSafeInteger(tab.index)||tab.index<0)throw Error("Original tab changed");
    const original=await management.windows.get(tab.windowId);
    if(original.incognito===true||!["left","top","width","height"].every(k=>Number.isSafeInteger(original[k])))throw Error("Original window geometry unavailable");
    const tabs=await management.tabs.query({windowId:tab.windowId});
    if(!Array.isArray(tabs)||tabs.length<1||tabs.length>4096||tabs.filter(t=>t.id===tab.id&&t.index===tab.index).length!==1)throw Error("Original tab layout changed");
    if(Number.isInteger(tab.groupId)&&tab.groupId>=0){
      const groups=await management.tabGroups.query({windowId:tab.windowId});
      const group=groups.find(g=>g.id===tab.groupId);
      if(!group||group.shared===true)throw Error("Original tab group unavailable");
      if(${prepare}&&group.collapsed===true)await management.tabGroups.update(group.id,{collapsed:false});
    }
    if(${prepare})await management.windows.update(tab.windowId,original.state==="minimized"?{focused:true,state:"normal"}:{focused:true});
    const current=await management.tabs.get(tab.id),window=await management.windows.get(tab.windowId);
    const layout=await management.tabs.query({windowId:tab.windowId});
    if(current.windowId!==tab.windowId||current.index!==tab.index||layout.length!==tabs.length)throw Error("Original tab layout changed");
    nodeRepl.write(${JSON.stringify(prefix)}+JSON.stringify({tabId:current.id,windowId:current.windowId,position:current.index+1,count:layout.length,
      bounds:{left:window.left,top:window.top,width:window.width,height:window.height}}));
  })()`;
  const checked=(value:any)=>{
    if(!value||typeof value!=='object'||Object.keys(value).sort().join(',')!=='bounds,count,position,tabId,windowId'||value.tabId!==tabId||
      !Number.isSafeInteger(value.windowId)||value.windowId<=0)throw Error('Original Chrome window receipt required');
    return {windowId:value.windowId,plan:parseWindowsChromeTabFocusPlan({position:value.position,count:value.count,bounds:value.bounds})};
  };
  const before=checked(await read(planCode(false),'Locate the original Chrome tab and window'));
  await authorize();signal?.throwIfAborted();
  const observed=checked(await read(planCode(true),'Focus the original Chrome window'));
  if(observed.windowId!==before.windowId||observed.plan.position!==before.plan.position||observed.plan.count!==before.plan.count)throw Error('Original native Chrome tab layout changed');
  const plan=observed.plan;
  const env={...process.env};for(const name of Object.keys(env))if(name.toLowerCase()==='psmodulepath')delete env[name];
  const nativeRequest=async(input:WindowsChromeTabFocusRequest)=>{
    const request=parseWindowsChromeTabFocusRequest(input);
    await authorize();signal?.throwIfAborted();
    const raw=await new Promise<string>((resolve,reject)=>{
      const child=execFile('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
        ['-NoLogo','-NoProfile','-NonInteractive','-WindowStyle','Hidden','-STA','-EncodedCommand',Buffer.from(windowsChromeTabFocusProgram,'utf16le').toString('base64')],
        withWindowsHideExecFile({env,timeout:30000,maxBuffer:4096,signal}), (error,stdout,stderr)=>{
          if(!error){resolve(String(stdout));return;}
          // Report only closed native stages, never raw PowerShell output, page
          // text, paths or credentials. Preserve the original hard failure.
          const stages=['Original interactive desktop required','Original Google Chrome publisher required',
            'Original Chrome window is missing or ambiguous','Original native tab is missing or ambiguous',
            'Native tab selection is unavailable','Original Chrome window focus failed','Native tab selection changed',
            'Original Chrome window changed'];
          const stage=stages.find(value=>String(stderr).includes(value));
          reject(Error(stage??(error.killed?'Native Chrome focus helper exceeded its deadline':'Native Chrome tab selection could not be verified')));
        });
      child.stdin?.on('error',()=>{});child.stdin?.end(JSON.stringify(request));
    });
    const native=JSON.parse(raw);
    if(Object.keys(native).sort().join(',')!=='count,kind,pid,position,selected,windowId'||
      native.kind!==(request.operation==='locate'?'aglit-native-chrome-tab-window-v1':'aglit-native-chrome-tab-focus-v1')||
      typeof native.selected!=='boolean'||(request.operation==='select'&&native.selected!==true)||native.position!==plan.position||native.count!==plan.count||
      !Number.isSafeInteger(native.windowId)||native.windowId<=0||!Number.isSafeInteger(native.pid)||native.pid<=0||native.pid>0xffffffff)
      throw Error('Native Chrome focus result unavailable');
    return native;
  };
  const original=await nativeRequest({operation:'locate',plan});
  await authorize();signal?.throwIfAborted();
  await activateWindow({id:original.windowId,pid:original.pid});
  const native=await nativeRequest({operation:'select',plan,nativeWindow:{id:original.windowId,pid:original.pid}});
  if(native.windowId!==original.windowId||native.pid!==original.pid)throw Error('Original native Chrome window changed');
  await authorize();signal?.throwIfAborted();
  const after=await read(`await (async()=>{
    const management=await ${variable}.capabilities.get("management");
    const tab=await management.tabs.get(${tabId}),window=await management.windows.get(${observed.windowId});
    nodeRepl.write(${JSON.stringify(prefix)}+JSON.stringify({tabId:tab.id,windowId:tab.windowId,active:tab.active,focused:window.focused}));
  })()`,'Verify the original Chrome tab is active');
  if(Object.keys(after).sort().join(',')!=='active,focused,tabId,windowId'||after.tabId!==tabId||after.windowId!==observed.windowId||
    after.active!==true||after.focused!==true)throw Error('Original Chrome tab focus did not survive native verification');
  return {success:true};
}
