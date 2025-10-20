import { useCallback, useEffect, useMemo, useRef } from 'react';
import { ActivityIndicator, Linking, SafeAreaView, StyleSheet, View } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import * as SecureStore from 'expo-secure-store';
import { WebView, WebViewMessageEvent } from 'react-native-webview';

const DEFAULT_WEB_APP_URL = 'https://aglit.ai';
const REFRESH_TOKEN_STORAGE_KEY = 'aglit_refresh_token_secure';
const FALLBACK_ACCESS_TOKEN_TTL_MS = 55 * 60 * 1000; // 55 minutes
const REFRESH_MARGIN_MS = 60 * 1000; // Refresh one minute before expiry

const resolveWebAppUrl = () => {
  const envUrl = typeof process !== 'undefined' ? process.env.EXPO_PUBLIC_WEB_APP_URL : undefined;
  return envUrl?.trim() || DEFAULT_WEB_APP_URL;
};

const buildBridgeScript = () => `
(function () {
  const ACCESS_KEY = 'google_access_token';
  const ACCESS_EXPIRY_KEY = 'google_access_token_expires_at';
  const REFRESH_KEY = 'aglit_refresh_token';
  const USER_EMAIL_KEY = 'aglit_user_email';

  function sendTokens(detail, data) {
    try {
      const payload = data || {
        accessToken: window.localStorage.getItem(ACCESS_KEY),
        accessTokenExpiresAt: window.localStorage.getItem(ACCESS_EXPIRY_KEY),
        refreshToken: window.localStorage.getItem(REFRESH_KEY),
        userEmail: window.localStorage.getItem(USER_EMAIL_KEY),
      };
      window.ReactNativeWebView?.postMessage(
        JSON.stringify({
          type: 'authTokens',
          payload,
          meta: detail || {},
        })
      );
    } catch (error) {
      // Swallow errors to avoid breaking the page script execution.
    }
  }

  function persistTokenResponse(responseData) {
    if (!responseData || typeof responseData !== 'object') {
      return;
    }
    const { accessToken, refreshToken, expiresIn, user, accessTokenExpiresAt } = responseData;
    if (user?.email) {
      window.localStorage.setItem(USER_EMAIL_KEY, user.email);
    }
    if (typeof accessToken === 'string' && accessToken.length > 0) {
      window.localStorage.setItem(ACCESS_KEY, accessToken);
    }
    if (
      typeof accessTokenExpiresAt === 'number' ||
      (typeof accessTokenExpiresAt === 'string' && accessTokenExpiresAt.trim().length > 0)
    ) {
      window.localStorage.setItem(ACCESS_EXPIRY_KEY, String(accessTokenExpiresAt));
    } else {
      const numericExpiresIn =
        typeof expiresIn === 'number' ? expiresIn : Number.parseFloat(String(expiresIn));
      if (Number.isFinite(numericExpiresIn)) {
        const expiresAt = Date.now() + numericExpiresIn * 1000;
        window.localStorage.setItem(ACCESS_EXPIRY_KEY, String(expiresAt));
      }
    }
    if (typeof refreshToken === 'string' && refreshToken.length > 0) {
      window.localStorage.setItem(REFRESH_KEY, refreshToken);
    }
    sendTokens({ source: 'persistTokenResponse' });
  }

  const originalFetch = window.fetch;
  window.fetch = async function (...args) {
    const response = await originalFetch.apply(this, args);
    try {
      const requestInfo = args[0];
      const url = typeof requestInfo === 'string' ? requestInfo : requestInfo?.url;
      if (
        typeof url === 'string' &&
        (url.includes('/users/create-with-oauth') || url.includes('/refresh-token'))
      ) {
        const clone = response.clone();
        clone
          .json()
          .then(data => persistTokenResponse(data))
          .catch(() => {
            /* ignore JSON errors */
          });
      }
    } catch (error) {
      /* ignore instrumentation errors */
    }
    return response;
  };

  const originalSetItem = window.localStorage.setItem;
  window.localStorage.setItem = function (key, value) {
    originalSetItem.call(this, key, value);
    if ([ACCESS_KEY, ACCESS_EXPIRY_KEY, REFRESH_KEY, USER_EMAIL_KEY].includes(key)) {
      sendTokens({ source: 'localStorageSet', key });
    }
  };

  const originalRemoveItem = window.localStorage.removeItem;
  window.localStorage.removeItem = function (key) {
    originalRemoveItem.call(this, key);
    if ([ACCESS_KEY, ACCESS_EXPIRY_KEY, REFRESH_KEY, USER_EMAIL_KEY].includes(key)) {
      sendTokens({ source: 'localStorageRemove', key });
    }
  };

  window.AglitNativeBridge = {
    syncTokens: function (tokens) {
      if (!tokens || typeof tokens !== 'object') {
        return;
      }
      if ('refreshToken' in tokens) {
        const token = tokens.refreshToken;
        if (typeof token === 'string' && token.length > 0) {
          window.localStorage.setItem(REFRESH_KEY, token);
        } else {
          window.localStorage.removeItem(REFRESH_KEY);
        }
      }
      if ('accessToken' in tokens) {
        const token = tokens.accessToken;
        if (typeof token === 'string' && token.length > 0) {
          window.localStorage.setItem(ACCESS_KEY, token);
        } else {
          window.localStorage.removeItem(ACCESS_KEY);
        }
      }
      if ('accessTokenExpiresAt' in tokens) {
        const expiresAt = tokens.accessTokenExpiresAt;
        if (
          typeof expiresAt === 'number' ||
          (typeof expiresAt === 'string' && expiresAt.trim().length > 0)
        ) {
          window.localStorage.setItem(ACCESS_EXPIRY_KEY, String(expiresAt));
        } else {
          window.localStorage.removeItem(ACCESS_EXPIRY_KEY);
        }
      }
      if ('userEmail' in tokens) {
        const email = tokens.userEmail;
        if (typeof email === 'string' && email.length > 0) {
          window.localStorage.setItem(USER_EMAIL_KEY, email);
        } else {
          window.localStorage.removeItem(USER_EMAIL_KEY);
        }
      }
      sendTokens({ source: 'nativeSync' }, tokens);
    },
  };

  setTimeout(() => sendTokens({ source: 'bridgeInit' }), 0);
})();
true;
`;
type AuthPayload = {
  accessToken?: string | null;
  accessTokenExpiresAt?: string | number | null;
  refreshToken?: string | null;
  userEmail?: string | null;
};

