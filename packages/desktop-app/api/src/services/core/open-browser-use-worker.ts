/**
 * Browser-only code facade. Node REPL execution is unrestricted and is admitted
 * by the canonical tool provider; it is not a security sandbox. Browser transport
 * and evidence stay in the parent, with an invocation token on every RPC.
 */
export const OPEN_BROWSER_WORKER_SOURCE = String.raw`
const { parentPort } = require('node:worker_threads');
const repl = require('node:repl');
const { PassThrough } = require('node:stream');
const { AsyncLocalStorage } = require('node:async_hooks');
const owner = new AsyncLocalStorage();
const pending = new Map();
let sequence = 0, active, documentationShown = false;
const documentation = [
  'Open Browser Use JavaScript API (connected Chrome only):',
  'const browser = await cua.getBrowser(); await browser.nameSession("TICKET · task title");',
  'await cua.getState(); // lists existing tabs; do not claim another session’s tabs',
  'const tab = await cua.getTab(actualTabId, {browser:"chrome"});',
  'const tab = await cua.createBrowserTab("chrome", "https://example.com", {sessionName:"TICKET · task title"});',
  'Dedicated empty QA session only: const qa = await browser.openQAWindow(url); // separate unfocused Chrome window, same browser profile',
  'After load check await qa.check() or await qa.check("iframe") for a same-origin guest. Require ready before and after interactions. Browser frames do not prove app progress.',
  'Use only qa.tab, never focus it. Always await qa.close() and verify closed, including if hidden or blocked.',
  'await tab.goto(url); await tab.reload(); await tab.getState();',
  'console.log(await tab.playwright.domSnapshot()); console.log(await tab.playwright.evaluate(() => document.title));',
  'await tab.playwright.getByRole("button", {name:"Continue"}).click();',
  'await tab.playwright.locator("input").fill(text);',
  'await tab.getScreenshot(); await tab.cua.click({x,y}); await tab.cua.type({text});',
  'At most 2 screenshot attempts and 2 emitted images per execution, including automatic previews and direct CDP capture. Inspect those frames before requesting more in another call.',
  'await tab.cua.keypress({key:"Enter"}); await tab.cua.scroll({x,y,deltaX,deltaY});',
  'await tab.cdp.send(method, params); // exact tab, existing admission remains enforced',
  'await browser.tabs.list(); await tab.markHandoff(); await tab.close();',
  'Close temporary tabs you opened when you finish with them. Tabs you opened that stay unclaimed close about 10 minutes after the session ends; user tabs and markHandoff() tabs stay open.',
  'await cua.rewriteDocumentation(); // repeat this documentation'
].join('\n');
const rpc = (method, params = {}) => {
  const invocationId = owner.getStore();
  if (!invocationId || active?.id !== invocationId) return Promise.reject(Error('Browser invocation is no longer active'));
  const id = ++sequence;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    parentPort.postMessage({ type: 'native', id, invocationId, method, params });
  });
};
const output = value => {
  if (active?.id !== owner.getStore()) throw Error('Browser invocation is no longer active');
  active.content.push({ type:'text', text:typeof value === 'string' ? value : JSON.stringify(value, null, 2) ?? String(value) });
};
const emitImage = async value => {
  if (active?.id !== owner.getStore()) throw Error('Browser invocation is no longer active');
  const appendImage = item => {
    if (active.content.filter(value => value.type === 'image').length >= 2)
      throw Error('Image limit reached (2 per execution). Inspect the emitted frames, then use a separate call for another image.');
    active.content.push(item);
  };
  if (value?.content) {
    for (const item of value.content) if (item.type === 'image') appendImage({ type:'image', data:item.data, mimeType:item.mimeType });
    return;
  }
  let data, mimeType = 'image/png';
  if (typeof value === 'string' && value.startsWith('data:image/')) {
    const match = /^data:(image\/(?:png|jpeg));base64,(.+)$/.exec(value);
    if (!match) throw Error('Unsupported image');
    mimeType = match[1]; data = match[2];
  } else {
    const bytes = value?.bytes ?? value;
    mimeType = value?.mimeType ?? mimeType;
    data = Buffer.from(bytes).toString('base64');
  }
  appendImage({ type:'image', data, mimeType });
};
const idOf = value => {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id <= 0) throw Error('An exact native browser tab ID is required');
  return id;
};
const cdp = async (id, method, commandParams = {}) => {
  await rpc('attach', {tabId:id});
  return rpc('executeCdp', {target:{tabId:id}, method, commandParams});
};
const evaluate = async (id, expression) => {
  // Renew Aglit's bounded background-render lease on the exact admitted page.
  // This presentation event grants no account, device or tool authority.
  const activeExpression = '(()=>{window.dispatchEvent(new Event("aglitBrowserAutomationActivity"));return ('+expression+')})()';
  const result = await cdp(id, 'Runtime.evaluate', { expression:activeExpression, returnByValue:true, awaitPromise:true });
  if (result?.exceptionDetails) {
    const details=result.exceptionDetails, exception=details.exception;
    // CDP's text is usually only "Uncaught"; retain the actual page error.
    throw Error(exception?.description ?? (exception && 'value' in exception ? String(exception.value) : details.text) ?? 'Browser evaluation failed');
  }
  return result?.result?.value;
};
const locator = (id, expression) => ({
  async click() { return evaluate(id, '(()=>{const e='+expression+';if(!e)throw Error("Element not found");e.click();return true})()'); },
  async fill(value) { return evaluate(id, '(()=>{const e='+expression+';if(!e)throw Error("Element not found");e.focus();const d=Object.getOwnPropertyDescriptor(Object.getPrototypeOf(e),"value");if(d?.set)d.set.call(e,'+JSON.stringify(value)+');else e.value='+JSON.stringify(value)+';e.dispatchEvent(new Event("input",{bubbles:true}));e.dispatchEvent(new Event("change",{bubbles:true}));return true})()'); },
  async textContent() { return evaluate(id, '('+expression+')?.textContent ?? null'); },
  async count() { return evaluate(id, '('+expression+') ? 1 : 0'); }
});
function tab(value) {
  const id = idOf(value);
  const state = async () => {
    const inventory = await rpc('getUserTabs');
    const tabs = Array.isArray(inventory) ? inventory : inventory?.tabs ?? [];
    const info = tabs.find(t => Number(t.id) === id);
    if (!info) throw Error('Original browser tab is unavailable');
    output(info);
    return info;
  };
  const screenshot = async (options = {}) => {
    const result = await rpc('capture', {tabId:id});
    if (options.emit !== false) await emitImage(result);
    return Buffer.from(result.content.find(x=>x.type==='image').data, 'base64');
  };
  const click = async (point, options = {}) => {
    if (!Array.isArray(point) || point.length !== 2) throw Error('Browser click requires viewport coordinates');
    const [x,y] = point, button = options.mouseButton || 'left', clickCount = options.clickCount || 1;
    await cdp(id,'Input.dispatchMouseEvent',{type:'mousePressed',x,y,button,clickCount});
    return cdp(id,'Input.dispatchMouseEvent',{type:'mouseReleased',x,y,button,clickCount});
  };
  const pressKey = async (_element, chord) => {
    const parts = String(chord).split('+'), original = parts.pop();
    let modifiers = 0;
    for (const part of parts) {
      const flag = {alt:1,ctrl:2,control:2,super:4,meta:4,shift:8}[part.toLowerCase()];
      if (!flag) throw Error('Unsupported browser key modifier'); modifiers |= flag;
    }
    const aliases = {Return:'Enter',Escape:'Escape',BackSpace:'Backspace',Delete:'Delete',Left:'ArrowLeft',Right:'ArrowRight',Up:'ArrowUp',Down:'ArrowDown',Prior:'PageUp',Next:'PageDown',space:' '};
    const key = aliases[original] || original;
    const virtuals = {Enter:13,Escape:27,Backspace:8,Tab:9,Delete:46,ArrowLeft:37,ArrowUp:38,ArrowRight:39,ArrowDown:40,Home:36,End:35,PageUp:33,PageDown:34,' ':32};
    const windowsVirtualKeyCode = virtuals[key] || (key?.length === 1 ? key.toUpperCase().charCodeAt(0) : undefined);
    if (!key || !windowsVirtualKeyCode) throw Error('Unsupported browser key');
    const params = {key,windowsVirtualKeyCode,modifiers};
    await cdp(id,'Input.dispatchKeyEvent',{type:'keyDown',...params,...(!modifiers && key.length===1 ? {text:key} : {})});
    return cdp(id,'Input.dispatchKeyEvent',{type:'keyUp',...params});
  };
  const playwright = {
    waitForEvent:async (event, options={}) => {
      if (event !== 'filechooser') throw Error('Unsupported browser event');
      const chooser = await rpc('waitForFileChooser',{tabId:id,timeoutMs:options.timeoutMs || 10000});
      return {isMultiple:()=>chooser.isMultiple===true,setFiles:files=>rpc('setFileChooserFiles',{fileChooserId:chooser.fileChooserId,files:Array.isArray(files)?files:[files]})};
    },
    domSnapshot: () => evaluate(id, 'document.body?.innerText ?? ""'),
    evaluate: (expression) => evaluate(id, typeof expression === 'function' ? '('+expression.toString()+')()' : String(expression)),
    getByText: (text, options = {}) => locator(id, 'Array.from(document.querySelectorAll("body *")).find(e=>'+(options.exact ? 'e.textContent === ' : 'e.textContent?.includes(')+JSON.stringify(text)+(options.exact ? '' : ')')+')'),
    getByRole: (role, options = {}) => locator(id, 'Array.from(document.querySelectorAll('+JSON.stringify('[role="'+role+'"],'+({button:'button',link:'a',textbox:'input,textarea',checkbox:'input[type=checkbox]'}[role] || '[data-no-role]'))+')).find(e=>'+(options.name ? '(e.getAttribute("aria-label") || e.textContent || "").trim() === '+JSON.stringify(options.name) : 'true')+')'),
    locator: selector => locator(id, 'document.querySelector('+JSON.stringify(selector)+')')
  };
  return Object.freeze({
    id:String(id), browserId:'chrome', playwright,
    click,
    drag:async (from,to) => {
      await cdp(id,'Input.dispatchMouseEvent',{type:'mousePressed',x:from[0],y:from[1],button:'left',buttons:1,clickCount:1});
      await cdp(id,'Input.dispatchMouseEvent',{type:'mouseMoved',x:to[0],y:to[1],button:'left',buttons:1});
      return cdp(id,'Input.dispatchMouseEvent',{type:'mouseReleased',x:to[0],y:to[1],button:'left',buttons:0,clickCount:1});
    },
    typeText:(_element,text)=>cdp(id,'Input.insertText',{text}),
    paste:(_element,text,options={})=>{if(options.format && options.format!=='text')throw Error('Native browser paste supports text');return cdp(id,'Input.insertText',{text});},
    pressKey,
    scroll:(point,direction,pages=1)=>cdp(id,'Input.dispatchMouseEvent',{type:'mouseWheel',x:point[0],y:point[1],deltaX:['left','right'].includes(direction)?(direction==='left'?-1:1)*700*pages:0,deltaY:['up','down'].includes(direction)?(direction==='up'?-1:1)*700*pages:0}),
    getState:state, getScreenshot:screenshot, screenshot:()=>screenshot({emit:false}),
    getAXState:playwright.domSnapshot,
    getAXStateAndScreenshot:async () => ({state:await playwright.domSnapshot(), screenshot:await screenshot()}),
    goto:url=>rpc('navigateTab',{tabId:id,url}),
    evaluate:playwright.evaluate, domSnapshot:playwright.domSnapshot,
    reload:()=>rpc('reloadTab',{tabId:id}),
    close:()=>rpc('closeTab',{tabId:id}),
    focus:()=>rpc('focusTab',{tabId:id}),
    markHandoff:()=>rpc('markHandoff',{tabId:id}),
    cdp:{send:(method,params)=>cdp(id,method,params)},
    cua:{
      click:async ({x,y,button='left',clickCount=1})=>{await cdp(id,'Input.dispatchMouseEvent',{type:'mousePressed',x,y,button,clickCount});return cdp(id,'Input.dispatchMouseEvent',{type:'mouseReleased',x,y,button,clickCount});},
      type:({text})=>cdp(id,'Input.insertText',{text}),
      keypress:async ({key})=>{await cdp(id,'Input.dispatchKeyEvent',{type:'keyDown',key});return cdp(id,'Input.dispatchKeyEvent',{type:'keyUp',key});},
      scroll:({x=0,y=0,deltaX=0,deltaY=0})=>cdp(id,'Input.dispatchMouseEvent',{type:'mouseWheel',x,y,deltaX,deltaY})
    }
  });
}
// Runs in the admitted page. Browser frames alone cannot prove game movement.
function sampleQAFrames(selector) {
  const frame = selector ? document.querySelector(selector) : null;
  const doc = selector ? frame?.contentDocument : document;
  const view = doc?.defaultView;
  if (!view || doc.URL === 'about:blank') return {ready:false,reason:'document-unavailable'};
  const visible = () => !document.hidden && doc.visibilityState === 'visible' && view.innerWidth > 0 && view.innerHeight > 0 &&
    (!frame || (frame.isConnected && frame.contentDocument === doc && !frame.inert &&
      frame.checkVisibility({visibilityProperty:true,opacityProperty:true}) &&
      frame.getBoundingClientRect().bottom > 0 && frame.getBoundingClientRect().top < innerHeight &&
      frame.getBoundingClientRect().right > 0 && frame.getBoundingClientRect().left < innerWidth));
  return new Promise(resolve => {
    let request, first;
    const finish = (reason,last) => {
      clearTimeout(timer);
      view.cancelAnimationFrame(request);
      document.removeEventListener('visibilitychange',changed);
      resolve({ready:reason==='advancing',reason,visibility:doc.visibilityState,
        width:view.innerWidth,height:view.innerHeight,first,last});
    };
    const changed = () => finish('visibility-changed');
    const timer = setTimeout(()=>finish('frame-timeout'),2500);
    const step = time => {
      if (!visible()) return finish('hidden-or-unavailable');
      if (first !== undefined && time > first) return finish('advancing',time);
      first = time;
      request = view.requestAnimationFrame(step);
    };
    document.addEventListener('visibilitychange',changed);
    if (!visible()) return finish('hidden-or-unavailable');
    request = view.requestAnimationFrame(step);
  });
}
async function openQAWindow(url) {
  const target = new URL(url);
  if (!['https:','http:'].includes(target.protocol) || target.username || target.password)
    throw Error('QA requires an HTTP(S) URL without embedded credentials');
  if ((await rpc('getInfo'))?.metadata?.isolatedQAWindow !== true)
    throw Error('Connected extension lacks isolated QA windows. No tab opened.');
  const created = await rpc('createTab',{isolatedQAWindow:true});
  const id = idOf(created.id);
  const guest = tab(id);
  let closing;
  const close = () => closing ??= (async () => {
    await guest.close();
    const inventory = await rpc('getTabs');
    const tabs = Array.isArray(inventory) ? inventory : inventory?.tabs;
    if (!Array.isArray(tabs) || tabs.some(t=>Number(t.id)===id))
      throw Error('QA tab closure unconfirmed. Do not retry.');
    return {closed:true,tabId:id};
  })();
  const check = async (selector='') => {
    if (closing) throw Error('QA window already closing');
    if (typeof selector !== 'string') throw Error('Expected an optional frame selector');
    const sample = await evaluate(id,'('+sampleQAFrames.toString()+')('+JSON.stringify(selector)+')');
    return sample ?? {ready:false,reason:'no-frame-evidence'};
  };
  try {
    if (created.isolatedQAWindow !== true) throw Error('QA window not confirmed');
    await guest.goto(target.href);
    return Object.freeze({tab:guest,check,close});
  } catch (error) {
    await close();
    throw error;
  }
}
const browser = Object.freeze({
  openQAWindow,
  id:'chrome',
  nameSession:name=>rpc('nameSession',{name}),
  getTabs:()=>rpc('getTabs'),
  tabs:{list:()=>rpc('getTabs'), new:async options=>createTab(options?.url), get:id=>tab(id)},
  getUserTabs:()=>rpc('getUserTabs'),
  newTab:async options=>createTab(options?.url),
  getTab:async id=>{await rpc('claimUserTab',{tabId:idOf(id)});return tab(id);},
  cdp:{send:(id,method,params)=>cdp(idOf(id),method,params)},
  client:{request:rpc}
});
async function createTab(url) {
  const created = await rpc('createTab');
  const bound = tab(created.id);
  if (url) await bound.goto(url);
  return bound;
}
const cua = Object.freeze({
  getState:async ()=>{const result=await rpc('getUserTabs');output(result);return result;},
  listTabs:async (options={})=>{const result=await rpc('getUserTabs');const tabs=(Array.isArray(result)?result:result?.tabs??[]).map(value=>({...value,id:String(value.id)}));if(options.emit!==false)output(tabs);return tabs;},
  getBrowser:async options=>{if(options?.id && !['chrome','Google Chrome'].includes(options.id))throw Error('Only the connected native browser is available');return browser;},
  getTab:async (id,options={})=>{if(options.browser && options.browser!=='chrome')throw Error('Original native browser required');await rpc('claimUserTab',{tabId:idOf(id)});return tab(id);},
  createBrowserTab:async (name,url,options={})=>{if(name!=='chrome')throw Error('Use cua.createBrowserTab("chrome", url, {sessionName}) for the connected native browser');if(options.sessionName)await browser.nameSession(options.sessionName);return createTab(url);},
  rewriteDocumentation:async ()=>output(documentation)
});
const input = new PassThrough(), stream = new PassThrough();
stream.resume();
const settleError = error => { if(active?.id === owner.getStore()) active.reject(error); return 'ignore'; };
const session = repl.start({prompt:'',input,output:stream,terminal:false,useGlobal:false,ignoreUndefined:true,breakEvalOnSigint:true,handleError:settleError});
session._domain?.on('error',settleError);
session.on('error',()=>{});
Object.defineProperty(session.context,'cua',{value:cua,configurable:false,writable:false});
Object.defineProperty(session.context,'nodeRepl',{value:Object.freeze({write:output,emitImage}),configurable:false,writable:false});
session.context.console=Object.freeze({log:output,error:output,warn:output});
parentPort.on('message', async message => {
  if(message.type==='response'){
    const request=pending.get(message.id); if(!request)return; pending.delete(message.id);
    if(message.error)request.reject(Error(message.error));else request.resolve(message.result);
  } else if(message.type==='run'){
    const content=[];
    try{
      await new Promise((resolve,reject)=>{
        active={id:message.invocationId,content,reject};
        owner.run(message.invocationId,()=>{if(!documentationShown){output(documentation);documentationShown=true;}session.eval(message.code+'\n',session.context,'aglit-open-browser',(error,result)=>error?reject(error):resolve(result));});
      });
      parentPort.postMessage({type:'result',invocationId:message.invocationId,result:{content:content.length?content:[{type:'text',text:'(no output)'}],isError:false}});
    }catch(error){
      content.push({type:'text',text:'Error: '+(error?.message || String(error))});
      parentPort.postMessage({type:'result',invocationId:message.invocationId,result:{content,isError:true}});
    }finally{active=undefined;}
  }
});
`;
