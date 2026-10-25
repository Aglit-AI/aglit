import { useEffect, useRef, useState } from 'react';
import { Alert, Linking, NativeEventEmitter, NativeModules, Platform, requireNativeComponent, Text, View, type ViewProps, type NativeSyntheticEvent } from 'react-native';
import type { BrowserAction, OnDeviceComputer } from './runtime';
import { computerStyles as s } from './styles';
import { InputPressable } from './DesktopInputSurface';
import { InputTextField } from './InputTextField';
import { workspaceWebsitePreview } from './websitePreview';

export function computerBrowserUrl(raw: string): string {
  const url = new URL(raw.includes('://') ? raw : `https://${raw}`);
  if (url.protocol === 'aglit-workspace:' && url.host === 'preview' && !url.username && !url.password && !url.search && !url.hash && url.href.length <= 2048) return url.href;
  if (url.protocol !== 'https:' || url.username || url.password || url.href.length > 2048) throw new Error('Enter an HTTPS website address');
  return url.href;
}

type BrowserChange = { url: string; title: string; error: string };
const native = NativeModules.MobileVitreModule as undefined | {
  available: boolean; exchange(id: string, message: string): Promise<string>; cancel(id: string): void;
  approve(id: number, allow: boolean): void; back(): Promise<void>;
  preview(message: string): Promise<void>;
};
const NativeBrowser = Platform.OS === 'ios' && native ? requireNativeComponent<ViewProps & {
  onChange: (event: NativeSyntheticEvent<BrowserChange>) => void;
}>('MobileVitreView') : null;

