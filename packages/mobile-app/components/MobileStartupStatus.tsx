import { Component, type ReactNode } from 'react';
import { reloadAppAsync } from 'expo';
import { Pressable, Text, View } from 'react-native';
import { useDevicePalette } from '../styles/devicePalette';

/** Native fallback: remains readable even when the web document cannot start. */
export function MobileStartupStatus({ error, onRetry }: {
  stage: string; error?: string | null; onRetry?: () => void;
}) {
  const palette = useDevicePalette();
  // Ordinary startup stays on the quiet launch surface; errors retain native recovery.
  if (!error) return null;
  return <View style={{ alignItems: 'center', padding: 24, gap: 12, maxWidth: 420, alignSelf: 'center' }}>
    <Text accessibilityRole={error ? 'alert' : 'header'} style={{ color: palette.text, fontSize: 17, fontWeight: '600', textAlign: 'center' }}>
      Aglit couldn’t finish opening
    </Text>
    <Text style={{ color: palette.secondary, textAlign: 'center' }}>
      {error}
    </Text>
    {onRetry && <Pressable accessibilityRole="button" onPress={onRetry} style={{ padding: 14 }}>
      <Text style={{ color: palette.link, fontWeight: '600' }}>Try again</Text>
    </Pressable>}
  </View>;
}

function RecoverySurface({ children }: { children: ReactNode }) {
  const palette = useDevicePalette();
  return <View style={{ flex: 1, justifyContent: 'center', backgroundColor: palette.canvas }}>{children}</View>;
}

// Render failures must leave a native recovery screen rather than an empty root.
export class MobileStartupBoundary extends Component<{ children: ReactNode }, { failed: boolean; reloadFailed: boolean }> {
  state = { failed: false, reloadFailed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(error: Error) { console.error('[startup] Native app render failed', error); }
  render() {
    if (!this.state.failed) return this.props.children;
    return <RecoverySurface>
      <MobileStartupStatus stage="Opening Aglit" error={this.state.reloadFailed
        ? 'Reload failed. Close and reopen Aglit to try again.'
        : 'The app encountered a startup error. Try reloading Aglit.'}
        onRetry={() => { void reloadAppAsync('Retry app startup').catch(() => this.setState({ reloadFailed: true })); }} />
    </RecoverySurface>;
  }
}
