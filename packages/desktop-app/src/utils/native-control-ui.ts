import { p1_codex_browserTools, p1_codex_computerTools } from '../generated/tool-client';

// The UI retains its existing operation contract; all execution enters the native
// tool registry with the original authenticated device/chat context.
type Context = Record<string, unknown>;
type Args = Record<string, any>;
const resultData = (result: any): any => result?.data ?? result?.raw?.structuredContent ?? result?.structuredContent ?? result;
const checked = (result: any): any => {
  if (result?.success === false || result?.isError || result?.data?.success === false || result?.structuredContent?.success === false) {
    throw new Error(result?.error || result?.data?.error || 'Native control failed.');
  }
  return result;
};
const invoke = async (browser: boolean, args: Args, reason: string, context: Context): Promise<any> => {
  const tool = browser ? p1_codex_browserTools.browser : p1_codex_computerTools.computer;
  return checked(await tool(args as any, reason, context));
};
const execute = (browser: boolean, code: string, reason: string, context: Context) =>
  invoke(browser, { action: 'execute', code, title: reason }, reason, context);
const inventory = async (browser: boolean, reason: string, context: Context): Promise<any> => {
  const marker = `aglit-ui:${crypto.randomUUID()}:`;
  const variable = `aglitInventory_${crypto.randomUUID().replace(/-/g, '')}`;
  const code = browser
    ? `var ${variable} = await cua.listTabs({browser:"chrome",emit:false});`
    : `var ${variable} = await cua.listApps({emit:false});`;
  // Inventory is also a documented first-call entry point.
  await execute(browser, code, reason, context);
  const result = await execute(browser, `nodeRepl.write(${JSON.stringify(marker)}+JSON.stringify(${variable}));`, reason, context);
  const payload = resultData(result);
  const content = result.raw?.content ?? result.content ?? payload?.content ?? [];
  const matches = content.filter((item: any) => item.type === 'text' && item.text?.startsWith(marker));
  if (matches.length !== 1) throw new Error('Native inventory receipt unavailable.');
  const values = JSON.parse(matches[0].text.slice(marker.length).split('\n')[0]);
  if (!Array.isArray(values)) throw new Error('Invalid native inventory.');
  return { success: true, data: browser
    ? { tabs: values.map(v => ({ ...v, tabId: v.id, browserName: 'Chrome' })) }
    : { applications: values.map(v => ({ ...v, appId: v.id, name: v.displayName ?? v.id })) } };
};
const operate = async (browser: boolean, args: Args, reason: string, context: Context): Promise<any> => {
  if (args.action === 'list_tabs' || args.action === 'list_apps') return inventory(browser, reason, context);
  const variable = `aglitUi_${crypto.randomUUID().replace(/-/g, '')}`;
  let code: string;
  if (browser) {
    if (args.action === 'navigate' && (typeof args.url !== 'string' || !/^https?:\/\//.test(args.url))) throw new Error('Navigation requires an HTTP(S) URL.');
    if (!['navigate', 'view', 'switch_tab'].includes(args.action)) throw new Error('Unsupported browser UI operation.');
    if (args.tabId != null) {
      code = `var ${variable} = await cua.getTab(${JSON.stringify(String(args.tabId))},{browser:"chrome"});`;
    } else if (args.action === 'navigate' && typeof args.url === 'string' && /^https?:\/\//.test(args.url)) {
      code = `var ${variable} = await cua.createBrowserTab("chrome",${JSON.stringify(args.url)},{sessionName:"🌐 Chat stream"});`;
    } else throw new Error('An exact tab or HTTP(S) URL is required.');
  } else {
    if (!['focus', 'view', 'open', 'capture'].includes(args.action)) throw new Error('Unsupported app UI operation.');
    if (args.display != null || !args.appId || args.appId === 'desktop') {
      throw new Error('Select an exact application window for native control.');
    }
    code = `var ${variable} = await cua.getApp(${JSON.stringify(args.appId)});`;
  }
  await execute(browser, code, reason, context);
  if (browser) {
    await execute(true, `${args.action === 'navigate' && args.tabId != null ? `await ${variable}.goto(${JSON.stringify(args.url)});` : ''} await ${variable}.markHandoff();`, reason, context);
  }
  const captured = await invoke(browser, { action: args.action === 'view' || args.action === 'navigate' ? 'start_stream' : 'capture', target_variable: variable, ...(args.action === 'view' || args.action === 'navigate' ? { duration_seconds: 120 } : {}) }, reason, context);
  const data = resultData(captured);
  const streamId = captured.streamId ?? data?.streamId;
  const windowId = captured.windowId ?? data?.windowId;
  if (!streamId) throw new Error('Native capture did not return a stream binding.');
  if (!browser && args.windowId != null && String(windowId) !== String(args.windowId).replace(/^window:/, '')) {
    throw new Error('Native capture does not match the requested window.');
  }
  if (args.action === 'focus' || args.action === 'switch_tab') {
    await invoke(browser, { action: 'focus', stream_id: streamId }, reason, context);
  }
  return { ...captured, success: true, data: { ...data, streamId, windowId, captureTransport: 'native-screenshot-frames' } };
};
export const nativeBrowserUi = { browser: (args: Args, reason: string, context: Context) => operate(true, args, reason, context) };
export const nativeComputerUi = { desktop: (args: Args, reason: string, context: Context) => operate(false, args, reason, context) };