export function ComputerBrowser({ computer, active, onActivate }: { computer: OnDeviceComputer; active: boolean; onActivate: () => void }) {
  const [address, setAddress] = useState('https://example.com/');
  const [error, setError] = useState('');
  const sequence = useRef(0);
  const initialized = useRef<Promise<void> | null>(null);
  const mounted = useRef(true);
  const activeRequests = useRef(new Set<string>());

  const rpc = async (method: string, params: Record<string, unknown>, signal?: AbortSignal) => {
    if (!native?.available) throw new Error('This build needs the Vitre native framework for browser MCP');
    if (signal?.aborted || !mounted.current) throw new Error('Stopped');
    const id = String(++sequence.current);
    const abort = () => native.cancel(id);
    signal?.addEventListener('abort', abort, { once: true });
    activeRequests.current.add(id);
    try {
      const raw = await native.exchange(id, JSON.stringify({ jsonrpc: '2.0', id, method, params }));
      if (signal?.aborted || !mounted.current) throw new Error('Stopped');
      const response = JSON.parse(raw);
      if (response.error) throw new Error(response.error.message ?? 'Vitre request failed');
      return response.result;
    } finally { signal?.removeEventListener('abort', abort); activeRequests.current.delete(id); }
  };
  const ready = () => {
    if (!initialized.current) initialized.current = rpc('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'aglit-mobile', version: '1.0.0' } })
      .then(async () => { await native!.exchange('initialized', JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })); })
      .catch(failure => { initialized.current = null; throw failure; });
    return initialized.current;
  };
  const execute = async (action: BrowserAction, signal?: AbortSignal) => {
    onActivate();
    if (signal?.aborted) throw new Error('Stopped');
    if (action.action === 'browser_navigate') {
      const preview = workspaceWebsitePreview(computer.workspace, action.url);
      if (preview) {
        if (!native?.preview) throw new Error('This build needs native workspace website previews');
        await native.preview(JSON.stringify({ root: preview.root, entry: preview.entry, files: preview.files }));
        if (signal?.aborted) throw new Error('Stopped');
        setAddress(preview.url);
        return { text: `Opened the saved on-device website at ${preview.url}. Inspect it after the page loads. Reopen this URL after saving updates.`, path: `${preview.root}/${preview.entry}` };
      }
    }
    await ready();
    if (signal?.aborted) throw new Error('Stopped');
    if (action.action === 'browser_back') { await native!.back(); return { text: 'Requested back navigation. Inspect the page after it loads.' }; }
    const names = { browser_navigate: 'navigate', browser_inspect: 'snapshot', browser_click: 'click', browser_type: 'type' } as const;
    const args: Record<string, unknown> = { session: 'browser' };
    if (action.action === 'browser_navigate') args.url = computerBrowserUrl(action.url);
    if (action.action === 'browser_click' || action.action === 'browser_type') args.ref = action.ref;
    if (action.action === 'browser_type') args.text = action.text;
    if (action.action === 'browser_inspect') args.max_nodes = 150;
    const result = await rpc('tools/call', { name: names[action.action], arguments: args }, signal);
    const text = (result.content ?? []).filter((item: { type: string }) => item.type === 'text').map((item: { text: string }) => item.text).join('\n');
    if (result.isError) throw new Error(text);
    return { text };
  };

  useEffect(() => {
    mounted.current = true;
    const detach = computer.attachBrowser(execute);
    const approvals = native ? new NativeEventEmitter(NativeModules.MobileVitreModule).addListener('MobileVitreApproval', raw => {
      const request = JSON.parse(raw);
      Alert.alert('Allow browser action?', `${request.website}\n\n${request.detail}${request.text ? `\n\n${request.text}` : ''}`, [
        { text: 'Cancel', style: 'cancel', onPress: () => native.approve(request.id, false) },
        { text: 'Allow', onPress: () => native.approve(request.id, true) },
      ], { cancelable: true, onDismiss: () => native.approve(request.id, false) });
    }) : null;
    return () => { mounted.current = false; detach(); approvals?.remove(); for (const id of activeRequests.current) native?.cancel(id); };
  }, [computer]);

  const navigate = () => { setError(''); void execute({ action: 'browser_navigate', url: address }).catch(failure => setError(failure.message)); };
  return <View style={active ? s.flex : s.hidden}>
    <View style={[s.row, { paddingHorizontal: 8, paddingVertical: 6 }]}>
      <InputPressable inputVisible={active} accessibilityRole="button" style={{ minWidth: 28, minHeight: 44, justifyContent: 'center', alignItems: 'center' }} accessibilityLabel="Back" onPress={() => { void native?.back(); }}><Text style={s.linkText}>‹</Text></InputPressable>
      <InputTextField inputVisible={active} maxLength={2048} style={[s.input, { flex: 1, minWidth: 0, paddingHorizontal: 8, fontSize: 13 }]} value={address} onChangeText={setAddress} autoCapitalize="none" autoCorrect={false} keyboardType="url" selectTextOnFocus clearButtonMode="while-editing" returnKeyType="go" onSubmit={navigate} accessibilityLabel="Website address" />
      <InputPressable inputVisible={active} accessibilityRole="button" style={{ minWidth: 36, minHeight: 44, justifyContent: 'center', alignItems: 'center' }} onPress={navigate}><Text style={s.linkText}>Go</Text></InputPressable>
      <InputPressable inputVisible={active} accessibilityRole="button" style={{ minWidth: 28, minHeight: 44, justifyContent: 'center', alignItems: 'center' }} accessibilityLabel="Open in Safari" onPress={() => { try { const url = computerBrowserUrl(address); if (!url.startsWith('https:')) throw new Error('Workspace previews stay in the on-device browser'); void Linking.openURL(url); } catch (failure) { setError((failure as Error).message); } }}><Text style={s.linkText}>↗</Text></InputPressable>
    </View>
    {error ? <Text style={s.error}>{error}</Text> : null}
    {!native?.available ? <Text style={s.small}>Browser MCP requires the native Vitre build. Open the address in your browser with ↗.</Text> : null}
    {NativeBrowser ? <NativeBrowser style={{ flex: 1 }} onChange={event => { if (event.nativeEvent.url) setAddress(event.nativeEvent.url); setError(event.nativeEvent.error); }} /> : <Text style={s.small}>The on-device browser is available in the iOS app.</Text>}
  </View>;
}
