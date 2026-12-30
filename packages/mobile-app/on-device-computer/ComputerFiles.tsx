import { recordNativeFilesConsumer } from './nativeComputerDiagnostics';
import { isSyncedFilePath, MOBILE_PROJECT_DRIVE } from './folderSyncStorage';
import { mobileAppBoundDomains } from '../config/mobileBrowserPolicy';
import { useEffect, useRef, useState } from 'react';
import { Alert, Platform, ScrollView, StyleSheet, Text, View } from 'react-native';
import WebView from 'react-native-webview';
import { createElement } from 'react';
import type { OnDeviceComputer } from './runtime';
import { resolveWorkspacePath, type WorkspaceEntry } from './workspace';
import { shareComputerFile } from './persistence';
import { useComputerStyles } from './styles';
import { CodeEditor, type CodeEditorHandle } from './CodeEditor';
import { InputPressable } from './DesktopInputSurface';
import { InputTextField } from './InputTextField';

export function ComputerFiles({ computer, active = true }: { computer: OnDeviceComputer; active?: boolean }) {
  const s = useComputerStyles();
  const [path, setPath] = useState('/home/mobile');
  const [listingResult, setListingResult] = useState<{computer: OnDeviceComputer; path: string; entries: WorkspaceEntry[]} | null>(null);
  const entries = listingResult?.computer === computer && listingResult.path === path ? listingResult.entries : [];
  const visibleEntries = isSyncedFilePath(path)
    ? entries.filter(entry => entry.kind !== 'directory' || !entry.name.startsWith('.'))
    : entries;
  const [selected, setSelected] = useState<string | null>(null);
  const [selectedPhoto, setSelectedPhoto] = useState(false);
  const [content, setContent] = useState('');
  const [savedContent, setSavedContent] = useState('');
  const [newName, setNewName] = useState('');
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState(false);
  const [previewContent, setPreviewContent] = useState<string | null>(null);
  const editor = useRef<CodeEditorHandle>(null);
  const listing = useRef({ computer, path, active, request: 0 });
  if (listing.current.computer !== computer || listing.current.path !== path || listing.current.active !== active)
    listing.current = { computer, path, active, request: 0 };
  const metadata = (value: WorkspaceEntry[]) => ({
    pathClass: (path === '/home/mobile' ? 'home' : path === '/' ? 'root' : isSyncedFilePath(path) ? 'drive' : 'other') as 'home'|'root'|'drive'|'other',
    count: value.length, driveIncluded: value.some(entry => entry.path === MOBILE_PROJECT_DRIVE),
  });
  const refresh = async () => {
    const context = listing.current;
    if (!context.active || context.computer !== computer || context.path !== path) return;
    const request = ++context.request;
    recordNativeFilesConsumer('started', metadata([]));
    try {
      const result = await computer.client.execute('executeOnDeviceComputerTool', { action: 'files_list', path });
      const next = result.entries ?? [];
      if (listing.current !== context || context.request !== request) {
        recordNativeFilesConsumer('discarded', metadata(next)); return;
      }
      recordNativeFilesConsumer('complete', metadata(next));
      setListingResult({ computer, path, entries: [...next] });
    } catch (failure) {
      if (listing.current !== context || context.request !== request) return;
      recordNativeFilesConsumer('failed', metadata([])); setError((failure as Error).message);
    }
  };
  useEffect(() => {
    const context = listing.current;
    if (!active) return;
    void refresh(); const unsubscribe = computer.subscribeWorkspace(() => void refresh());
    return () => { context.request++; unsubscribe(); };
  }, [computer, path, active]);
  useEffect(() => {
    if (active && selected === null && listingResult?.computer === computer && listingResult.path === path)
      recordNativeFilesConsumer('rendered', metadata(listingResult.entries));
  }, [listingResult, computer, path, active, selected]);
  const operation = async (action: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true); setError(''); setStatus('');
    try { await action(); await refresh(); } catch (failure) { setError((failure as Error).message); }
    finally { setBusy(false); }
  };
  const editorValue = async () => { const text = preview ? content : await editor.current!.readValue(); setContent(text); return text; };
  const openFile = async (entry: WorkspaceEntry, photo = false) => {
    if (entry.kind === 'directory') { setPath(entry.path); return; }
    const isPhoto = photo || (entry.path.startsWith('/user-files/') && /\.(?:heic|heif|jpe?g|png|gif|webp|avif)$/i.test(entry.name));
    if (isPhoto) {
      setContent(''); setSavedContent(''); setPreview(false); setPreviewContent(null); setSelectedPhoto(true); setSelected(entry.path);
      return;
    }
    const file = await computer.client.execute('executeOnDeviceComputerTool', { action: 'files_read', path: entry.path });
    setContent(file.text); setSavedContent(file.text); setPreview(false); setPreviewContent(null); setSelectedPhoto(false); setSelected(entry.path);
  };
  const pick = (photo: boolean) => operation(async () => {
    const result = await computer.client.execute('executeOnDeviceComputerTool', { action: photo ? 'photos_pick' : 'files_pick' });
    const entry = result.entries?.[0];
    if (!entry) return;
    setPath('/user-files');
    await openFile(entry, photo);
  });
  const closeFile = async () => {
    if (selectedPhoto) { setSelected(null); setSelectedPhoto(false); return; }
    let text: string;
    try { text = await editorValue(); setContent(text); } catch (failure) { setError((failure as Error).message); return; }
    if (text !== savedContent) {
      Alert.alert('Discard unsaved changes?', 'Your last saved version will remain.', [
        { text: 'Keep editing', style: 'cancel' }, { text: 'Discard', style: 'destructive', onPress: () => setSelected(null) },
      ]);
    } else setSelected(null);
  };
  return <View style={[s.flex, { padding: 16, gap: 12 }]}>
    <View style={[s.row, s.spread]}>
      <Text selectable numberOfLines={1} ellipsizeMode="middle" accessibilityLabel={selected ?? path} style={[s.small, s.flex]}>{selected ?? path}</Text>
      <InputPressable inputVisible={active} accessibilityRole="button" disabled={busy} style={s.link} onPress={() => { if (selected) void closeFile(); else if (path !== '/') { setError(''); setStatus(''); setPath(resolveWorkspacePath('..', path)); } }}><Text style={s.linkText}>{selected ? 'Close file' : 'Up'}</Text></InputPressable>
    </View>
    {!!error && <Text accessibilityRole="alert" style={s.error}>{error}</Text>}
    {!!error && !selected && isSyncedFilePath(path) && <InputPressable inputVisible={active} accessibilityRole="button"
      disabled={busy} style={s.link} onPress={() => { setError(''); void refresh(); }}>
      <Text style={s.linkText}>Reload folder</Text>
    </InputPressable>}
    {!!status && <Text style={s.success}>{status}</Text>}
    {selected ? <>
      {selectedPhoto ? <View style={[s.flex, { justifyContent: 'center', alignItems: 'center' }]}><Text numberOfLines={1} ellipsizeMode="middle" accessibilityLabel={decodeURIComponent(selected.split('/').pop()!)} style={[s.heading, { maxWidth: '100%' }]}>{decodeURIComponent(selected.split('/').pop()!)}</Text><Text style={s.small}>Photo</Text></View> : <View style={s.flex}>
        <View collapsable={false} style={[s.flex, preview && { opacity: 0 }]} pointerEvents={preview ? 'none' : 'auto'} accessibilityElementsHidden={preview} importantForAccessibility={preview ? 'no-hide-descendants' : 'auto'}>
          <CodeEditor ref={editor} filename={selected} value={content} onChangeText={setContent} readOnly={busy} active={active && !preview} />
        </View>
        {previewContent !== null && <View collapsable={false} style={[StyleSheet.absoluteFill, !preview && { opacity: 0 }]} pointerEvents={preview ? 'auto' : 'none'} accessibilityElementsHidden={!preview} importantForAccessibility={preview ? 'auto' : 'no-hide-descendants'}>
          {Platform.OS === 'web' ? createElement('iframe', { title: 'Workspace HTML preview', srcDoc: previewContent, sandbox: 'allow-scripts', style: { flex: 1, width: '100%', minHeight: 300, border: 0 } }) :
          <WebView limitsNavigationsToAppBoundDomains={mobileAppBoundDomains} source={{ html: previewContent, baseUrl: 'https://workspace.aglit.invalid/' }} style={s.flex} incognito
            originWhitelist={['*']} allowFileAccess={false} allowFileAccessFromFileURLs={false}
            allowUniversalAccessFromFileURLs={false} mixedContentMode="never" sharedCookiesEnabled={false}
            onShouldStartLoadWithRequest={request => request.url === 'about:blank' || request.url.startsWith('https://workspace.aglit.invalid/')}
            javaScriptCanOpenWindowsAutomatically={false} setSupportMultipleWindows={false} />}
        </View>}
      </View>}
      {/\.html?$/i.test(selected) && <InputPressable inputVisible={active} accessibilityRole="button" disabled={busy} style={s.link} onPress={() => void operation(async () => { if (!preview) setPreviewContent(await editorValue()); setPreview(value => !value); })}><Text style={s.linkText}>{preview ? 'Edit HTML' : 'Preview HTML'}</Text></InputPressable>}
      <View style={s.row}>
        {selectedPhoto ? <InputPressable inputVisible={active} accessibilityRole="button" disabled={busy} style={[s.button, s.flex]} onPress={() => void operation(async () => {
          await computer.client.execute('executeOnDeviceComputerTool', { action: 'photos_save', path: selected }); setStatus('Saved to Photos');
        })}><Text style={s.buttonText}>Save to Photos</Text></InputPressable> : <>
        <InputPressable inputVisible={active} accessibilityRole="button" disabled={busy} style={[s.button, s.flex]} onPress={() => void operation(async () => {
          const text = await editorValue();
          await computer.client.execute('executeOnDeviceComputerTool', { action: 'files_write', path: selected, content: text, expected_content: savedContent }); setContent(text); setSavedContent(text); setStatus('Saved');
        })}><Text style={s.buttonText}>Save file</Text></InputPressable>
        <InputPressable inputVisible={active} accessibilityRole="button" disabled={busy} style={[s.button, s.secondary]} onPress={() => void operation(async () => { await shareComputerFile(selected.split('/').pop()!, await editorValue()); })}><Text style={s.secondaryText}>Export</Text></InputPressable>
        </>}
      </View>
    </> : <>
      {Platform.OS === 'ios' && <View style={s.row}>
        <InputPressable inputVisible={active} accessibilityRole="button" disabled={busy} style={[s.button, s.flex]} onPress={() => void pick(false)}><Text style={s.buttonText}>Open from Files</Text></InputPressable>
        <InputPressable inputVisible={active} accessibilityRole="button" disabled={busy} style={[s.button, s.secondary]} onPress={() => void pick(true)}><Text style={s.secondaryText}>Choose photo</Text></InputPressable>
      </View>}
      <ScrollView style={s.flex}>{visibleEntries.map(entry => <InputPressable inputVisible={active} accessibilityRole="button" key={entry.path} style={s.fileRow} onPress={() => {
        setError(''); setStatus('');
        if (entry.kind === 'directory') setPath(entry.path);
        else void operation(() => openFile(entry));
      }}><Text numberOfLines={1} ellipsizeMode="middle" accessibilityLabel={entry.name} style={s.heading}>{entry.kind === 'directory' ? '▸ ' : ''}{entry.name}</Text><Text style={s.small}>{entry.kind === 'directory' ? 'Folder' : 'File'}</Text></InputPressable>)}</ScrollView>
      {path !== '/user-files' && <><InputTextField inputVisible={active} editable={!busy} accessibilityLabel="New file or folder name" style={s.input} value={newName} onChangeText={setNewName} autoCapitalize="none" placeholder="New file or folder name" maxLength={120} />
      <View style={s.row}>{(['file', 'folder'] as const).map(kind => <InputPressable inputVisible={active} accessibilityRole="button" key={kind} disabled={busy || !newName.trim()} style={[s.button, s.flex, (!newName.trim() || busy) && s.disabled]} onPress={() => void operation(async () => {
        if (!newName.trim() || /[\/\\]/.test(newName) || ['.', '..'].includes(newName.trim())) throw new Error('Enter a file or folder name without slashes');
        const target = resolveWorkspacePath(newName.trim(), path);
        if (entries.some(entry => entry.path === target)) throw new Error('That name already exists');
        await computer.client.execute('executeOnDeviceComputerTool', kind === 'file' ? { action: 'files_write', path: target, content: '' } : { action: 'files_mkdir', path: target }); setNewName('');
      })}><Text style={s.buttonText}>New {kind}</Text></InputPressable>)}</View></>}
    </>}
  </View>;
}
