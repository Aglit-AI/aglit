import { useEffect, useRef, useState } from 'react';
import { AppState, findNodeHandle, Pressable, SafeAreaView, StatusBar, StyleSheet, Text, View } from 'react-native';
import { ComputerDesktop } from './OnDeviceComputerPage';
import { openLocalHost, type NativeRuntimeDiagnostic } from './localHost';
import { NativeRuntimeWebView } from './NativeRuntimeWebView';
import { DesktopInputSurface, type DesktopInputSurfaceHandle } from './DesktopInputSurface';
import { computerStyles as s } from './styles';

type Host = Awaited<ReturnType<typeof openLocalHost>>;

/** Native host shell. Chat, history and tool presentation belong to the shared product App. */
export function NativeComputerHostPage({ sourceUrl, onClose, onDiagnostic }: { sourceUrl: string; onClose(): void; onDiagnostic?(event: NativeRuntimeDiagnostic): void }) {
  const [host, setHost] = useState<Host | null>(null);
  const [desktop, setDesktop] = useState(false);
  const [configured, setConfigured] = useState(false);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [fullscreen, setFullscreen] = useState(false);
  const desktopView = useRef<View>(null);
  const inputSurface = useRef<DesktopInputSurfaceHandle>(null);
  const surfaceSize = useRef({ width: 0, height: 0 });
  useEffect(() => {
    let cancelled = false, opened: Host | undefined;
    setError('');
    void openLocalHost(onDiagnostic).then(value => {
      opened = value;
      if (cancelled) { value.bridge.invalidate(); return; }
      setConfigured(value.computer.state().configured); setHost(value);
    }).catch(failure => { if (!cancelled) setError(failure.message); });
    const lifecycle = AppState.addEventListener('change', state => { if (state !== 'active') opened?.computer.stop(); });
    return () => { cancelled = true; lifecycle.remove(); opened?.bridge.invalidate(); opened?.computer.stop(); };
  }, [attempt]);
  const showDesktop = desktop || !configured;
  return <SafeAreaView style={[s.root, fullscreen && !showDesktop && { backgroundColor: '#000' }]}>
    <StatusBar hidden={fullscreen && !showDesktop} barStyle="dark-content" />
    <View style={s.flex}>
    {host ? <>
      {/* Keep the native computer and its browser attached while the product UI is open. */}
      <View ref={desktopView} collapsable={false} onLayout={event => {
        const { width, height } = event.nativeEvent.layout;
        if (surfaceSize.current.width !== width || surfaceSize.current.height !== height) {
          inputSurface.current?.invalidateGeometry();
        }
        surfaceSize.current = { width, height };
        const tag = findNodeHandle(desktopView.current);
        if (tag && width > 0 && height > 0) host.setDesktopSurface({ tag, width, height, input: (input, signal) => inputSurface.current?.dispatch(input, undefined, signal) ?? Promise.resolve(false) });
      }} style={StyleSheet.absoluteFill} pointerEvents={showDesktop ? 'auto' : 'none'} accessibilityElementsHidden={!showDesktop} importantForAccessibility={showDesktop ? 'auto' : 'no-hide-descendants'}>
        <DesktopInputSurface ref={inputSurface} surfaceRef={desktopView} getInputBounds={input => {
          const { width, height } = surfaceSize.current;
          const scale = 'coordinateSystem' in input && input.coordinateSystem === 'viewport' ? Math.min(2, 1024 / Math.max(width, height)) : 1;
          return { x: 0, y: 0, width: Math.round(width * scale), height: Math.round(height * scale) };
        }}>
        <ComputerDesktop computer={host.computer} onConfigured={() => { setConfigured(true); setDesktop(false); }}
          onClose={() => { if (host.computer.state().configured) setDesktop(false); else onClose(); }} />
        </DesktopInputSurface>
      </View>
      {configured && <View style={showDesktop ? s.hidden : [s.flex, { backgroundColor: '#fff' }]} pointerEvents={showDesktop ? 'none' : 'auto'}>
        <NativeRuntimeWebView onFullscreenChange={setFullscreen} onViewerDiagnostic={onDiagnostic ? stage => onDiagnostic({ operationId: 'viewer', status: 0, error: stage }) : undefined} onDocumentReset={() => { void host.releaseViewers(); }} nativeRuntime={host.bridge} sourceUrl={sourceUrl} onOpenComputer={() => setDesktop(true)} />
      </View>}
    </> : <View style={s.content}>
      <Text style={s.title}>{error ? 'Unable to open computer' : 'Opening your computer…'}</Text>
      {!!error && <Text accessibilityRole="alert" style={s.error}>{error}</Text>}
      {!!error && <Pressable accessibilityRole="button" style={s.button} onPress={() => setAttempt(value => value + 1)}><Text style={s.buttonText}>Retry</Text></Pressable>}
      <Pressable accessibilityRole="button" style={s.link} onPress={onClose}><Text style={s.linkText}>Back</Text></Pressable>
    </View>}
  </View></SafeAreaView>;
}
