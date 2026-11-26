import { useMemo, useState, type ReactNode } from 'react';
import { useDevicePalette } from '../styles/devicePalette';
import { Keyboard, ScrollView, StyleSheet, Text, View } from 'react-native';
import { ArrowLeft, ArrowRight, Bookmark, Clock, ExternalLink, Globe, Plus, RotateCw, Search, Share2, Square, X, type LucideIcon } from 'lucide-react-native';
import { InputPressable } from './DesktopInputSurface';
import { InputTextField } from './InputTextField';
import type { BrowserBookmark, BrowserVisit } from './browserState';

export type BrowserPanel = 'tabs' | 'bookmarks' | 'history' | null;
type Tab = { id: string; title: string; url: string };
type Props = {
  active: boolean; address: string; title: string; loading: boolean; progress: number;
  canGoBack: boolean; canGoForward: boolean; controlsAvailable: boolean; bookmarked: boolean;
  tabs: Tab[]; activeId: string; maxTabs: number; bookmarks: BrowserBookmark[]; history: BrowserVisit[];
  panel: BrowserPanel; onPanelChange(value: BrowserPanel): void;
  onAddress(value: string): void; onAddressFocus(focused: boolean): void; onGo(): void;
  onNavigation(value: 'back' | 'forward' | 'reload' | 'stop'): void;
  onNewTab(): void; onSelectTab(id: string): void; onCloseTab(id: string): void;
  onOpen(url: string): void; onBookmark(): void; onRemoveBookmark(url: string): void;
  onShare(): void; onExternal(): void; onClearHistory(): void;
  storageError: string; onRetrySave(): void;
  empty: boolean; error?: { title: string; detail: string }; children: ReactNode;
};

function Button({ icon: Icon, label, active, onPress, disabled = false, selected = false, count }: {
  icon: LucideIcon; label: string; active: boolean; onPress(): void; disabled?: boolean; selected?: boolean; count?: number;
}) {
  const palette = useDevicePalette();
  return <InputPressable inputVisible={active} accessibilityRole="button" accessibilityLabel={label}
    accessibilityState={{ disabled, selected }} disabled={disabled} onPress={onPress}
    style={[buttonStyles.button, disabled && { opacity: 0.3 }]}>
    <Icon size={21} color={selected ? palette.link : palette.text} strokeWidth={1.7} />
    {count !== undefined && <Text style={[buttonStyles.count, { color: palette.text }]}>{count}</Text>}
  </InputPressable>;
}

