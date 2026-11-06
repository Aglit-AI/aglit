import { Component, type ReactNode, useEffect, useState } from 'react';
import { reloadAppAsync } from 'expo';
import { ActivityIndicator, Pressable, Text, View } from 'react-native';

/** Native fallback: remains readable even when the web document cannot start. */
export function MobileStartupStatus({ stage, error, onRetry }: {
  stage: string; error?: string | null; onRetry?: () => void;
}) {
  const [elapsed, setElapsed] = useState(0);
  useEffect(() => {
    const started = Date.now();
    setElapsed(0);
    const timer = setInterval(() => setElapsed(Math.floor((Date.now() - started) / 1000)), 1000);
    return () => clearInterval(timer);
  }, [stage]);
  return <View style={{ alignItems: 'center', padding: 24, gap: 12, maxWidth: 420, alignSelf: 'center' }}>
    {!error && <ActivityIndicator color="#475569" />}
    <Text accessibilityRole={error ? 'alert' : 'header'} style={{ color: '#111827', fontSize: 17, fontWeight: '600', textAlign: 'center' }}>
      {error ? 'Aglit couldn’t finish opening' : stage}
    </Text>
    <Text style={{ color: '#475569', textAlign: 'center' }}>
      {error || 'Loading continues until the screen is ready or a connection error occurs.'}
    </Text>
    <Text style={{ color: '#64748b', fontSize: 13 }}>{stage} · {elapsed}s</Text>
    {onRetry && <Pressable accessibilityRole="button" onPress={onRetry} style={{ padding: 14 }}>
      <Text style={{ color: '#0369a1', fontWeight: '600' }}>Try again</Text>
    </Pressable>}
  </View>;
}

// Render failures must leave a native recovery screen rather than an empty root.
export class MobileStartupBoundary extends Component<{ children: ReactNode }, { failed: boolean; reloadFailed: boolean }> {
  state = { failed: false, reloadFailed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(error: Error) { console.error('[startup] Native app render failed', error); }
  render() {
    if (!this.state.failed) return this.props.children;
    return <View style={{ flex: 1, justifyContent: 'center', backgroundColor: '#f3f4f7' }}>
      <MobileStartupStatus stage="Opening Aglit" error={this.state.reloadFailed
        ? 'Reload failed. Close and reopen Aglit to try again.'
        : 'The app encountered a startup error. Try reloading Aglit.'}
        onRetry={() => { void reloadAppAsync('Retry app startup').catch(() => this.setState({ reloadFailed: true })); }} />
    </View>;
  }
}
