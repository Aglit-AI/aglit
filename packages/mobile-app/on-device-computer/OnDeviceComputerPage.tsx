import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, KeyboardAvoidingView, Platform, Pressable, SafeAreaView, ScrollView, Text, TextInput, View } from 'react-native';
import type { OnDeviceComputerState } from '@aglit-ai/types/generated/runtime-api-types';
import type { PublicApiDeviceListResponse } from '@aglit-ai/public-api-client';
import { OnDeviceComputer } from './runtime';
import { openComputerPersistence } from './persistence';
import { createOnDevicePublicApiClient } from './publicClient';
import { ComputerSetup } from './ComputerSetup';
import { ComputerFiles } from './ComputerFiles';
import { DesktopHome, DesktopDock, DesktopWallpaper, WindowBar, desktopStyles, type DesktopApp } from './Desktop';
import { ComputerBrowser } from './ComputerBrowser';
import { computerStyles as s } from './styles';

let instance: Promise<OnDeviceComputer> | null = null;
function getComputer() {
  if (!instance) instance = openComputerPersistence().then(OnDeviceComputer.open).catch(error => { instance = null; throw error; });
  return instance;
}

export function OnDeviceComputerPage({ onClose }: { onClose: () => void }) {
  const [computer, setComputer] = useState<OnDeviceComputer | null>(null);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let cancelled = false;
    setError('');
    void getComputer().then(value => { if (!cancelled) setComputer(value); }).catch(failure => { if (!cancelled) setError(failure.message); });
    return () => { cancelled = true; };
  }, [attempt]);
  return <SafeAreaView style={s.root}>
    {computer ? <ComputerDesktop computer={computer} onClose={onClose} /> : <View style={s.content}>
      <Text style={s.title}>{error ? 'Unable to open computer' : 'Opening your computer…'}</Text>
      {!!error && <Text accessibilityRole="alert" style={s.error}>{error}</Text>}
      {!!error && <Pressable accessibilityRole="button" style={s.button} onPress={() => setAttempt(value => value + 1)}><Text style={s.buttonText}>Retry</Text></Pressable>}
      <Pressable accessibilityRole="button" style={s.link} onPress={onClose}><Text style={s.linkText}>Back to Aglit</Text></Pressable>
    </View>}
  </SafeAreaView>;
}