export function BrowserChrome(p: Props) {
  const palette = useDevicePalette();
  const b = useMemo(() => createStyles(palette), [palette]);
  const [filter, setFilter] = useState('');
  const [addressFocused, setAddressFocused] = useState(false);
  const [addressEdited, setAddressEdited] = useState(false);
  const panel = (value: BrowserPanel) => {
    if (value) { setAddressFocused(false); p.onAddressFocus(false); Keyboard.dismiss(); }
    setFilter(''); p.onPanelChange(value);
  };
  const open = (url: string) => { setAddressFocused(false); p.onAddressFocus(false); panel(null); p.onOpen(url); };
  const go = () => { setAddressFocused(false); p.onAddressFocus(false); p.onGo(); };
  const query = addressEdited ? p.address.trim().toLowerCase() : '';
  const seen = new Set<string>();
  const suggestions = [...p.history, ...p.bookmarks].filter(site => {
    if (seen.has(site.url) || !(site.title + ' ' + site.url).toLowerCase().includes(query)) return false;
    seen.add(site.url); return true;
  }).slice(0, 6);
  const saved = p.panel === 'history' ? p.history : p.bookmarks;
  const matching = saved.filter(site => (site.title + ' ' + site.url).toLowerCase().includes(filter.toLowerCase()));
  return <View style={b.root}>
    <View style={b.addressRow}>
      <View style={b.addressPill}>
        <Search size={17} color={palette.secondary} />
        <InputTextField inputVisible={p.active} value={p.address} onChangeText={value => { setAddressEdited(true); p.onAddress(value); }} onSubmit={go}
          onFocus={() => { setAddressEdited(false); setAddressFocused(true); panel(null); p.onAddressFocus(true); }}
          onBlur={() => { setAddressFocused(false); p.onAddressFocus(false); }}
          style={b.address} placeholder="Search or enter website" placeholderTextColor={palette.secondary}
          accessibilityLabel="Search or website address" keyboardType="url" returnKeyType="go"
          autoCapitalize="none" autoCorrect={false} selectTextOnFocus clearButtonMode="while-editing" />
        <Button active={p.active} icon={p.loading ? X : RotateCw} label={p.loading ? 'Stop loading' : 'Reload page'}
          disabled={!p.controlsAvailable || (!p.address && !p.loading)} onPress={() => p.onNavigation(p.loading ? 'stop' : 'reload')} />
      </View>
      <InputPressable inputVisible={p.active} accessibilityRole="button" accessibilityLabel="Open address" onPress={go} style={b.go}><ArrowRight size={21} color={palette.link} /></InputPressable>
    </View>
    <View style={b.progressTrack}>{p.loading && <View style={[b.progress, { width: `${Math.max(4, Math.min(100, p.progress * 100))}%` }]} />}</View>
    {!!p.storageError && <View style={b.notice}><Text style={b.noticeText}>{p.storageError}</Text><InputPressable inputVisible={p.active} accessibilityRole="button" onPress={p.onRetrySave} style={b.smallButton}><Text style={b.link}>Retry</Text></InputPressable></View>}
    <View style={b.content}>
      {p.children}
      {(p.empty || p.error) && <ScrollView style={b.start} contentContainerStyle={b.startContent} keyboardShouldPersistTaps="handled">
        {p.error ? <View style={b.message}>
          <Globe size={32} color={palette.secondary} strokeWidth={1.4} />
          <Text style={b.messageTitle}>{p.error.title}</Text><Text style={b.messageDetail}>{p.error.detail}</Text>
          <InputPressable inputVisible={p.active} accessibilityRole="button" onPress={p.onGo} style={b.retry}><Text style={b.link}>Try again</Text></InputPressable>
        </View> : <>
          <Text style={b.startTitle}>Bookmarks</Text>
          {p.bookmarks.length ? p.bookmarks.slice(0, 12).map(site => <InputPressable key={site.url} inputVisible={p.active} accessibilityRole="button" onPress={() => open(site.url)} style={b.site}>
            <View style={b.siteIcon}><Globe size={19} color={palette.secondary} /></View><View style={b.siteText}><Text style={b.siteTitle} numberOfLines={1}>{site.title}</Text><Text style={b.siteURL} numberOfLines={1}>{displayURL(site.url)}</Text></View>
          </InputPressable>) : <Text style={b.emptyText}>Search above or enter a website. Save pages with the bookmark button to find them here.</Text>}
          {p.bookmarks.length > 12 && <InputPressable inputVisible={p.active} accessibilityRole="button" onPress={() => panel('bookmarks')} style={b.smallButton}><Text style={b.link}>Show all bookmarks</Text></InputPressable>}
        </>}
      </ScrollView>}
      {p.active && addressFocused && <ScrollView style={b.suggestions} keyboardShouldPersistTaps="always" keyboardDismissMode="none" accessibilityLabel="Address suggestions">
        {addressEdited && !!p.address.trim() && <InputPressable inputVisible={p.active} accessibilityRole="button"
          accessibilityLabel={`Search for ${p.address.trim()}`} onPress={() => open('https://duckduckgo.com/?q=' + encodeURIComponent(p.address.trim()))} style={b.site}>
          <Search size={19} color={palette.secondary} /><View style={b.siteText}><Text style={b.siteTitle} numberOfLines={1}>{p.address.trim()}</Text><Text style={b.siteURL}>Search DuckDuckGo</Text></View>
        </InputPressable>}
        {suggestions.map(site => <InputPressable key={site.url} inputVisible={p.active} accessibilityRole="button"
          accessibilityLabel={`Open ${site.title || displayURL(site.url)}`} onPress={() => open(site.url)} style={b.site}>
          {'visitedAt' in site ? <Clock size={19} color={palette.secondary} /> : <Bookmark size={19} color={palette.secondary} />}
          <View style={b.siteText}><Text style={b.siteTitle} numberOfLines={1}>{site.title || displayURL(site.url)}</Text><Text style={b.siteURL} numberOfLines={1}>{displayURL(site.url)}</Text></View>
        </InputPressable>)}
        {!suggestions.length && !p.address.trim() && <Text style={b.emptyText}>Search or enter a website. Recent pages and bookmarks appear here.</Text>}
      </ScrollView>}
      {p.panel && <View style={b.library}>
        <View style={b.libraryHeading}><Text style={b.libraryTitle}>{p.panel === 'tabs' ? `Tabs (${p.tabs.length})` : p.panel === 'history' ? 'History' : 'Bookmarks'}</Text>
          <Button active={p.active} icon={X} label="Close browser library" onPress={() => panel(null)} />
        </View>
        <View style={b.segments}>{(['tabs', 'bookmarks', 'history'] as const).map(value => <InputPressable key={value} inputVisible={p.active} accessibilityRole="tab" accessibilityState={{ selected: p.panel === value }} onPress={() => panel(value)} style={[b.segment, p.panel === value && b.selectedSegment]}><Text style={p.panel === value ? b.selectedSegmentText : b.segmentText}>{value === 'tabs' ? 'Tabs' : value === 'history' ? 'History' : 'Bookmarks'}</Text></InputPressable>)}</View>
        {p.panel !== 'tabs' && <InputTextField inputVisible={p.active} style={b.filter} value={filter} onChangeText={setFilter} placeholder={`Search ${p.panel}`} placeholderTextColor={palette.secondary} accessibilityLabel={`Search ${p.panel}`} autoCorrect={false} />}
        <ScrollView style={b.flex} keyboardShouldPersistTaps="handled">
          {p.panel === 'tabs' ? <>
            {p.tabs.map(tab => <View key={tab.id} style={[b.site, tab.id === p.activeId && b.selectedTab]}>
              <InputPressable inputVisible={p.active} accessibilityRole="button" accessibilityLabel={`Select tab ${tab.title || 'New tab'}`} onPress={() => { panel(null); p.onSelectTab(tab.id); }} style={b.tabRow}>
                <Globe size={19} color={palette.secondary} /><View style={b.siteText}><Text style={b.siteTitle} numberOfLines={1}>{tab.title || 'New tab'}</Text><Text style={b.siteURL} numberOfLines={1}>{tab.url ? displayURL(tab.url) : 'Search or enter a website'}</Text></View>
              </InputPressable><Button active={p.active} icon={X} label={`Close tab ${tab.title || 'New tab'}`} onPress={() => p.onCloseTab(tab.id)} />
            </View>)}
            <InputPressable inputVisible={p.active} accessibilityRole="button" accessibilityLabel="New tab" disabled={p.tabs.length >= p.maxTabs} onPress={() => { panel(null); p.onNewTab(); }} style={b.newTab}><Plus size={20} color={p.tabs.length >= p.maxTabs ? palette.secondary : palette.link} /><Text style={b.link}>{p.tabs.length >= p.maxTabs ? `Close a tab to open another (${p.maxTabs} max)` : 'New tab'}</Text></InputPressable>
          </> : matching.length ? matching.map((site, index) => <View key={site.url + index} style={b.site}>
            <InputPressable inputVisible={p.active} accessibilityRole="button" onPress={() => open(site.url)} style={b.tabRow}><Globe size={18} color={palette.secondary} /><View style={b.siteText}><Text style={b.siteTitle} numberOfLines={1}>{site.title}</Text><Text style={b.siteURL} numberOfLines={1}>{displayURL(site.url)}</Text>{'visitedAt' in site && <Text style={b.date}>{new Date(site.visitedAt as number).toLocaleString()}</Text>}</View></InputPressable>
            {p.panel === 'bookmarks' && <Button active={p.active} icon={X} label={`Remove bookmark ${site.title}`} onPress={() => p.onRemoveBookmark(site.url)} />}
          </View>) : <Text style={b.emptyText}>{filter ? 'No matching pages.' : p.panel === 'history' ? 'Websites you visit will appear here.' : 'Your saved pages will appear here.'}</Text>}
        </ScrollView>
        {p.panel === 'history' && p.history.length > 0 && <InputPressable inputVisible={p.active} accessibilityRole="button" onPress={p.onClearHistory} style={b.libraryAction}><Text style={b.link}>Clear history</Text></InputPressable>}
        <View style={b.libraryActions}><InputPressable inputVisible={p.active} accessibilityRole="button" onPress={p.onExternal} style={b.libraryAction}><ExternalLink size={17} color={palette.link} /><Text style={b.link}>Open in browser</Text></InputPressable></View>
      </View>}
    </View>
    <View style={b.toolbar}>
      <Button active={p.active} icon={ArrowLeft} label="Previous page" disabled={!p.canGoBack} onPress={() => p.onNavigation('back')} />
      <Button active={p.active} icon={ArrowRight} label="Next page" disabled={!p.canGoForward} onPress={() => p.onNavigation('forward')} />
      <Button active={p.active} icon={Share2} label="Share page" disabled={!p.address} onPress={p.onShare} />
      <Button active={p.active} icon={Bookmark} label={p.bookmarked ? 'Remove current bookmark' : 'Bookmark this page'} selected={p.bookmarked} disabled={!p.address} onPress={p.onBookmark} />
      <Button active={p.active} icon={Square} label={`Show ${p.tabs.length} tabs`} count={p.tabs.length} selected={p.panel === 'tabs'} onPress={() => panel(p.panel === 'tabs' ? null : 'tabs')} />
      <Button active={p.active} icon={Clock} label="Show bookmarks and history" selected={p.panel === 'history' || p.panel === 'bookmarks'} onPress={() => panel(p.panel ? null : 'history')} />
    </View>
  </View>;
}

