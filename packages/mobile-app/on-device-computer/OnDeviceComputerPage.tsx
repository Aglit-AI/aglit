import type { MobileBrowserLinkRequest } from './browserLinks';
import { useCallback, useEffect, useRef, useState } from 'react';
import { findNodeHandle, KeyboardAvoidingView, Platform, Pressable, SafeAreaView, StyleSheet, Text, View } from 'react-native';
import type { OnDeviceComputerState } from '@aglit-ai/types/generated/runtime-api-types';
import { OnDeviceComputer } from './runtime';
import { getLocalComputer, type WindowSurface } from './localHost';
import { ComputerSetup } from './ComputerSetup';
import { ComputerFiles } from './ComputerFiles';
import { DesktopHome, DesktopDock, DesktopWallpaper, WindowBar, desktopStyles, type DesktopApp } from './Desktop';
import { ComputerBrowser } from './ComputerBrowser';
import { TerminalDisplay, type TerminalDisplayHandle } from './TerminalDisplay';
import { useDesktopInputRegistration } from './DesktopInputSurface';
import { useComputerStyles } from './styles';

export function OnDeviceComputerPage({ onClose }: { onClose: () => void }) {
  const s = useComputerStyles();
  const [computer, setComputer] = useState<OnDeviceComputer | null>(null);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let cancelled = false;
    setError('');
    void getLocalComputer().then(value => { if (!cancelled) setComputer(value); }).catch(failure => { if (!cancelled) setError(failure.message); });
    return () => { cancelled = true; };
  }, [attempt]);
  return <SafeAreaView style={s.root}>
    {computer ? <ComputerDesktop computer={computer} onClose={onClose} /> : error ? <View style={s.content}>
      <Text style={s.title}>Unable to open computer</Text>
      {!!error && <Text accessibilityRole="alert" style={s.error}>{error}</Text>}
      {!!error && <Pressable accessibilityRole="button" style={s.button} onPress={() => setAttempt(value => value + 1)}><Text style={s.buttonText}>Retry</Text></Pressable>}
      <Pressable accessibilityRole="button" style={s.link} onPress={onClose}><Text style={s.linkText}>Back to Aglit</Text></Pressable>
    </View> : null}
  </SafeAreaView>;
}

