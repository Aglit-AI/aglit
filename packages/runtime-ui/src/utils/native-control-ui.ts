import { RuntimeApiEndpoint, parseNativeWindowReference } from '@aglit-ai/types';
import { localDeviceId } from '../api/local-device-transport';
import { runtimeAPI } from '../api/runtime-api';
import { mobileNativeRuntimeBridge, mobileNativeRuntimeDeviceId } from '../api/private-native-runtime';
import { p1_browser_useTools, p1_computer_useTools } from '../generated/tool-client';
import { useRemoteScopeStore } from '../stores/remoteScopeStore';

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
  const tool = browser ? p1_browser_useTools.browser : p1_computer_useTools.computer;
  return checked(await tool(args as any, reason, context));
};
const execute = (browser: boolean, code: string, reason: string, context: Context) =>
  invoke(browser, { action: 'execute', code, title: reason }, reason, context);
const getPhoneInventoryDeviceId = (context: Context): string | null => {
  const standalonePhone = Boolean(mobileNativeRuntimeBridge());
  const phoneDeviceId = standalonePhone ? mobileNativeRuntimeDeviceId() : localDeviceId();
  if (!phoneDeviceId) return null;
  const requestedDeviceId = typeof context.deviceId === 'string' ? context.deviceId.trim() : '';
  const selectedDeviceId = standalonePhone ? phoneDeviceId : useRemoteScopeStore.getState().deviceId;
  return (requestedDeviceId || selectedDeviceId) === phoneDeviceId ? phoneDeviceId : null;
};
const inventory = async (browser: boolean, reason: string, context: Context, phoneDeviceId: string | null): Promise<any> => {
  if (phoneDeviceId) {
    const desktop = await runtimeAPI.requestEndpoint(RuntimeApiEndpoint.GET_ON_DEVICE_COMPUTER_DESKTOP, {
      query: { deviceId: phoneDeviceId },
    });
    if (!Array.isArray(desktop?.windows)) throw new Error('Native mobile desktop inventory unavailable.');
    const names: Record<string, string> = { terminal: 'Terminal', files: 'Files', browser: 'Vitre Browser' };
    const windows = desktop.windows.filter((window: any) => Object.prototype.hasOwnProperty.call(names, window?.app));
    return { success: true, data: browser
      ? { tabs: windows.filter((window: any) => window.app === 'browser').map((window: any) => ({
          id: window.app, tabId: window.app, windowId: window.app,
          browserName: names.browser, title: names.browser, state: window.state,
        })) }
      : { applications: windows.map((window: any) => ({
          id: window.app, appId: window.app, name: names[window.app], displayName: names[window.app],
          frontmost: desktop.active_app === window.app,
          windows: window.state === 'closed' ? [] : [{ id: window.app, title: names[window.app],
            state: window.state, isFrontmost: desktop.active_app === window.app }],
        })) } };
  }
  const marker = `aglit-ui:${crypto.randomUUID()}:`;
  const variable = `aglitInventory_${crypto.randomUUID().replace(/-/g, '')}`;
  const code = browser
    ? `var ${variable} = await cua.listTabs({browser:"chrome",emit:false});`
    : `var ${variable} = (await cua.getState({emit:false})).apps;`;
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
  const phoneDeviceId = getPhoneInventoryDeviceId(context);
  if (args.action === 'list_tabs' || args.action === 'list_apps') return inventory(browser, reason, context, phoneDeviceId);
  if (!browser && (args.display != null || args.appId === 'desktop')) {
    if (args.action !== 'view') throw new Error('Display targets support the desktop stream view operation.');
    const displayId = Number(args.display ?? 1);
    if (!Number.isSafeInteger(displayId) || displayId < 1 || typeof context.sessionId !== 'string' || !context.sessionId) {
      throw new Error('An exact display and authenticated chat session are required.');
    }
    const result = await runtimeAPI.requestEndpoint(RuntimeApiEndpoint.START_DESKTOP_LIVE_STREAM, {
      input: { sessionId: context.sessionId, displayId, streamTransport: 'webrtc', reason,
        ...(typeof context.employeeId === 'string' ? {employeeId:context.employeeId} : {}),
        ...(typeof context.deviceId === 'string' ? {deviceId:context.deviceId} : {}) },
      query: { ...(typeof context.deviceId === 'string' ? {deviceId:context.deviceId} : {}) },
    });
    checked(result);
    return {success:true,data:{...result,windowId:`display:${displayId}`,displayId,captureTransport:'webrtc'}};
  }
  if (phoneDeviceId) throw new Error('This mobile surface supports inventory and the desktop stream view.');
  if (!browser && args.action === 'focus') {
    const windowId = parseNativeWindowReference(args.windowId);
    if (!windowId || typeof args.appId !== 'string' || !args.appId.trim()) {
      throw new Error('Native focus requires an exact app and window ID.');
    }
    return invoke(false, { action: 'focus_window', app_id: args.appId, window_id: windowId }, reason, context);
  }
  if (!browser && args.windowId != null && !/^\d+$/.test(String(args.windowId).replace(/^window:/, ''))) throw new Error('Native app control requires a numeric window ID.');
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
    if (!['view', 'open', 'capture'].includes(args.action)) throw new Error('Unsupported app UI operation.');
    if (typeof args.appId !== 'string' || !args.appId.trim() || args.appId === 'desktop') {
      throw new Error('Select an application from the native app inventory.');
    }
    // The native facade accepts an app name or bundle ID on every platform.
    // Exact-window requests remain checked against the original capture below.
    code = `var ${variable} = await cua.getApp(${JSON.stringify(args.appId)});`;
  }
  await execute(browser, code, reason, context);
  if (browser) {
    await execute(true, `${args.action === 'navigate' && args.tabId != null ? `await ${variable}.goto(${JSON.stringify(args.url)});` : ''} await ${variable}.markHandoff();`, reason, context);
  }
  let captured = await invoke(browser, {action:'capture',target_variable:variable}, reason, context);
  let data = resultData(captured);
  let streamId = captured.streamId ?? data?.streamId;
  const windowId = captured.windowId ?? data?.windowId;
  if (!streamId) throw new Error('Native capture did not return a stream binding.');
  if (!browser && args.windowId != null && String(windowId) !== String(args.windowId).replace(/^window:/, '')) {
    throw new Error('Native capture does not match the requested window.');
  }
  if (args.action === 'view' || args.action === 'navigate') {
    captured = await invoke(browser, {action:'start_stream',target_variable:variable,duration_seconds:120}, reason, context);
    data = resultData(captured);
    streamId = captured.streamId ?? data?.streamId;
    if (!streamId) throw new Error('Native stream did not return a binding.');
  }
  if (args.action === 'switch_tab') {
    await invoke(browser, { action: 'focus', stream_id: streamId }, reason, context);
  }
  return { ...captured, success: true, data: { ...data, streamId, windowId, captureTransport: 'native-screenshot-frames' } };
};
export const nativeBrowserUi = { browser: (args: Args, reason: string, context: Context) => operate(true, args, reason, context) };
export const nativeComputerUi = { desktop: (args: Args, reason: string, context: Context) => operate(false, args, reason, context) };