function displayURL(value: string) { try { const url = new URL(value); return url.hostname + (url.pathname === '/' ? '' : url.pathname); } catch { return value; } }
const buttonStyles = StyleSheet.create({
  button: { minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  count: { position: 'absolute', fontSize: 10, fontWeight: '600' },
});
const createStyles = (palette: ReturnType<typeof useDevicePalette>) => StyleSheet.create({
  root: { flex: 1, backgroundColor: palette.surface }, flex: { flex: 1 },
  addressRow: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 10, paddingVertical: 8 },
  addressPill: { flex: 1, flexDirection: 'row', alignItems: 'center', paddingLeft: 12, backgroundColor: palette.raised, borderRadius: 12 },
  address: { flex: 1, minWidth: 0, minHeight: 44, paddingHorizontal: 9, paddingVertical: 9, color: palette.text, fontSize: 14 },
  go: { minWidth: 36, minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  progressTrack: { height: 2, backgroundColor: palette.border }, progress: { height: 2, backgroundColor: palette.accent },
  content: { flex: 1, overflow: 'hidden' },
  start: { ...StyleSheet.absoluteFillObject, backgroundColor: palette.canvas }, startContent: { padding: 20 },
  startTitle: { fontSize: 21, fontWeight: '600', color: palette.text, marginBottom: 12 },
  emptyText: { color: palette.secondary, fontSize: 14, lineHeight: 21, padding: 16 },
  message: { alignItems: 'center', paddingVertical: 26, gap: 12 }, messageTitle: { color: palette.text, fontSize: 20, fontWeight: '600', textAlign: 'center' },
  messageDetail: { color: palette.secondary, fontSize: 14, lineHeight: 21, textAlign: 'center' }, retry: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 18 },
  toolbar: { flexDirection: 'row', justifyContent: 'space-around', alignItems: 'center', minHeight: 48, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: palette.border },
  suggestions: { ...StyleSheet.absoluteFillObject, backgroundColor: palette.canvas, paddingHorizontal: 14, zIndex: 1 },
  library: { ...StyleSheet.absoluteFillObject, backgroundColor: palette.canvas, paddingHorizontal: 14 },
  libraryHeading: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }, libraryTitle: { fontSize: 20, fontWeight: '600', color: palette.text },
  segments: { flexDirection: 'row', borderBottomWidth: StyleSheet.hairlineWidth, borderColor: palette.border },
  segment: { flex: 1, alignItems: 'center', paddingVertical: 12, minHeight: 44, borderBottomWidth: 2, borderBottomColor: 'transparent' }, selectedSegment: { borderBottomColor: palette.accent },
  segmentText: { color: palette.secondary, fontSize: 13 }, selectedSegmentText: { color: palette.link, fontSize: 13, fontWeight: '600' },
  filter: { backgroundColor: palette.raised, borderRadius: 9, minHeight: 42, marginVertical: 10, paddingHorizontal: 12, color: palette.text, fontSize: 14 },
  site: { minHeight: 62, flexDirection: 'row', alignItems: 'center', gap: 10, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: palette.border, paddingVertical: 8, paddingHorizontal: 8 },
  siteIcon: { width: 36, height: 36, borderRadius: 8, backgroundColor: palette.raised, alignItems: 'center', justifyContent: 'center' },
  siteText: { flex: 1, minWidth: 0, gap: 4 }, siteTitle: { fontSize: 14, color: palette.text, fontWeight: '500' }, siteURL: { fontSize: 12, color: palette.secondary }, date: { fontSize: 11, color: palette.secondary },
  tabRow: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 46 }, selectedTab: { backgroundColor: palette.accentSurface },
  newTab: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 52, paddingHorizontal: 8 },
  smallButton: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 10 }, link: { fontSize: 13, color: palette.link, fontWeight: '500' },
  libraryAction: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, minHeight: 44 }, libraryActions: { borderTopWidth: StyleSheet.hairlineWidth, borderColor: palette.border },
  notice: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 12, backgroundColor: palette.raised }, noticeText: { flex: 1, fontSize: 12, color: palette.warning },
});
