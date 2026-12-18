import { parseNativeWindowId } from '@aglit-ai/types';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import * as path from 'node:path';

type Request = { toolName: string; args: Record<string, unknown>; reason: string; employeeId?: string; sessionId?: string; timeoutMs?: number; skipDeferredPolling?: boolean };
type Invoke = (request: any) => Promise<unknown>;
type Unwrap = (response: unknown) => Record<string, any> | null;
const directActions = new Set(['execute', 'capture', 'capture_desktop', 'start_stream', 'stop_stream', 'focus', 'close', 'fill_saved_password']);
const literal = (value: unknown): string => JSON.stringify(value ?? null);
const identifier = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() ? value.trim() : typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : undefined;
const finite = (value: unknown): number => {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error('Native control requires a finite coordinate.');
  return value;
};
const keyChord = (args: Record<string, any>): string => {
  const key = identifier(args.key);
  if (!key) throw new Error('Native key action requires a key.');
  const modifiers = args.modifiers ?? {};
  const nativeKey = key.toLowerCase() === 'enter' ? 'Return' : key;
  return [...(modifiers.command ? ['super'] : []), ...(modifiers.control ? ['ctrl'] : []),
    ...(modifiers.alt || modifiers.option ? ['alt'] : []), ...(modifiers.shift ? ['shift'] : []), nativeKey].join('+');
};

/** Local custom-tool adapter. Only native registry calls cross the authenticated boundary.
 * Native page evaluation remains read-only; there is no legacy execution fallback. */
