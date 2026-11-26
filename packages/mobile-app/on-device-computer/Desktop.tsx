import { computerAppearance } from './computerAppearance';
import { useDevicePalette } from '../styles/devicePalette';
import { Image, Platform, StyleSheet, Text, View } from 'react-native';
import { useEffect, useState } from 'react';
import { InputPressable as Pressable } from './DesktopInputSurface';

export type DesktopApp = 'terminal' | 'files' | 'browser';
const apps: Array<{ id: DesktopApp; name: string }> = [
  { id: 'terminal', name: 'Terminal' }, { id: 'files', name: 'Files' }, { id: 'browser', name: 'Browser' },
];

export function DesktopWallpaper({ identity = '', variant }: { identity?: string; variant?: number }) {
  const colors = computerAppearance(identity, variant);
  return <View pointerEvents="none" style={StyleSheet.absoluteFill}>
    <View style={[d.sky, { backgroundColor: colors.sky }]} />
    <View style={[d.sun, { backgroundColor: colors.sun }]} />
    <View style={[d.farMountain, { backgroundColor: colors.far }]} />
    <View style={[d.nearMountain, { backgroundColor: colors.near }]} />
    <View style={[d.foreground, { backgroundColor: colors.foreground }]} />
  </View>;
}

function BrowserIcon({ size = 58 }: { size?: number }) {
  return <View style={{ width: size, height: size, alignItems: 'center', justifyContent: 'center' }} accessible={false}>
    <View style={[d.compass, { transform: [{ scale: size / 58 }] }]}>
      <View style={d.compassFace}>
        {Array.from({ length: 12 }, (_, index) => <View key={index} style={[StyleSheet.absoluteFill, { alignItems: 'center', transform: [{ rotate: `${index * 30}deg` }] }]}><View style={{ width: 1.3, height: index % 3 ? 3 : 5, marginTop: 3, backgroundColor: '#e4f7ff' }} /></View>)}
        <View style={d.compassNeedle}><View style={d.needleNorth} /><View style={d.needleSouth} /></View>
      </View>
    </View>
  </View>;
}

function CollapseButton({ onPress }: { onPress(): void }) {
  const palette = useDevicePalette();
  return <Pressable inputVisible accessibilityRole="button" accessibilityLabel="Back" accessibilityHint="Return to chat" onPress={onPress} style={[d.collapseTarget, { borderColor: palette.border, backgroundColor: palette.surface }]}>
    <Image source={require('../assets/icon-trimmed.png')} resizeMode="contain" style={{ width: 26, height: 26 }} accessible={false} />
    <Text style={[d.collapseText, { color: palette.text }]}>Back</Text>
  </Pressable>;
}

function AppIcon({ app }: { app: DesktopApp }) {
  if (app === 'terminal') return <View style={[d.icon, d.terminalIcon]}><Text style={d.prompt}>›_</Text></View>;
  if (app === 'files') return <View style={d.folderIcon}><View style={d.folderTab} /><View style={d.folderBody} /><View style={d.folderShine} /></View>;
  return <View style={d.icon}><BrowserIcon /></View>;
}

export function DesktopHome({ open, closeFullScreen }: {
  open: (app: DesktopApp) => void; closeFullScreen?: () => void;
}) {
  return <View style={d.home}>
    <View style={d.menuBar}>
      {closeFullScreen && <CollapseButton onPress={closeFullScreen} />}
    </View>
    <View style={d.launchers}>{apps.map(app => <Pressable key={app.id} accessibilityRole="button" accessibilityLabel={`Open ${app.name}`} onPress={() => open(app.id)} style={d.launcher}>
      <AppIcon app={app.id} /><Text style={d.appName}>{app.name}</Text>
    </Pressable>)}</View>
  </View>;
}

