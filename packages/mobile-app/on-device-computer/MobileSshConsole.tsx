import { useEffect, useMemo, useRef, useState } from 'react';
import { useDevicePalette } from '../styles/devicePalette';
import { Modal, Platform, Pressable, SafeAreaView, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import type { MobileEmployeeTool } from './employeeTool';

/** Manual SSH does not require configuring or invoking an AI account. */
export function MobileSshConsole({ employeeTool }: { employeeTool?: MobileEmployeeTool }) {
  const palette = useDevicePalette();
  const s = useMemo(() => createStyles(palette), [palette]);
  const [visible, setVisible] = useState(false), [devices, setDevices] = useState<{ id: string; name: string }[]>([]);
  const [device, setDevice] = useState(''), [command, setCommand] = useState(''), [output, setOutput] = useState('');
  const [busy, setBusy] = useState(false);
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => { active.current?.abort(); }, [employeeTool]);
  if (!employeeTool || Platform.OS !== 'android') return null;
  const close = () => { active.current?.abort(); setVisible(false); };
  const open = async () => {
    setVisible(true); setOutput('Loading your computers…');
    try {
      const result = await employeeTool.execute({ action: 'list' });
      const rows = Array.isArray(result.employees) ? result.employees as { id: string; name: string }[] : [];
      setDevices(rows); setOutput(rows.length ? 'Select a paired personal Mac.' : 'No computers available. Sign in and pair your Mac first.');
    } catch (error) { setOutput((error as Error).message); }
  };
  const run = async () => {
    if (busy || !device || !command.trim()) return;
    const controller = new AbortController(); active.current = controller; setBusy(true); setOutput('Connecting with SSH…');
    try {
      const result = await employeeTool.ssh({ action: 'ssh_execute', device_id: device, command }, controller.signal);
      setOutput(`${result.output ?? ''}\n[SSH exit ${result.exit_code}; host key verified]`);
    } catch (error) { setOutput((error as Error).message); }
    finally { active.current = null; setBusy(false); }
  };
  return <>
    <Pressable accessibilityRole="button" onPress={() => void open()} style={s.link}><Text style={s.linkText}>SSH terminal</Text></Pressable>
    <Modal visible={visible} animationType="slide" onRequestClose={close}>
      <SafeAreaView style={s.page}>
        <View style={s.row}><Text style={s.title}>SSH terminal</Text><Pressable accessibilityRole="button" onPress={close}><Text style={s.linkText}>Close</Text></Pressable></View>
        <ScrollView style={{ maxHeight: 150 }}>
          {devices.map(row => <Pressable accessibilityRole="button" accessibilityState={{ selected: device === row.id }} disabled={busy} key={row.id} onPress={() => setDevice(row.id)} style={[s.device, device === row.id && s.selected]}><Text style={s.text}>{row.name}</Text><Text style={s.deviceId}>{row.id}</Text></Pressable>)}
        </ScrollView>
        <TextInput accessibilityLabel="SSH command" placeholder="Enter a command" placeholderTextColor={palette.secondary} value={command} onChangeText={setCommand} editable={!busy} multiline autoCapitalize="none" autoCorrect={false} style={s.command} />
        <View style={s.row}><Pressable accessibilityRole="button" disabled={busy || !device || !command.trim()} onPress={() => void run()} style={s.run}><Text style={s.runText}>Run SSH command</Text></Pressable>{busy && <Pressable accessibilityRole="button" onPress={() => active.current?.abort()}><Text style={s.linkText}>Stop</Text></Pressable>}</View>
        <ScrollView style={s.output}><Text selectable style={s.outputText}>{output}</Text></ScrollView>
      </SafeAreaView>
    </Modal>
  </>;
}
const createStyles = (palette: ReturnType<typeof useDevicePalette>) => StyleSheet.create({
  link: { padding: 10, backgroundColor: palette.surface, alignItems: 'center' }, linkText: { color: palette.link, fontSize: 15 },
  page: { flex: 1, backgroundColor: palette.canvas, padding: 18 }, row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 12 },
  title: { fontSize: 22, fontWeight: '600', color: palette.text }, text: { color: palette.text }, device: { padding: 12, borderRadius: 8, marginBottom: 6, backgroundColor: palette.raised }, selected: { backgroundColor: palette.accentSurface },
  deviceId: { fontSize: 11, color: palette.secondary, marginTop: 4 }, command: { minHeight: 76, marginTop: 12, borderWidth: 1, borderColor: palette.border, borderRadius: 8, padding: 12, color: palette.text, backgroundColor: palette.surface, fontFamily: 'monospace' },
  run: { backgroundColor: palette.action, padding: 12, borderRadius: 8 }, runText: { color: palette.onAction }, output: { flex: 1, backgroundColor: palette.code, borderRadius: 8, padding: 12 }, outputText: { color: palette.onCode, fontFamily: 'monospace', fontSize: 13 },
});
