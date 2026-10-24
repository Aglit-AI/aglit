import { useEffect, useState } from 'react';
import { Alert, Platform, Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import WebView from 'react-native-webview';
import { createElement } from 'react';
import type { OnDeviceComputer } from './runtime';
import { resolveWorkspacePath, type WorkspaceEntry } from './workspace';
import { shareComputerFile } from './persistence';
import { computerStyles as s } from './styles';

export function ComputerFiles({ computer }: { computer: OnDeviceComputer }) {
  const [path, setPath] = useState('/home/mobile');
  const [entries, setEntries] = useState<WorkspaceEntry[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [content, setContent] = useState('');
  const [savedContent, setSavedContent] = useState('');
  const [newName, setNewName] = useState('');
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState(false);
  const refresh = async () => {
    try { const result = await computer.client.execute('executeOnDeviceComputerTool', { action: 'files_list', path }); setEntries(result.entries ?? []); }
    catch (failure) { setError((failure as Error).message); }
  };
  useEffect(() => { void refresh(); return computer.subscribeWorkspace(() => void refresh()); }, [computer, path]);
  const operation = async (action: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true); setError(''); setStatus('');
    try { await action(); await refresh(); } catch (failure) { setError((failure as Error).message); }
    finally { setBusy(false); }
  };
  const closeFile = () => {
    if (content !== savedContent) {
      Alert.alert('Discard unsaved changes?', 'Your last saved version will remain.', [
        { text: 'Keep editing', style: 'cancel' }, { text: 'Discard', style: 'destructive', onPress: () => setSelected(null) },
      ]);
    } else setSelected(null);
  };
  return <View style={[s.flex, { padding: 16, gap: 12 }]}>
    <View style={[s.row, s.spread]}>
      <Text selectable style={[s.small, s.flex]}>{selected ?? path}</Text>
      <Pressable accessibilityRole="button" style={s.link} onPress={() => { if (selected) closeFile(); else if (path !== '/') setPath(resolveWorkspacePath('..', path)); }}><Text style={s.linkText}>{selected ? 'Close file' : 'Up'}</Text></Pressable>
    </View>
    {!!error && <Text accessibilityRole="alert" style={s.error}>{error}</Text>}
    {!!status && <Text style={s.success}>{status}</Text>}
    {selected ? <>
      {preview ? Platform.OS === 'web' ? createElement('iframe', { title: 'Workspace HTML preview', srcDoc: content, sandbox: 'allow-scripts', style: { flex: 1, width: '100%', minHeight: 300, border: 0 } }) :
        <WebView source={{ html: content, baseUrl: 'https://workspace.aglit.invalid/' }} style={s.flex} incognito
          originWhitelist={['*']} allowFileAccess={false} allowFileAccessFromFileURLs={false}
          allowUniversalAccessFromFileURLs={false} mixedContentMode="never" sharedCookiesEnabled={false}
          onShouldStartLoadWithRequest={request => request.url === 'about:blank' || request.url.startsWith('https://workspace.aglit.invalid/')}
          javaScriptCanOpenWindowsAutomatically={false} setSupportMultipleWindows={false} /> :
        <TextInput accessibilityLabel="File contents" style={[s.input, s.editor]} multiline value={content} onChangeText={setContent} autoCapitalize="none" autoCorrect={false} maxLength={262144} editable={!busy} />}
      {/\.html?$/i.test(selected) && <Pressable accessibilityRole="button" style={s.link} onPress={() => setPreview(value => !value)}><Text style={s.linkText}>{preview ? 'Edit HTML' : 'Preview HTML'}</Text></Pressable>}
      <View style={s.row}>
        <Pressable accessibilityRole="button" disabled={busy} style={[s.button, s.flex]} onPress={() => void operation(async () => {
          await computer.client.execute('executeOnDeviceComputerTool', { action: 'files_write', path: selected, content, expected_content: savedContent }); setSavedContent(content); setStatus('Saved');
        })}><Text style={s.buttonText}>Save file</Text></Pressable>
        <Pressable accessibilityRole="button" disabled={busy} style={[s.button, s.secondary]} onPress={() => void operation(() => shareComputerFile(selected.split('/').pop()!, content))}><Text style={s.secondaryText}>Export</Text></Pressable>
      </View>
    </> : <>
      <ScrollView style={s.flex}>{entries.map(entry => <Pressable accessibilityRole="button" key={entry.path} style={s.fileRow} onPress={() => {
        setError(''); setStatus('');
        if (entry.kind === 'directory') setPath(entry.path);
        else void operation(async () => { const file = await computer.client.execute('executeOnDeviceComputerTool', { action: 'files_read', path: entry.path }); setContent(file.text); setSavedContent(file.text); setPreview(false); setSelected(entry.path); });
      }}><Text style={s.heading}>{entry.kind === 'directory' ? '▸ ' : ''}{entry.name}</Text><Text style={s.small}>{entry.kind === 'directory' ? 'Folder' : 'File'}</Text></Pressable>)}</ScrollView>
      <TextInput accessibilityLabel="New file or folder name" style={s.input} value={newName} onChangeText={setNewName} autoCapitalize="none" placeholder="New file or folder name" maxLength={120} />
      <View style={s.row}>{(['file', 'folder'] as const).map(kind => <Pressable accessibilityRole="button" key={kind} disabled={busy || !newName.trim()} style={[s.button, s.flex, (!newName.trim() || busy) && s.disabled]} onPress={() => void operation(async () => {
        if (!newName.trim() || /[\/\\]/.test(newName) || ['.', '..'].includes(newName.trim())) throw new Error('Enter a file or folder name without slashes');
        const target = resolveWorkspacePath(newName.trim(), path);
        if (entries.some(entry => entry.path === target)) throw new Error('That name already exists');
        await computer.client.execute('executeOnDeviceComputerTool', kind === 'file' ? { action: 'files_write', path: target, content: '' } : { action: 'files_mkdir', path: target }); setNewName('');
      })}><Text style={s.buttonText}>New {kind}</Text></Pressable>)}</View>
    </>}
  </View>;
}
