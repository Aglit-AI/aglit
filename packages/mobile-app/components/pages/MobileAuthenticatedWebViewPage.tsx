import type { RefObject } from 'react';
import type { StyleProp, TextStyle, ViewStyle } from 'react-native';
import { ActivityIndicator, Text, View } from 'react-native';
import WebView from 'react-native-webview';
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
};

type MobileAuthenticatedWebViewPageProps = {
  styles: MobileAuthenticatedWebViewStyles;
  source: { uri: string; headers?: Record<string, string> } | null;
  webViewRef: RefObject<WebView | null>;
  bridgeScript: string;
  reloadKey: number;
  loadingLabel: string;
  onMessage: (event: WebViewMessageEvent) => void;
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
  onMessage,
  onLoadEnd,
  onError,
  onHttpError,
}: MobileAuthenticatedWebViewPageProps): React.JSX.Element {
  if (!source) {
    return (
      <View style={styles.mobileWebShellLoading}>
        <ActivityIndicator color="#ffffff" />
        <Text style={styles.mobileWebShellLoadingText}>{loadingLabel}</Text>
      </View>
    );
  }

  return (
    <WebView
      key={`mobile-auth-webview-${reloadKey}-${source.uri}`}
      ref={webViewRef}
      source={source}
      style={styles.mobileWebShellWebView}
      injectedJavaScriptBeforeContentLoaded={bridgeScript}
      injectedJavaScript={"'true';"}
      javaScriptEnabled
      domStorageEnabled
      sharedCookiesEnabled
      allowsInlineMediaPlayback
      mediaPlaybackRequiresUserAction={false}
      mediaCapturePermissionGrantType="grant"
      cacheEnabled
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
      onLoadEnd={onLoadEnd}
      onError={onError}
      onHttpError={onHttpError}
    />
  );
}