function ComputerDesktop({ computer, onClose }: { computer: OnDeviceComputer; onClose: () => void }) {
  const [state, setState] = useState<OnDeviceComputerState>(computer.state());
  const [setup, setSetup] = useState(!state.configured);
  const [desktop, setDesktop] = useState(computer.desktopState());
  const [browserGeneration, setBrowserGeneration] = useState(0);
  const tab = desktop.active_app === 'desktop' ? null : desktop.active_app;
  const maximized = desktop.windows.find(window => window.app === tab)?.maximized !== false;
  const runningApps = new Set<DesktopApp>(desktop.windows.filter(window => window.state !== 'closed').map(window => window.app));
  const controlWindow = (app: DesktopApp, operation: 'open' | 'minimize' | 'close' | 'maximize' | 'restore') => {
    void computer.client.execute('controlOnDeviceComputerWindow', { app, operation }).catch(failure => setError(failure.message));
  };
  const openApp = (app: DesktopApp) => controlWindow(app, 'open');
  const activateBrowser = useCallback(() => {
    void computer.client.execute('controlOnDeviceComputerWindow', { app: 'browser', operation: 'open' }).catch(() => {});
  }, [computer]);
  const [terminalInput, setTerminalInput] = useState('');
  const [terminalOutput, setTerminalOutput] = useState(computer.terminalHistory());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [inventoryName, setInventoryName] = useState(state.name);
  const mounted = useRef(true);
  const running = useRef(false);
  const terminalScroll = useRef<ScrollView>(null);
  useEffect(() => {
    mounted.current = true;
    let previous = computer.desktopState();
    const unsubscribeDesktop = computer.subscribeDesktop(() => {
      const next = computer.desktopState();
      if (next.windows.find(window => window.app === 'browser')?.state === 'closed' && previous.windows.find(window => window.app === 'browser')?.state !== 'closed') setBrowserGeneration(value => value + 1);
      previous = next;
      if (mounted.current) setDesktop(next);
    });
    const unsubscribeTerminal = computer.subscribeTerminal(() => { if (mounted.current) setTerminalOutput(computer.terminalHistory()); });
    const appState = AppState.addEventListener('change', next => { if (next !== 'active') computer.stop(); });
    return () => { mounted.current = false; computer.stop(); unsubscribeDesktop(); unsubscribeTerminal(); appState.remove(); };
  }, [computer]);

  const refresh = async () => {
    const next = await computer.client.execute('getOnDeviceComputer', {});
    const inventory = await createOnDevicePublicApiClient(computer).invoke('/users/me/devices', {}) as PublicApiDeviceListResponse;
    if (mounted.current) { setState(next); setInventoryName(inventory.devices[0]?.deviceName ?? next.name); }
  };
  useEffect(() => { void refresh().catch(failure => setError(failure.message)); }, [computer, setup]);
  const execute = async (command: string) => {
    if (running.current || !command.trim()) return;
    running.current = true; setBusy(true); setError(''); setTerminalInput('');
    try { await computer.client.execute('executeOnDeviceComputerTool', { action: 'terminal_execute', command }); }
    catch (failure) { if (mounted.current) setError((failure as Error).message); }
    finally { running.current = false; if (mounted.current) setBusy(false); }
  };

  if (setup) return <ComputerSetup computer={computer} onDone={() => { setState(computer.state()); setSetup(false); }} onClose={() => { if (state.configured) setSetup(false); else onClose(); }} />;

  return <KeyboardAvoidingView style={desktopStyles.root} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
    <DesktopWallpaper />
    {!tab && <DesktopHome name={inventoryName} assistant={state.assistant_name} connected={state.provider_connected}
      open={openApp} openAssistant={onClose} settings={() => setSetup(true)} exit={() => { computer.stop(); onClose(); }} />}
    <View style={tab ? [desktopStyles.window, !maximized && desktopStyles.restoredWindow] : s.hidden} pointerEvents={tab ? 'auto' : 'none'}>
      <WindowBar title={tab ? tab[0].toUpperCase() + tab.slice(1) : ''}
        close={() => { if (tab) controlWindow(tab, 'close'); }} minimize={() => { if (tab) controlWindow(tab, 'minimize'); }} maximize={() => { if (tab) controlWindow(tab, maximized ? 'restore' : 'maximize'); }}
        assistant={state.assistant_name} openAssistant={onClose} busy={busy} stop={() => computer.stop()} />
    <View style={[s.flex, tab !== 'files' && s.hidden]} pointerEvents={tab === 'files' ? 'auto' : 'none'}><ComputerFiles computer={computer} /></View>
    {tab === 'terminal' && <View style={s.terminal}>
      <ScrollView ref={terminalScroll} style={s.flex} onContentSizeChange={() => terminalScroll.current?.scrollToEnd({ animated: false })}><Text selectable style={s.terminalText}>{terminalOutput}</Text></ScrollView>
      <View style={s.row}>
        <TextInput accessibilityLabel="Terminal command" style={[s.input, s.terminalInput, s.flex]} value={terminalInput} onChangeText={setTerminalInput} autoCapitalize="none" autoCorrect={false} placeholder="Type a command" placeholderTextColor="#94a3b8" maxLength={16000} editable={!busy} onSubmitEditing={() => void execute(terminalInput)} />
        <Pressable accessibilityRole="button" disabled={!busy && !terminalInput.trim()} style={s.button} onPress={() => { if (busy) computer.stop(); else void execute(terminalInput); }}><Text style={s.buttonText}>{busy ? 'Stop' : 'Run'}</Text></Pressable>
      </View>
    </View>}
    {!!error && <Text accessibilityRole="alert" style={s.error}>{error}</Text>}
    {/* App windows retain their workspace and browser state when minimized. */}
    <ComputerBrowser key={browserGeneration} computer={computer} active={tab === 'browser'} onActivate={activateBrowser} />
    </View>
    <DesktopDock active={tab} running={runningApps} select={app => controlWindow(app, tab === app ? 'minimize' : 'open')} />
  </KeyboardAvoidingView>;
}
