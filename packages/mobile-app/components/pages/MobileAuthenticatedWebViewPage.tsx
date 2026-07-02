import type { RefObject } from 'react';
import type { StyleProp, TextStyle, ViewStyle } from 'react-native';
import { ActivityIndicator, Text, View } from 'react-native';
import WebView from 'react-native-webview';
import type { WebViewSource } from 'react-native-webview/lib/WebViewTypes';
import type {
  WebViewErrorEvent,
  WebViewHttpErrorEvent,
  WebViewMessageEvent,
  WebViewNavigationEvent,
} from 'react-native-webview/lib/WebViewTypes';

type MobileAuthenticatedWebViewStyles = {
  mobileWebShellLoading: StyleProp<ViewStyle>;
  mobileWebShellLoadingText: StyleProp<TextStyle>;
  mobileWebShellWebView: StyleProp<ViewStyle>;
  mobileWebShellDebugOverlay?: StyleProp<ViewStyle>;
  mobileWebShellDebugText?: StyleProp<TextStyle>;
};

type MobileAuthenticatedWebViewPageProps = {
  styles: MobileAuthenticatedWebViewStyles;
  source: WebViewSource | null;
  webViewRef: RefObject<WebView | null>;
  bridgeScript: string;
  reloadKey: number;
  loadingLabel: string;
  debugLabel?: string | null;
  onMessage: (event: WebViewMessageEvent) => void;
  onLoadStart?: (event: WebViewNavigationEvent) => void;
  onLoadEnd?: (event: WebViewNavigationEvent | WebViewErrorEvent) => void;
  onError?: (event: WebViewErrorEvent) => void;
  onHttpError?: (event: WebViewHttpErrorEvent) => void;
};

export function MobileAuthenticatedWebViewPage({
  styles,
  source,
  webViewRef,
  bridgeScript,
  reloadKey,
  loadingLabel,
  debugLabel,
  onMessage,
  onLoadStart,
  onLoadEnd,
  onError,
  onHttpError,
}: MobileAuthenticatedWebViewPageProps): React.JSX.Element {
  if (!source) {
    return (
      <View style={styles.mobileWebShellLoading}>
        <ActivityIndicator color="#0ea5e9" />
        <Text style={styles.mobileWebShellLoadingText}>{loadingLabel}</Text>
      </View>
    );
  }

  return (
    <View style={styles.mobileWebShellWebView}>
    <WebView
      key={`mobile-auth-webview-${reloadKey}`}
      ref={webViewRef}
      source={source}
      style={styles.mobileWebShellWebView}
      containerStyle={styles.mobileWebShellWebView}
      injectedJavaScriptBeforeContentLoaded={bridgeScript}
      injectedJavaScript={"'true';"}
      javaScriptEnabled
      domStorageEnabled
      sharedCookiesEnabled
      allowsInlineMediaPlayback
      mediaPlaybackRequiresUserAction={false}
      mediaCapturePermissionGrantType="grant"
      cacheEnabled={false}
      bounces={false}
      scalesPageToFit={false}
      originWhitelist={['https://*', 'http://*', 'blob:*', 'about:blank']}
      allowUniversalAccessFromFileURLs={true}
      allowFileAccess={true}
      allowFileAccessFromFileURLs={true}
      mixedContentMode="always"
      setSupportMultipleWindows={false}
      overScrollMode="never"
      contentInsetAdjustmentBehavior="never"
      automaticallyAdjustContentInsets={false}
      showsHorizontalScrollIndicator={false}
      showsVerticalScrollIndicator={false}
      textZoom={100}
      pullToRefreshEnabled={false}
      allowsBackForwardNavigationGestures
      allowsLinkPreview={false}
      onMessage={onMessage}
      onLoadStart={onLoadStart}
      onLoadEnd={onLoadEnd}
      onError={onError}
      onHttpError={onHttpError}
    />
      {debugLabel ? (
        <View pointerEvents="none" style={styles.mobileWebShellDebugOverlay}>
          <Text style={styles.mobileWebShellDebugText}>{debugLabel}</Text>
        </View>
      ) : null}
    </View>
  );
}