export function DesktopDock({ active, running, select }: {
  active: DesktopApp | null; running: ReadonlySet<DesktopApp>; select: (app: DesktopApp) => void;
}) {
  const [time, setTime] = useState(() => new Date());
  useEffect(() => { const timer = setInterval(() => setTime(new Date()), 30000); return () => clearInterval(timer); }, []);
  return <View style={d.dock}>{apps.map(app => <Pressable key={app.id} accessibilityRole="button"
    accessibilityLabel={`${active === app.id ? 'Minimize' : running.has(app.id) ? 'Restore' : 'Open'} ${app.name}`}
    accessibilityState={{ selected: active === app.id }} onPress={() => select(app.id)}
    style={[d.dockApp, active === app.id && d.dockActive]}>
    <View style={d.dockIcon}><AppIcon app={app.id} /></View>
    {running.has(app.id) && <View style={[d.runningDot, active === app.id && { backgroundColor: '#fff' }]} />}
  </Pressable>)}<View style={{ flex: 1 }} /><View style={d.clock} accessibilityLabel={time.toLocaleString()}>
    <Text style={d.clockText}>{time.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</Text>
    <Text style={d.clockDate}>{time.toLocaleDateString([], { month: 'short', day: 'numeric' })}</Text>
  </View></View>;
}

export function WindowBar({ title, close, minimize, maximize, closeFullScreen }: {
  title: string; close: () => void; minimize: () => void; maximize: () => void; closeFullScreen?: () => void;
}) {
  const palette = useDevicePalette();
  return <View style={[d.windowBar, { backgroundColor: palette.raised, borderBottomColor: palette.border }]}>
    <View style={d.trafficLights}>{[
      { name: 'Close window', color: '#ff6058', action: close },
      { name: 'Minimize window', color: '#febc2e', action: minimize },
      { name: 'Toggle full screen', color: '#29c840', action: maximize },
    ].map(light => <Pressable key={light.name} inputVisible={Boolean(title)} accessibilityRole="button" accessibilityLabel={light.name} onPress={light.action} style={d.lightTarget}><View style={[d.light, { backgroundColor: light.color }]} /></Pressable>)}</View>
    <View style={d.windowHeading}>{title === 'Browser' && <BrowserIcon size={18} />}<Text numberOfLines={1} style={[d.windowTitle, { color: palette.text }]}>{title}</Text></View>
    <View style={d.windowEnd}>{closeFullScreen && <CollapseButton onPress={closeFullScreen} />}</View>
  </View>;
}

export const desktopStyles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#142f42', overflow: 'hidden' },
  window: { flex: 1, overflow: 'hidden' },
  restoredWindow: { margin: 10, borderRadius: 12, borderWidth: 1, borderColor: '#687984' },
});