export function ComputerDesktop({ browserLink, onBrowserLinkHandled, computer, onClose, onConfigured, onSetup, onMinimize, onWindowSurface, active = true }: { browserLink?: MobileBrowserLinkRequest; onBrowserLinkHandled?(id: number): void; computer: OnDeviceComputer; onClose: () => void; onConfigured?: () => void; onSetup?: () => void; onMinimize?: () => void; onWindowSurface?(surface: WindowSurface | null): void; active?: boolean }) {
  const s = useComputerStyles();
  const [state, setState] = useState<OnDeviceComputerState>(computer.state());
  const [setup, setSetup] = useState(!state.configured && !onSetup);
  const [desktop, setDesktop] = useState(computer.desktopState());
  const [terminalOpened, setTerminalOpened] = useState(false);
  const tab = desktop.active_app === 'desktop' ? null : desktop.active_app;
  useEffect(() => { if (tab === 'terminal') setTerminalOpened(true); }, [tab]);
  const windowView = useRef<View>(null);
  const [windowSize, setWindowSize] = useState({ width: 0, height: 0 });
  useEffect(() => {
    const tag = findNodeHandle(windowView.current);
    onWindowSurface?.(tab && tag && windowSize.width >= 2 && windowSize.height >= 2 ? { app: tab, tag, ...windowSize } : null);
    return () => onWindowSurface?.(null);
  }, [tab, windowSize, onWindowSurface]);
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
  const terminalInputRef = useRef<View>(null);
  const terminalRenderer = useRef<TerminalDisplayHandle>(null);
  const terminalDraft = useRef('');
  const updateTerminalInput = (value: string) => { terminalDraft.current = value; setTerminalInput(value); };
  const [terminalOutput, setTerminalOutput] = useState(computer.terminalHistory());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const mounted = useRef(true);
  const running = useRef(false);
  useEffect(() => {
    mounted.current = true;
    const unsubscribeDesktop = computer.subscribeDesktop(() => {
      const next = computer.desktopState();
      if (mounted.current) setDesktop(next);
    });
    const unsubscribeTerminal = computer.subscribeTerminal(() => { if (mounted.current) setTerminalOutput(computer.terminalHistory()); });
    return () => { mounted.current = false; computer.stop(); unsubscribeDesktop(); unsubscribeTerminal(); };
  }, [computer]);

  const refresh = async () => {
    const next = await computer.client.execute('getOnDeviceComputer', {});
    if (mounted.current) setState(next);
  };
  useEffect(() => { void refresh().catch(failure => setError(failure.message)); }, [computer, setup]);
  const execute = async (command: string) => {
    if (running.current || !command.trim()) return;
    running.current = true; setBusy(true); setError(''); updateTerminalInput('');
    try { await computer.client.execute('executeOnDeviceComputerTool', { action: 'terminal_execute', command }); }
    catch (failure) { if (mounted.current) setError((failure as Error).message); }
    finally { running.current = false; if (mounted.current) setBusy(false); }
  };

  const terminalRegistration = useDesktopInputRegistration({ ref: terminalInputRef, visible: !setup && tab === 'terminal',
    onFocus: () => terminalRenderer.current?.focus(),
    async onInput(input, signal) {
      if (signal?.aborted) return;
      if (input.type === 'type') { if (input.sensitive) throw new Error('Enter sensitive text on the phone'); if (!running.current) updateTerminalInput((terminalDraft.current + input.text.replace(/[\r\n]/g, '')).slice(0, 16000)); }
      else if (input.keyEvent !== 'up') {
        const key = input.key.toLowerCase();
        if (input.modifiers?.control && key === 'c') { computer.stop(); updateTerminalInput(''); return; }
        if (running.current || input.modifiers?.control || input.modifiers?.command || input.modifiers?.option) return;
        if (key === 'enter' || key === 'return') void execute(terminalDraft.current);
        else if (key === 'backspace') updateTerminalInput(terminalDraft.current.slice(0, -1));
        else if (key === 'escape') updateTerminalInput('');
      }
    },
  });

  return <View style={s.flex}>
    <View collapsable={false} style={[s.flex, setup && { opacity: 0 }]} pointerEvents={setup ? 'none' : 'auto'} accessibilityElementsHidden={setup} importantForAccessibility={setup ? 'no-hide-descendants' : 'auto'}>
    <KeyboardAvoidingView enabled={active && !setup} style={desktopStyles.root} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
    <DesktopWallpaper identity={computer.state().device_id} variant={computer.appearance} />
    {!tab && <DesktopHome open={openApp} closeFullScreen={active ? onMinimize ?? onClose : undefined} />}
    <View ref={windowView} collapsable={false} onLayout={event => {
      const { width, height } = event.nativeEvent.layout;
      setWindowSize(previous => previous.width === width && previous.height === height ? previous : { width, height });
    }} style={[desktopStyles.window, s.windowSurface, !maximized && desktopStyles.restoredWindow, !tab && { ...StyleSheet.absoluteFillObject, opacity: 0 }]} pointerEvents={tab ? 'auto' : 'none'} accessibilityElementsHidden={!tab} importantForAccessibility={tab ? 'auto' : 'no-hide-descendants'}>
      <WindowBar title={tab ? tab[0].toUpperCase() + tab.slice(1) : ''}
        closeFullScreen={active ? onMinimize ?? onClose : undefined}
        close={() => { if (tab) controlWindow(tab, 'close'); }} minimize={() => { if (tab) controlWindow(tab, 'minimize'); }} maximize={() => { if (tab) controlWindow(tab, maximized ? 'restore' : 'maximize'); }}
        />
    <View style={s.flex}>
    <View collapsable={false} style={[s.flex, tab !== 'files' && { ...StyleSheet.absoluteFillObject, opacity: 0 }]} pointerEvents={tab === 'files' ? 'auto' : 'none'} accessibilityElementsHidden={tab !== 'files'} importantForAccessibility={tab === 'files' ? 'auto' : 'no-hide-descendants'}><ComputerFiles computer={computer} active={!setup && tab === 'files'} /></View>
    {(terminalOpened || tab === 'terminal') && <View ref={terminalInputRef} collapsable={false} pointerEvents={tab === 'terminal' ? 'auto' : 'none'} accessibilityElementsHidden={tab !== 'terminal'} importantForAccessibility={tab === 'terminal' ? 'auto' : 'no-hide-descendants'} style={[s.terminal, tab !== 'terminal' && { ...StyleSheet.absoluteFillObject, opacity: 0 }]} onTouchStart={terminalRegistration.onFocus}>
      <TerminalDisplay ref={terminalRenderer} text={terminalOutput + (busy ? '' : `\n${desktop.terminal_cwd} $ ${terminalInput}`)} onData={data => {
        if (data === '\x03') { computer.stop(); updateTerminalInput(''); }
        else if (!running.current) {
          if (data === '\r') void execute(terminalDraft.current);
          else if (data === '\x7f') updateTerminalInput(terminalDraft.current.slice(0, -1));
          else if (!/[\x00-\x1f\x7f]/.test(data)) updateTerminalInput((terminalDraft.current + data).slice(0, 16000));
        }
      }} />
    </View>}
    {!!error && <Text accessibilityRole="alert" style={s.error}>{error}</Text>}
    {/* App windows retain their workspace and browser state when minimized. */}
    <ComputerBrowser computer={computer} browserLink={browserLink} onBrowserLinkHandled={onBrowserLinkHandled} active={tab === 'browser'} onActivate={activateBrowser} />
    </View>
    </View>
    <DesktopDock active={tab} running={runningApps} select={app => controlWindow(app, tab === app ? 'minimize' : 'open')} />
  </KeyboardAvoidingView>
    </View>
    {setup && <View style={StyleSheet.absoluteFill}><ComputerSetup computer={computer} onDone={() => { setState(computer.state()); setSetup(false); onConfigured?.(); }} onClose={() => { if (state.configured) setSetup(false); else onClose(); }} /></View>}
  </View>;
}