const clampExpiryToFallbackWindow = (expiresAt: number | null) => {
  if (!expiresAt || Number.isNaN(expiresAt)) {
    return null;
  }
  const maxAllowed = Date.now() + FALLBACK_ACCESS_TOKEN_TTL_MS;
  return Math.min(expiresAt, maxAllowed);
};

export default function App(): JSX.Element {
  const webAppUrl = useMemo(resolveWebAppUrl, []);
  const bridgeScript = useMemo(buildBridgeScript, []);
  const webViewRef = useRef<WebView>(null);
  const refreshTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const refreshTokenRef = useRef<string | null>(null);
  const userEmailRef = useRef<string | null>(null);
  const accessExpiryRef = useRef<number | null>(null);
  const scheduleRefreshRef = useRef<(expiresAt: number | null | undefined) => void>();

  const handleShouldStartLoad = (event: { url: string; navigationType?: string }) => {
    if (!event.url.startsWith(webAppUrl)) {
      Linking.openURL(event.url).catch(() => {
        // Best-effort open; silently ignore failures so the user stays in the app.
      });
      return false;
    }

    return true;
  };

  const clearRefreshTimer = useCallback(() => {
    if (refreshTimeoutRef.current) {
      clearTimeout(refreshTimeoutRef.current);
      refreshTimeoutRef.current = null;
    }
  }, []);

  const pushTokensToWebView = useCallback(
    (payload: AuthPayload) => {
      const script = `
        window.AglitNativeBridge && window.AglitNativeBridge.syncTokens(${JSON.stringify(payload)});
        true;
      `;
      webViewRef.current?.injectJavaScript(script);
    },
    []
  );

  const refreshAccessToken = useCallback(async () => {
    const refreshToken = refreshTokenRef.current;
    if (!refreshToken) {
      return;
    }

    try {
      const response = await fetch('https://api.aglit.ai/refresh-token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          refreshToken,
          userEmail: userEmailRef.current ?? undefined,
        }),
      });

      if (!response.ok) {
        throw new Error(\`Refresh failed with status \${response.status}\`);
      }

      const data: AuthPayload & { expiresIn?: number } = await response.json();

      if (typeof data.refreshToken === 'string' && data.refreshToken.length > 0) {
        refreshTokenRef.current = data.refreshToken;
        await SecureStore.setItemAsync(REFRESH_TOKEN_STORAGE_KEY, data.refreshToken);
      }

      let expiresAt: number | null = null;
      if (typeof data.accessTokenExpiresAt === 'number') {
        expiresAt = data.accessTokenExpiresAt;
      } else if (typeof data.accessTokenExpiresAt === 'string') {
        const parsed = Number(data.accessTokenExpiresAt);
        expiresAt = Number.isFinite(parsed) ? parsed : null;
      } else if (typeof data.expiresIn === 'number' && Number.isFinite(data.expiresIn)) {
        expiresAt = Date.now() + data.expiresIn * 1000;
      } else {
        expiresAt = Date.now() + FALLBACK_ACCESS_TOKEN_TTL_MS;
      }

      accessExpiryRef.current = clampExpiryToFallbackWindow(expiresAt);

      pushTokensToWebView({
        accessToken: data.accessToken ?? null,
        accessTokenExpiresAt: accessExpiryRef.current,
        refreshToken: refreshTokenRef.current,
        userEmail: userEmailRef.current,
      });

      scheduleRefreshRef.current?.(accessExpiryRef.current);
    } catch (error) {
      console.warn('Failed to refresh access token', error);
      refreshTimeoutRef.current = setTimeout(() => {
        void refreshAccessToken();
      }, 30_000);
    }
  }, [pushTokensToWebView]);

  const scheduleRefresh = useCallback(
    (maybeExpiresAt: number | null | undefined) => {
      clearRefreshTimer();
      const refreshToken = refreshTokenRef.current;
      if (!refreshToken) {
        return;
      }
      const expiresAt = typeof maybeExpiresAt === 'number' ? maybeExpiresAt : accessExpiryRef.current;
      if (!expiresAt || Number.isNaN(expiresAt)) {
        refreshTimeoutRef.current = setTimeout(() => {
          void refreshAccessToken();
        }, FALLBACK_ACCESS_TOKEN_TTL_MS - REFRESH_MARGIN_MS);
        return;
      }
      const delay = Math.max(5_000, expiresAt - Date.now() - REFRESH_MARGIN_MS);
      refreshTimeoutRef.current = setTimeout(() => {
        void refreshAccessToken();
      }, delay);
    },
    [clearRefreshTimer, refreshAccessToken]
  );
  scheduleRefreshRef.current = scheduleRefresh;

  const handleAuthTokens = useCallback(
    async (payload: AuthPayload | undefined) => {
      if (!payload || typeof payload !== 'object') {
        return;
      }

      if (typeof payload.userEmail === 'string' && payload.userEmail.length > 0) {
        userEmailRef.current = payload.userEmail;
      }

      if (payload.refreshToken === null) {
        await SecureStore.deleteItemAsync(REFRESH_TOKEN_STORAGE_KEY);
        refreshTokenRef.current = null;
        clearRefreshTimer();
      } else if (typeof payload.refreshToken === 'string' && payload.refreshToken.length > 0) {
        refreshTokenRef.current = payload.refreshToken;
        await SecureStore.setItemAsync(REFRESH_TOKEN_STORAGE_KEY, payload.refreshToken);
      }

      let expiresAt: number | null = null;
      if (typeof payload.accessTokenExpiresAt === 'number') {
        expiresAt = payload.accessTokenExpiresAt;
      } else if (typeof payload.accessTokenExpiresAt === 'string') {
        const parsed = Number(payload.accessTokenExpiresAt);
        if (Number.isFinite(parsed)) {
          expiresAt = parsed;
        }
      }

      accessExpiryRef.current = clampExpiryToFallbackWindow(expiresAt);
      scheduleRefresh(accessExpiryRef.current);
    },
    [clearRefreshTimer, scheduleRefresh]
  );

  const handleWebViewMessage = useCallback(
    (event: WebViewMessageEvent) => {
      try {
        const data = JSON.parse(event.nativeEvent.data);
        if (data?.type === 'authTokens') {
          void handleAuthTokens(data.payload as AuthPayload | undefined);
        }
      } catch (error) {
        console.warn('Failed to parse message from WebView', error);
      }
    },
    [handleAuthTokens]
  );

  useEffect(() => {
    const bootstrap = async () => {
      try {
        const storedRefreshToken = await SecureStore.getItemAsync(REFRESH_TOKEN_STORAGE_KEY);
        if (storedRefreshToken) {
          refreshTokenRef.current = storedRefreshToken;
          await refreshAccessToken();
        }
      } catch (error) {
        console.warn('Failed to bootstrap auth tokens', error);
      }
    };

    void bootstrap();

    return () => {
      clearRefreshTimer();
    };
  }, [clearRefreshTimer, refreshAccessToken]);

  return (
    <SafeAreaView style={styles.container}>
      <StatusBar style="auto" />
      <WebView
        ref={webViewRef}
        source={{ uri: webAppUrl }}
        originWhitelist={['*']}
        startInLoadingState
        javaScriptEnabled
        domStorageEnabled
        allowsInlineMediaPlayback
        onShouldStartLoadWithRequest={handleShouldStartLoad}
        setSupportMultipleWindows={false}
        sharedCookiesEnabled
        onMessage={handleWebViewMessage}
        injectedJavaScriptBeforeContentLoaded={bridgeScript}
        renderLoading={() => (
          <View style={styles.loader}>
            <ActivityIndicator size="large" />
          </View>
        )}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#ffffff',
  },
  loader: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