export async function adaptNativeControl(request: Request, invoke: Invoke, unwrap: Unwrap): Promise<unknown> {
  const browser = request.toolName === 'p1_browser_use';
  const computer = request.toolName === 'p1_computer_use';
  const args = request.args as Record<string, any>;
  const action = identifier(args.action);
  if (computer && action === 'focus' && typeof args.stream_id === 'string' && !parseNativeWindowId(args.window_id)) {
    throw new Error('Native stream focus requires the exact window_id from capture.');
  }
  if ((!browser && !computer) || (action && directActions.has(action) && (action !== 'focus' || typeof args.stream_id === 'string'))) return invoke(request);
  if (!action) throw new Error('Native custom control requires an action.');
  const supported = browser
    ? new Set(['navigate', 'open_tab', 'view', 'get_state', 'list_tabs', 'list_browsers', 'list', 'list_history', 'query_dom', 'download_file', 'check_download_progress', 'execute_javascript', 'click', 'type_text', 'press_key', 'scroll', 'select_option', 'select_file', 'close_tab', 'back', 'forward', 'reload'])
    : new Set(['open', 'view', 'list', 'list_apps', 'resolve_app', 'click', 'type', 'key', 'scroll', 'drag', 'get_accessibility_tree', 'focus', 'select_menu']);
  if (!supported.has(action)) throw new Error(`Native adapter does not support ${request.toolName}.${action}; port this operation explicitly. No mutation was dispatched.`);
  if (args.browserType && !['chrome', 'Chrome', 'Google Chrome'].includes(args.browserType)) throw new Error('Native custom browser adapter supports the preinstalled Chrome extension only.');
  if (args.browserProfileId) throw new Error('Native calls use the authoritative agent profile; a caller-selected browser profile is unsupported.');
  if (browser && ['navigate','open_tab'].includes(action) && (typeof args.url !== 'string' || !/^https?:\/\//.test(args.url))) throw new Error('Native navigation requires an HTTP(S) URL.');
  const targetId = identifier(args.tabId ?? args.windowId);
  if (browser && !['navigate', 'open_tab', 'list_tabs', 'list_browsers', 'list', 'list_history'].includes(action) && !targetId) throw new Error('Native browser action requires an exact tabId.');
  let appId = identifier(args.appId);
  const windowId = identifier(args.windowId);
  const focusWindowId = computer && action === 'focus' ? parseNativeWindowId(args.windowId) : undefined;
  if (computer && action === 'focus' && !focusWindowId) throw new Error('Native app focus requires an exact windowId.');
  if (computer && !['list', 'list_apps', 'resolve_app'].includes(action) && !appId && !windowId) throw new Error('Native app action requires an exact appId or windowId.');
  if (computer && windowId && (!/^\d+$/.test(windowId) || !Number.isSafeInteger(Number(windowId)))) throw new Error('Invalid native window ID.');
  // Validate mutation arguments before initializing or selecting a target.
  let operation = '';
  const target = `aglitTarget_${randomUUID().replace(/-/g, '')}`;
  if (action === 'click') operation = args.selector
    ? `await ${target}.playwright.locator(${literal(args.selector)}).click({});`
    : `await ${target}.click([${finite(args.x)},${finite(args.y)}],{mouseButton:${literal(args.clickType === 'right' ? 'right' : 'left')},clickCount:${args.clickType === 'double' ? 2 : 1}});`;
  if (['type', 'type_text'].includes(action)) {
    if (typeof args.text !== 'string') throw new Error('Native typing requires text.');
    operation = browser && args.selector ? `await ${target}.playwright.locator(${literal(args.selector)}).${args.clear || args.clear_before_type || args.clearBeforeType ? 'fill' : 'type'}(${literal(args.text)},{});`
      : `await ${target}.typeText(${browser ? 'null,' : ''}${literal(args.text)});`;
  }
  if (['type', 'type_text'].includes(action)) {
    if (args.clear || args.clear_before_type || args.clearBeforeType) operation = `await ${target}.pressKey(${browser ? 'null,' : ''}cua.computer.target === "mac" ? "super+a" : "ctrl+a"); ` + operation;
    if (args.submit || args.submit_command || args.submitCommand) operation += ` await ${target}.pressKey(${browser ? 'null,' : ''}"Return");`;
  }
  if (['key', 'press_key'].includes(action)) {
    if (args.event && args.event !== 'press') throw new Error('Native adapter supports complete key presses only.');
    operation = `await ${target}.pressKey(${browser ? 'null,' : ''}${literal(keyChord(args))});`;
  }
  if (action === 'scroll') {
    if (!['up', 'down', 'left', 'right'].includes(args.direction)) throw new Error('Native scrolling requires a direction.');
    operation = `await ${target}.scroll([${finite(args.x)},${finite(args.y)}],${literal(args.direction)},${literal(args.pages ?? 1)});`;
  }
  if (action === 'drag') operation = `await ${target}.drag([${finite(args.startX)},${finite(args.startY)}],[${finite(args.endX)},${finite(args.endY)}]);`;
  if (action === 'select_option') {
    if (!identifier(args.selector)) throw new Error('Native select requires an observed selector.');
    operation = `await ${target}.playwright.locator(${literal(args.selector)}).selectOption(${literal(args.value ?? args.values)},{});`;
  }
  if (action === 'select_file') {
    const files = args.filePaths ?? args.files ?? (args.filePath ? [args.filePath] : []);
    if (!identifier(args.selector) || !Array.isArray(files) || !files.length || files.some(file => typeof file !== 'string' || !path.isAbsolute(file))) throw new Error('Native upload requires an observed selector and absolute file paths.');
    operation = `const chooserPending = ${target}.playwright.waitForEvent("filechooser"); await ${target}.playwright.locator(${literal(args.selector)}).click({}); const chooser = await chooserPending; await chooser.setFiles(${literal(files)},{}); value.uploaded = true;`;
  }
  if (action === 'execute_javascript') {
    if (typeof args.code !== 'string' || !args.code.trim()) throw new Error('Native page inspection requires code.');
    const hasPlan = /\baglitNative(?:Click|Fill)\s*\(/.test(args.code);
    if (hasPlan) {
      // Authored migration plans inspect DOM only. Input runs through native APIs afterward.
      const inspection = `(() => { const operations = []; const selectorFor = element => { const parts = []; for(let el=element;el && el!==document.documentElement;el=el.parentElement) { const siblings = Array.from(el.parentElement?.children ?? []).filter(sibling=>sibling.tagName===el.tagName); parts.unshift(el.tagName.toLowerCase()+':nth-of-type('+(siblings.indexOf(el)+1)+')'); } return 'html > '+parts.join(' > '); }; const aglitNativeClick = element => { const rect=element.getBoundingClientRect(); if(rect.width<=0 || rect.height<=0) throw new Error('Native input target is not visible'); operations.push({type:'click',x:rect.left+rect.width/2,y:rect.top+rect.height/2}); }; const aglitNativeFill = (element,text) => { operations.push({type:'fill',selector:selectorFor(element),text:String(text)}); }; const result = (${args.code}); return {result,operations}; })()`;
      operation = `const plan = await ${target}.playwright.evaluate(${literal(inspection)}); if(!Array.isArray(plan.operations) || plan.operations.length>20 || plan.operations.some(op=>!(op.type==='click' && Number.isFinite(op.x) && Number.isFinite(op.y) || op.type==='fill' && typeof op.selector==='string' && typeof op.text==='string'))) throw new Error('Invalid native input plan'); for(const op of plan.operations) { if(op.type==='click') await ${target}.click([op.x,op.y]); else await ${target}.playwright.locator(op.selector).fill(op.text,{}); await ${target}.getAXState({emit:false}); } value.returnValue=plan.result; value.result=plan.result;`;
    } else {
      // Read-only enforcement belongs to Codex; no CDP, page-mutation or terminal fallback.
      operation = `value.returnValue = await ${target}.playwright.evaluate(${literal(args.code)}); value.result = value.returnValue;`;
    }
  }
  if (action === 'download_file') {
    if (typeof args.url !== 'string' || !/^https?:\/\//.test(args.url)) throw new Error('Native download requires an observed HTTP(S) media URL.');
    const inspection = `(() => { const url = ${literal(args.url)}; const matches = Array.from(document.querySelectorAll('a,img,video,audio,source')).filter(el => el.href === url || el.currentSrc === url || el.src === url); if(matches.length !== 1) throw new Error('Download URL has no unique observed media element'); let el = matches[0]; if(el.tagName === 'SOURCE') el = el.parentElement; const parts = []; while(el && el !== document.documentElement) { const tag = el.tagName.toLowerCase(); const siblings = Array.from(el.parentElement?.children ?? []).filter(sibling => sibling.tagName === el.tagName); parts.unshift(tag + ':nth-of-type(' + (siblings.indexOf(el) + 1) + ')'); el = el.parentElement; } return 'html > ' + parts.join(' > '); })()`;
    operation = `const selector = await ${target}.playwright.evaluate(${literal(inspection)}); const savedPath = await ${target}.playwright.locator(selector).downloadMedia({timeoutMs:45000}); if(!savedPath) throw new Error('Native download returned no saved file'); Object.assign(value,{status:"completed",savedPath,filePath:savedPath,localPath:savedPath,path:savedPath});`;
  }
  if (action === 'check_download_progress') {
    throw new Error('Native downloads await the saved file and return its path directly; no legacy download stream is created. Inspect the original native download result rather than replaying it.');
  }
  if (action === 'query_dom') {
    if (!identifier(args.selector)) throw new Error('Native DOM query requires an observed selector.');
    operation = `value.queryDom = {totalMatched:await ${target}.playwright.locator(${literal(args.selector)}).count()}; value.result = value.queryDom;`;
  }
  if (action === 'select_menu') {
    const parts = Array.isArray(args.menuPath) ? args.menuPath : typeof args.menuPath === 'string' ? args.menuPath.split(/\s*>\s*/) : [];
    if (!parts.length || parts.some(part => typeof part !== 'string' || !part.trim())) throw new Error('Native menu selection requires an exact menu path.');
    operation = `for(const label of ${literal(parts)}) { const ax = await ${target}.getAXState({emit:false,disableDiffing:true}); const matches = ax.split("\\n").filter(line => /menu/.test(line) && line.endsWith(" " + label)); if(matches.length !== 1) throw new Error("Native menu item is absent or ambiguous"); const index = /^\\s*(\\d+) /.exec(matches[0]); if(!index) throw new Error("Native menu item has no AX index"); await ${target}.click(Number(index[1])); }`;
  }
  // Preserve approval evidence while translating operations into the native schema.
  const approvalArgs = Object.fromEntries(['x_aglit_ai_risk_score', 'x_aglit_ai_approval_request', 'x_aglit_ai_tool_approval_image']
    .filter(key => Object.prototype.hasOwnProperty.call(args, key)).map(key => [key, args[key]]));
  const nativeInvoke = (native: Request) => invoke({ ...native, args: { ...approvalArgs, ...native.args } });
  const exec = (code: string) => nativeInvoke({ ...request, args: { ...approvalArgs, action: 'execute', code, title: request.reason.slice(0, 160) || 'Native custom-tool control' } });
  const receipt = `aglit-custom-result:${randomUUID()}:`;
  const readValue = (response: unknown): Record<string, any> => {
    const result = unwrap(response);
    if (!result || result.isError || result.success === false) throw new Error('Native custom control did not complete successfully.');
    for (const item of result.content ?? []) {
      if (item.type !== 'text') continue;
      const offset = item.text.indexOf(receipt);
      if (offset < 0) continue;
      const raw = item.text.slice(offset + receipt.length).split('\n')[0];
      try { return JSON.parse(raw); } catch { throw new Error('Invalid native custom action result.'); }
    }
    throw new Error('Native custom action returned no completion receipt; do not replay a mutation.');
  };
  const saveProof = (response: unknown): string | undefined => {
    const result = unwrap(response);
    const image = result?.content?.find((item: any) => item.type === 'image' && typeof item.data === 'string');
    const root = process.env.AGLIT_USER_DATA_PATH;
    const agent = identifier(request.employeeId ?? process.env.AGLIT_EMPLOYEE_ID);
    const session = identifier(request.sessionId ?? process.env.AGLIT_SESSION_ID);
    if (!image || !root || !agent || !session) return undefined;
    if (![agent, session].every(id => /^[a-zA-Z0-9_-]+$/.test(id))) throw new Error('Invalid native proof session path.');
    const directory = path.join(root, 'agents', agent, 'sessions', session, 'artifacts', 'native-custom-control');
    mkdirSync(directory, {recursive:true,mode:0o700});
    const filename = path.join(directory, `${randomUUID()}.${image.mimeType === 'image/jpeg' ? 'jpg' : 'png'}`);
    writeFileSync(filename, Buffer.from(image.data, 'base64'), {mode:0o600,flag:'wx'});
    return filename;
  };
  const wrap = (response: unknown, value: Record<string, any>): unknown => {
    const result = unwrap(response) ?? {};
    return { data: { result: { ...result, structuredContent: { ...(result.structuredContent ?? {}), ...value }, ...value } } };
  };
  if (browser) {
    // Each native initialization call contains exactly one documented entry point.
    const selectedBrowser = `aglitBrowser_${randomUUID().replace(/-/g, '')}`;
    await exec(`var ${selectedBrowser} = await cua.getBrowser({id:"chrome"});`);
    if (action === 'list_history') {
      const response = await exec(`{ const sessions = await ${selectedBrowser}.history({limit:${Number.isInteger(args.limit) ? Math.min(100, Math.max(1,args.limit)) : 40}}); nodeRepl.write(${literal(receipt)}+JSON.stringify({success:true,sessions,history:sessions})); }`);
      return wrap(response, readValue(response));
    }
    if (['list_tabs', 'list_browsers', 'list'].includes(action)) {
      const response = await exec(`{ const value = {success:true,${action === 'list_tabs' ? 'tabs' : 'browsers'}:await cua.${action === 'list_tabs' ? 'listTabs({browser:"chrome",emit:false})' : 'listBrowsers({emit:false})'}}; nodeRepl.write(${literal(receipt)}+JSON.stringify(value)); }`);
      return wrap(response, readValue(response));
    }
    if (['navigate', 'open_tab'].includes(action) && !targetId) {
      if (typeof args.url !== 'string' || !/^https?:\/\//.test(args.url)) throw new Error('Native navigation requires an HTTP(S) URL.');
      const label = [process.env.AGLIT_TASK_ID, process.env.AGLIT_TASK_TITLE, process.env.AGLIT_INTERNAL_CUSTOM_TOOL_ID].filter(Boolean).join(' · ') || request.reason;
      await exec(`var ${target} = await cua.createBrowserTab("chrome",${literal(args.url)},{sessionName:${literal(label.slice(0, 160))}});`);
    } else {
      await exec(`var ${target} = await cua.getTab(${literal(targetId)},{browser:"chrome"});`);
      if (['navigate', 'open_tab'].includes(action)) operation = `await ${target}.goto(${literal(args.url)});`;
    }
    if (action === 'close_tab') operation = `await ${target}.close();`;
    if (['back', 'forward', 'reload'].includes(action)) operation = `await ${target}.${action}();`;
    const response = await exec(`{ const value = {success:true,action:${literal(action)},tabId:${target}.id,windowId:${target}.id}; ${operation} ${action === 'close_tab' ? '' : `Object.assign(value, await ${target}.playwright.evaluate(() => ({url:location.href,title:document.title}))); await ${target}.markHandoff();`} nodeRepl.write(${literal(receipt)}+JSON.stringify(value)); }`);
    const value = readValue(response);
    if (['view', 'get_state', 'navigate', 'open_tab'].includes(action)) {
      const proof = await nativeInvoke({ ...request, args: { action: 'capture', target_variable: target } });
      const metadata = unwrap(proof) ?? {};
      const localProof = saveProof(proof) ?? metadata.imageAssetUri;
      return wrap(proof, { ...value, capturePath: localProof, screenshotPath: localProof });
    }
    return wrap(response, value);
  }
  const inventory = `aglitInventory_${randomUUID().replace(/-/g, '')}`;
  await exec(`var ${inventory} = await cua.getState({emit:false});`);
  if (['list', 'list_apps', 'resolve_app'].includes(action)) {
    const response = await exec(`{ const apps = ${inventory}.apps.map(app => ({...app,appId:app.id,name:app.displayName})); const windows = apps.flatMap(app => (app.windows??[]).map(w => ({...w,windowId:String(w.id),appId:app.id}))); const matches = apps.filter(app => ${literal(windowId)} ? app.windows?.some(w => String(w.id) === ${literal(windowId)}) : ${literal(appId)} ? app.id === ${literal(appId)} : app.displayName === ${literal(args.appName)}); if (${literal(action)} === 'resolve_app' && matches.length !== 1) throw new Error('Native app resolution requires one exact match'); const value = {success:true,apps,applications:apps,windows,...(${literal(action)} === 'resolve_app' ? {appId:matches[0].appId,appName:matches[0].name} : {})}; nodeRepl.write(${literal(receipt)}+JSON.stringify(value)); }`);
    return wrap(response, readValue(response));
  }
  if (!appId && windowId) {
    const resolved = await exec(`{ const matches = ${inventory}.apps.filter(app => app.windows?.some(w => String(w.id) === ${literal(windowId)})); if(matches.length !== 1) throw new Error("Native window requires one exact application match"); nodeRepl.write(${literal(receipt)}+JSON.stringify({appId:matches[0].id})); }`);
    appId = readValue(resolved).appId;
  }
  if (action === 'open') {
    await exec(`if(cua.computer.target !== "mac") { await cua.computer.launch_app({app:${literal(appId)}}); ${inventory} = await cua.getState({emit:false}); }`);
  }
  await exec(`var ${target} = await cua.getApp(cua.computer.target === "mac" ? ${literal(appId)} : (() => { const matches = ${inventory}.apps.filter(app => app.id === ${literal(appId)}).flatMap(app => app.windows ?? []).filter(window => !${literal(windowId)} || String(window.id) === ${literal(windowId)}); if(matches.length !== 1) throw new Error("Native control requires one exact window; no input was sent"); return {windowId:matches[0].id}; })());`);
  if (windowId) {
    // macOS getApp is app-scoped. Verify the private capture receipt before any input.
    const bound = unwrap(await nativeInvoke({ ...request, args: {action:'capture',target_variable:target} }));
    if (String(bound?.windowId) !== windowId) throw new Error('Native app observation does not match the requested window; no input was sent.');
  }
  const response = await exec(`{ const value = {success:true,action:${literal(action)},appId:${literal(appId)}}; ${operation} value.accessibilityTree = await ${target}.getAXState({emit:false,disableDiffing:true}); nodeRepl.write(${literal(receipt)}+JSON.stringify(value)); }`);
  const value = readValue(response);
  const proof = await nativeInvoke({ ...request, args: { action: 'capture', target_variable: target } });
  const metadata = unwrap(proof) ?? {};
  if (focusWindowId) {
    if (typeof metadata.streamId !== 'string' || metadata.windowId !== focusWindowId) {
      throw new Error('Native focus requires the saved stream and exact window ID from the same capture.');
    }
    await nativeInvoke({ ...request, args: { action: 'focus', stream_id: metadata.streamId, window_id: focusWindowId } });
  }
  const localProof = saveProof(proof) ?? metadata.imageAssetUri;
  return wrap(proof, { ...value, windowId: metadata.windowId, screenshotPath: localProof, capturePath: localProof,
    windows: [{windowId:metadata.windowId,appId,screenshotPath:localProof,accessibilityTree:value.accessibilityTree}] });
}