const d = StyleSheet.create({
  sky: { ...StyleSheet.absoluteFillObject, backgroundColor: '#24485e' },
  sun: { position: 'absolute', width: 230, height: 230, borderRadius: 115, backgroundColor: '#e5c29b', top: '16%', right: -55 },
  farMountain: { position: 'absolute', width: 650, height: 450, backgroundColor: '#3a6877', transform: [{ rotate: '-32deg' }], borderRadius: 55, bottom: '9%', left: -330 },
  nearMountain: { position: 'absolute', width: 650, height: 430, backgroundColor: '#1d485d', transform: [{ rotate: '32deg' }], borderRadius: 80, bottom: '-6%', right: -310 },
  foreground: { position: 'absolute', width: 800, height: 360, backgroundColor: '#143448', transform: [{ rotate: '-20deg' }], borderRadius: 100, bottom: -210, left: -200 },
  home: { flex: 1 },
  menuBar: { height: 44, paddingHorizontal: 12, flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', backgroundColor: 'rgba(10,26,38,0.35)' },
  launchers: { padding: 24, gap: 24, alignItems: 'flex-start' },
  launcher: { width: 76, alignItems: 'center', gap: 8, paddingVertical: 6 },
  appName: { color: '#fff', fontSize: 13, fontWeight: '500', textShadowColor: 'rgba(0,0,0,0.5)', textShadowOffset: { width: 0, height: 1 }, textShadowRadius: 4 },
  icon: { width: 58, height: 58, borderRadius: 13, alignItems: 'center', justifyContent: 'center', shadowColor: '#000', shadowOffset: { width: 0, height: 3 }, shadowOpacity: 0.2, shadowRadius: 6 },
  terminalIcon: { backgroundColor: '#202833', borderWidth: 1, borderColor: '#8b99a3' },
  prompt: { color: '#f5f6f8', fontSize: 31, fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace', marginTop: -4 },
  folderIcon: { width: 62, height: 54, marginTop: 4 },
  folderTab: { position: 'absolute', width: 29, height: 15, backgroundColor: '#8fc6eb', top: 0, left: 2, borderTopLeftRadius: 5, borderTopRightRadius: 5 },
  folderBody: { position: 'absolute', top: 9, bottom: 0, left: 0, right: 0, borderRadius: 6, backgroundColor: '#63ace1', borderWidth: 1, borderColor: '#9cd3ef' },
  folderShine: { position: 'absolute', top: 13, left: 4, right: 4, height: 2, backgroundColor: '#a6d5f0', borderRadius: 1 },
  compass: { width: 58, height: 58, borderRadius: 29, backgroundColor: '#edf4f7', borderWidth: 1, borderColor: '#b6cbd7', alignItems: 'center', justifyContent: 'center' },
  compassFace: { width: 48, height: 48, borderRadius: 24, backgroundColor: '#168fd0', alignItems: 'center', justifyContent: 'center' },
  compassNeedle: { transform: [{ rotate: '45deg' }] },
  needleNorth: { width: 0, height: 0, borderLeftWidth: 5, borderRightWidth: 5, borderBottomWidth: 20, borderLeftColor: 'transparent', borderRightColor: 'transparent', borderBottomColor: '#ff635b' },
  needleSouth: { width: 0, height: 0, borderLeftWidth: 5, borderRightWidth: 5, borderTopWidth: 20, borderLeftColor: 'transparent', borderRightColor: 'transparent', borderTopColor: '#fff' },
  dock: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 10, paddingVertical: 4, borderTopWidth: 1, borderColor: 'rgba(195,218,228,0.25)', backgroundColor: '#0d1d29' },
  dockApp: { width: 48, height: 48, alignItems: 'center', justifyContent: 'center', borderRadius: 7 },
  dockActive: { backgroundColor: 'rgba(217,237,245,0.15)' },
  dockIcon: { transform: [{ scale: 0.58 }], height: 48, alignItems: 'center', justifyContent: 'center' },
  clock: { minWidth: 68, alignItems: 'center', justifyContent: 'center', gap: 3 },
  clockText: { color: '#f5f6f7', fontSize: 12, fontVariant: ['tabular-nums'] },
  clockDate: { color: '#b6c7d2', fontSize: 10 },
  runningDot: { position: 'absolute', bottom: 1, width: 4, height: 4, borderRadius: 2, backgroundColor: '#a3c8db' },
  windowBar: { height: 46, borderBottomWidth: 1, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 6 },
  trafficLights: { flexDirection: 'row', width: 88 },
  lightTarget: { width: 28, height: 44, alignItems: 'center', justifyContent: 'center' },
  light: { width: 13, height: 13, borderRadius: 7, borderWidth: 0.5, borderColor: 'rgba(0,0,0,0.15)' },
  windowHeading: { flex: 1, flexDirection: 'row', gap: 6, alignItems: 'center', justifyContent: 'center' },
  windowTitle: { flexShrink: 1, textAlign: 'center', fontSize: 13, fontWeight: '600' },
  windowEnd: { width: 104, alignItems: 'flex-end' },
  collapseTarget: { minWidth: 88, height: 44, paddingHorizontal: 10, flexDirection: 'row', gap: 6, alignItems: 'center', justifyContent: 'center', borderRadius: 8, borderWidth: 1 },
  collapseText: { fontSize: 13, fontWeight: '600' },
});
