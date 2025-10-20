import { Ionicons } from '@expo/vector-icons';
import * as AuthSession from 'expo-auth-session';
import * as WebBrowser from 'expo-web-browser';
import { Linking, type EmitterSubscription } from 'react-native';
import * as SecureStore from 'expo-secure-store';
import { StatusBar } from 'expo-status-bar';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Animated,
  Easing,
  Image,
  Modal,
  Platform,
  SafeAreaView,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  useWindowDimensions,
  View,
} from 'react-native';
import { WebView } from 'react-native-webview';

const API_BASE_URL = 'https://app.aglit.ai/api';
const CHAT_HOST_URL = 'https://app.aglit.ai';
const GOOGLE_CLIENT_ID =
  '457287340016-sck0kldalaia2m28vpm0j1jra3m7s6iu.apps.googleusercontent.com';
WebBrowser.maybeCompleteAuthSession();

const AGLIT_LOGO_URI = 'https://aglit.ai/logo.png';
const GOOGLE_OAUTH_PROXY_REDIRECT_URI = 'https://app.aglit.ai/oauth/callback';
const DESKTOP_REQUIREMENT_COPY =
  'Requires the Aglit desktop app to be running with an active OpenAI or Anthropic subscription.';

const REFRESH_TOKEN_STORAGE_KEY = 'aglit_refresh_token_secure';
const FALLBACK_ACCESS_TOKEN_TTL_MS = 55 * 60 * 1000; // 55 minutes
const REFRESH_MARGIN_MS = 60 * 1000; // refresh one minute before expiry

type AuthPayload = {
  accessToken?: string | null;
  accessTokenExpiresAt?: number | string | null;
  refreshToken?: string | null;
  user?: { email?: string | null };
  userEmail?: string | null;
};

type AgentSummary = {
  id: string;
  name: string;
  shortDescription?: string;
  description?: string;
  picture?: string;
  remoteUserChatEnabled?: boolean;
  remoteUserChatUrl?: string | null;
};

type ConversationSummary = {
  id: string;
  agentId: string;
  agentName: string;
  title: string;
  preview?: string;
  lastActivity: string;
  messageCount: number;
  remoteUserChatUrl?: string | null;
};

type ActiveChatTarget = {
  agentId: string;
  title: string;
  sessionId?: string;
  remoteUrl?: string | null;
};

type RedirectTargets = {
  proxy: string;
  native: string;
};

const clampExpiryToFallbackWindow = (expiresAt: number | null) => {
  if (!expiresAt || Number.isNaN(expiresAt)) {
    return null;
  }
  const maxAllowed = Date.now() + FALLBACK_ACCESS_TOKEN_TTL_MS;
  return Math.min(expiresAt, maxAllowed);
};

const formatRelativeTime = (isoString: string) => {
  const target = new Date(isoString).getTime();
  if (Number.isNaN(target)) {
    return '';
  }

  const diffMs = target - Date.now();
  const diffMinutes = Math.round(diffMs / 60_000);

  if (Math.abs(diffMinutes) < 60) {
    return `${Math.abs(diffMinutes)} minute${Math.abs(diffMinutes) === 1 ? '' : 's'} ${
      diffMinutes >= 0 ? 'from now' : 'ago'
    }`;
  }

  const diffHours = Math.round(diffMinutes / 60);
  if (Math.abs(diffHours) < 24) {
    return `${Math.abs(diffHours)} hour${Math.abs(diffHours) === 1 ? '' : 's'} ${
      diffHours >= 0 ? 'from now' : 'ago'
    }`;
  }

  const diffDays = Math.round(diffHours / 24);
  return `${Math.abs(diffDays)} day${Math.abs(diffDays) === 1 ? '' : 's'} ${
    diffDays >= 0 ? 'from now' : 'ago'
  }`;
};

const buildChatUrl = (agentId: string, sessionId?: string) => {
  const params = new URLSearchParams({ agentId });
  if (sessionId) {
    params.set('sessionId', sessionId);
  }
  return `${CHAT_HOST_URL}/chat?${params.toString()}`;
};

export default function App(): JSX.Element {
  const refreshTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const refreshTokenRef = useRef<string | null>(null);
  const accessExpiryRef = useRef<number | null>(null);
  const refreshAccessTokenRef = useRef<() => Promise<void> | void>();

  const [accessToken, setAccessToken] = useState<string | null>(null);
  const [userEmail, setUserEmail] = useState<string | null>(null);
  const [isSigningIn, setIsSigningIn] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  const [agents, setAgents] = useState<AgentSummary[]>([]);
  const [agentsLoading, setAgentsLoading] = useState(false);
  const [agentsError, setAgentsError] = useState<string | null>(null);

  const [chats, setChats] = useState<ConversationSummary[]>([]);
  const [chatsLoading, setChatsLoading] = useState(false);
  const [chatsError, setChatsError] = useState<string | null>(null);

  const [showAgentsMenu, setShowAgentsMenu] = useState(false);
  const [showChatsMenu, setShowChatsMenu] = useState(false);
  const [activeChat, setActiveChat] = useState<ActiveChatTarget | null>(null);
  const [infoModal, setInfoModal] = useState<{ title: string; url: string } | null>(null);

  const { width: windowWidth, height: windowHeight } = useWindowDimensions();

  const floatingParticles = useMemo(
    () => [
      { size: 220, x: 0.08, y: 0.05, color: 'rgba(56,189,248,0.18)', floatRange: 24 },
      { size: 140, x: 0.74, y: 0.09, color: 'rgba(59,130,246,0.2)', floatRange: 18 },
      { size: 120, x: 0.2, y: 0.45, color: 'rgba(12,74,110,0.18)', floatRange: 20 },
      { size: 180, x: 0.8, y: 0.55, color: 'rgba(14,165,233,0.17)', floatRange: 26 },
      { size: 90, x: 0.05, y: 0.75, color: 'rgba(14,116,144,0.2)', floatRange: 16 },
      { size: 110, x: 0.45, y: 0.82, color: 'rgba(56,189,248,0.15)', floatRange: 22 },
    ],
    []
  );

  const floatingAnimationsRef = useRef(
    floatingParticles.map(() => new Animated.Value(Math.random()))
  );
  const floatingAnimations = floatingAnimationsRef.current;

  const resolveRedirectTargets = useCallback((): RedirectTargets => {
    const proxyOverride =
      ((globalThis as {
        process?: { env?: Record<string, string | undefined> };
      })?.process?.env?.EXPO_PUBLIC_GOOGLE_OAUTH_PROXY_REDIRECT as string | undefined) ??
      GOOGLE_OAUTH_PROXY_REDIRECT_URI;

    if (Platform.OS === 'web') {
      const globalLocation = (globalThis as Record<string, any> | undefined)?.location;
      if (globalLocation?.origin) {
        const origin = String(globalLocation.origin).replace(/\/$/, '');
        const url = `${origin}/oauth/callback`;
        return { proxy: url, native: url };
      }
    }

    const nativeRedirect = AuthSession.makeRedirectUri({
      path: 'oauth/callback',
      queryParams: { client: 'mobile' },
    });

    return {
      proxy: proxyOverride,
      native: nativeRedirect,
    };
  }, []);

  useEffect(() => {
    // Keep the floating particles gently moving like the web gradients.
    const loops = floatingAnimations.map((animation, index) =>
      Animated.loop(
        Animated.sequence([
          Animated.timing(animation, {
            toValue: 1,
            duration: 6000 + index * 450,
            delay: index * 120,
            easing: Easing.inOut(Easing.quad),
            useNativeDriver: true,
          }),
          Animated.timing(animation, {
            toValue: 0,
            duration: 6000 + index * 450,
            easing: Easing.inOut(Easing.quad),
            useNativeDriver: true,
          }),
        ])
      )
    );

    loops.forEach(loop => loop.start());
    return () => {
      loops.forEach(loop => loop.stop());
    };
  }, [floatingAnimations]);

  const chatSource = useMemo(() => {
    if (!activeChat) {
      return null;
    }

    const headers =
      accessToken && accessToken.length > 0
        ? {
            Authorization: `Bearer ${accessToken}`,
          }
        : undefined;

    if (activeChat.remoteUrl) {
      return {
        uri: activeChat.remoteUrl,
        headers,
      };
    }

    return {
      uri: buildChatUrl(activeChat.agentId, activeChat.sessionId),
      headers,
    };
  }, [activeChat, accessToken]);

  const openBuilderChat = useCallback(
    (agentId: string, title: string) => {
      setActiveChat({
        agentId,
        title,
        remoteUrl: buildChatUrl(agentId),
      });
    },
    []
  );

  const clearRefreshTimer = useCallback(() => {
    if (refreshTimeoutRef.current) {
      clearTimeout(refreshTimeoutRef.current);
      refreshTimeoutRef.current = null;
    }
  }, []);

  const applyAuthPayload = useCallback(
    async (payload: AuthPayload) => {
      if (payload.userEmail || payload.user?.email) {
        const email = payload.userEmail ?? payload.user?.email ?? null;
        setUserEmail(email ?? null);
      }

      if (payload.refreshToken === null) {
        refreshTokenRef.current = null;
        await SecureStore.deleteItemAsync(REFRESH_TOKEN_STORAGE_KEY);
      } else if (typeof payload.refreshToken === 'string' && payload.refreshToken.length > 0) {
        refreshTokenRef.current = payload.refreshToken;
        await SecureStore.setItemAsync(REFRESH_TOKEN_STORAGE_KEY, payload.refreshToken);
      }

      let expiresAt: number | null = null;
      if (typeof payload.accessTokenExpiresAt === 'number') {
        expiresAt = payload.accessTokenExpiresAt;
      } else if (typeof payload.accessTokenExpiresAt === 'string') {
        const parsed = Number(payload.accessTokenExpiresAt);
        expiresAt = Number.isFinite(parsed) ? parsed : null;
      }

      accessExpiryRef.current = clampExpiryToFallbackWindow(expiresAt);

      if (payload.accessToken) {
        setAccessToken(payload.accessToken);
      } else if (payload.accessToken === null) {
        setAccessToken(null);
      }
    },
    []
  );

  const scheduleRefresh = useCallback(
    (maybeExpiresAt: number | null | undefined) => {
      clearRefreshTimer();
      const refreshToken = refreshTokenRef.current;
      if (!refreshToken) {
        return;
      }

      let delay = FALLBACK_ACCESS_TOKEN_TTL_MS - REFRESH_MARGIN_MS;
      const expiresAt =
        typeof maybeExpiresAt === 'number' ? maybeExpiresAt : accessExpiryRef.current ?? null;
      if (expiresAt && !Number.isNaN(expiresAt)) {
        delay = Math.max(5_000, expiresAt - Date.now() - REFRESH_MARGIN_MS);
      }

      refreshTimeoutRef.current = setTimeout(() => {
        const fn = refreshAccessTokenRef.current;
        if (fn) {
          void fn();
        }
      }, delay);
    },
    [clearRefreshTimer]
  );

  const refreshAccessToken = useCallback(async () => {
    const refreshToken = refreshTokenRef.current;
    if (!refreshToken) {
      return;
    }

    try {
      const response = await fetch(`${API_BASE_URL}/refresh-token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          refreshToken,
          userEmail: userEmail ?? undefined,
        }),
      });

      if (!response.ok) {
        throw new Error(`Refresh failed (${response.status})`);
      }

      const data: AuthPayload & { expiresIn?: number } = await response.json();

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

      await applyAuthPayload({
        ...data,
        accessTokenExpiresAt: accessExpiryRef.current,
      });
      scheduleRefresh(accessExpiryRef.current);
    } catch (error) {
      console.warn('Failed to refresh access token', error);
      refreshTimeoutRef.current = setTimeout(() => {
        const fn = refreshAccessTokenRef.current;
        if (fn) {
          void fn();
        }
      }, 30_000);
    }
  }, [applyAuthPayload, scheduleRefresh, userEmail]);

  useEffect(() => {
    refreshAccessTokenRef.current = refreshAccessToken;
  }, [refreshAccessToken]);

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

  const pendingAuthStateRef = useRef<string | null>(null);
  const authHandledRef = useRef(false);
  const linkingSubscriptionRef = useRef<EmitterSubscription | null>(null);

  const cleanupAuthFlow = useCallback(() => {
    pendingAuthStateRef.current = null;
    authHandledRef.current = false;
    if (linkingSubscriptionRef.current) {
      linkingSubscriptionRef.current.remove();
      linkingSubscriptionRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => {
      cleanupAuthFlow();
    };
  }, [cleanupAuthFlow]);

  const handleSignIn = useCallback(async () => {
    try {
      setAuthError(null);
      setIsSigningIn(true);

      const { proxy: proxyRedirectUri, native: nativeRedirectUri } = resolveRedirectTargets();
      if (__DEV__) {
        console.log('[auth] computed redirect URIs:', { proxyRedirectUri, nativeRedirectUri });
      }
      if (__DEV__) {
        console.log('[auth] Using redirect URIs:', {
          proxy: proxyRedirectUri,
          native: nativeRedirectUri,
        });
      }

      const discovery = {
        authorizationEndpoint: 'https://accounts.google.com/o/oauth2/v2/auth',
      };

      const request = await AuthSession.loadAsync(
        {
          responseType: AuthSession.ResponseType.Code,
          clientId: GOOGLE_CLIENT_ID,
          redirectUri: nativeRedirectUri,
          scopes: ['openid', 'email', 'profile'],
          extraParams: {
            access_type: 'offline',
            prompt: 'consent',
          },
        },
        discovery
      );

      const stateDelimiter = '__AGLIT_NATIVE__';
      const originalState = request.state ?? '';
      const enhancedState = `${originalState}${stateDelimiter}${encodeURIComponent(nativeRedirectUri)}`;
      request.state = enhancedState;

      cleanupAuthFlow();
      pendingAuthStateRef.current = enhancedState;
      authHandledRef.current = false;

      const finalizeWithCode = async (authorizationCode: string) => {
        try {
          const exchangeResponse = await fetch(`${API_BASE_URL}/users/create-with-oauth`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              authorizationCode,
              redirectUri: proxyRedirectUri,
            }),
          });

          if (!exchangeResponse.ok) {
            const reason = await exchangeResponse.text();
            console.error('[auth] OAuth exchange failed', exchangeResponse.status, reason);
            throw new Error(reason || 'Failed to complete OAuth exchange.');
          }

          const payload: AuthPayload = await exchangeResponse.json();
          await applyAuthPayload(payload);
          scheduleRefresh(accessExpiryRef.current);
          setAuthError(null);
        } finally {
          cleanupAuthFlow();
          setIsSigningIn(false);
        }
      };

      const handleIncomingUrl = async (incomingUrl: string) => {
        if (!incomingUrl || !pendingAuthStateRef.current || authHandledRef.current) {
          return;
        }

        let parsed: URL;
        try {
          parsed = new URL(incomingUrl);
        } catch (error) {
          return;
        }

        const returnedState = parsed.searchParams.get('state');
        if (!returnedState || returnedState !== pendingAuthStateRef.current) {
          return;
        }

        const code = parsed.searchParams.get('code');
        if (!code) {
          setAuthError('No authorization code returned from Google.');
          cleanupAuthFlow();
          return;
        }

        authHandledRef.current = true;
        WebBrowser.dismissBrowser();
        try {
          await finalizeWithCode(code);
        } catch (error) {
          console.error('Sign-in failed', error);
          setAuthError(error instanceof Error ? error.message : 'Unable to sign in. Please try again later.');
          setIsSigningIn(false);
        }
      };

      linkingSubscriptionRef.current = Linking.addEventListener('url', event =>
        void handleIncomingUrl(event.url)
      );

      const initialDeepLink = await Linking.getInitialURL();
      if (initialDeepLink) {
        await handleIncomingUrl(initialDeepLink);
      }

      const initialAuthUrl = await request.makeAuthUrlAsync(discovery);
      let proxiedAuthUrl: string;
      try {
        const url = new URL(initialAuthUrl);
        url.searchParams.set('redirect_uri', proxyRedirectUri);
        url.searchParams.set('state', enhancedState);
        proxiedAuthUrl = url.toString();
      } catch (error) {
        if (__DEV__) {
          console.warn('[auth] Failed to normalize OAuth URL, falling back to string replace', error);
        }
        proxiedAuthUrl = initialAuthUrl.replace(
          /redirect_uri=[^&]+/,
          `redirect_uri=${encodeURIComponent(proxyRedirectUri)}`
        ).replace(/state=[^&]+/, `state=${encodeURIComponent(enhancedState)}`);
      }

      if (__DEV__) {
        console.log('[auth] Using authorization URL:', proxiedAuthUrl);
      }

      const result = await request.promptAsync(discovery, { url: proxiedAuthUrl });

      if (authHandledRef.current) {
        return;
      }

      let resultUrl: string | null = null;
      if ('url' in result && typeof result.url === 'string') {
        resultUrl = result.url;
      }

      if (result.type !== 'success' && !resultUrl) {
        console.warn('[auth] OAuth flow ended without success', result.type);
        setAuthError('Sign-in was cancelled before completion.');
        cleanupAuthFlow();
        return;
      }

      let params: Record<string, string> | null = null;
      if (result.type === 'success' && result.params) {
        params = result.params as Record<string, string>;
      }
      if ((!params || Object.keys(params).length === 0) && resultUrl) {
        try {
          const parsedResultUrl = new URL(resultUrl);
          params = Object.fromEntries(parsedResultUrl.searchParams.entries());
        } catch (error) {
          console.warn('[auth] Failed to parse result URL:', resultUrl, error);
        }
      }
      if (__DEV__) {
        console.log('[auth] Received state from OAuth callback:', params?.state);
        console.log('[auth] Expected state:', request.state);
      }

      if (params?.state && params.state !== request.state) {
        setAuthError('The login attempt expired. Please try again.');
        cleanupAuthFlow();
        return;
      }

      const code = params?.code;
      if (!code) {
        setAuthError('No authorization code returned from Google.');
        cleanupAuthFlow();
        return;
      }

      authHandledRef.current = true;
      await finalizeWithCode(code);
    } catch (error) {
      console.error('Sign-in failed', error);
      setAuthError(
        error instanceof Error ? error.message : 'Unable to sign in. Please try again later.'
      );
      cleanupAuthFlow();
    } finally {
      setIsSigningIn(false);
    }
  }, [applyAuthPayload, resolveRedirectTargets, scheduleRefresh]);

  const handleSignOut = useCallback(async () => {
    refreshTokenRef.current = null;
    accessExpiryRef.current = null;
    clearRefreshTimer();
    setAccessToken(null);
    setUserEmail(null);
    setAgents([]);
    setChats([]);
    setShowAgentsMenu(false);
    setShowChatsMenu(false);
    setActiveChat(null);
    await SecureStore.deleteItemAsync(REFRESH_TOKEN_STORAGE_KEY);
  }, [clearRefreshTimer]);

  const loadAgents = useCallback(async () => {
    if (!accessToken) {
      setAgents([]);
      return;
    }

    try {
      setAgentsLoading(true);
      setAgentsError(null);

      const response = await fetch(`${API_BASE_URL}/users/me/agents`, {
        method: 'GET',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${accessToken}`,
        },
      });

      if (!response.ok) {
        if (response.status === 404) {
          setAgents([]);
          return;
        }
        throw new Error(`HTTP ${response.status}: ${response.statusText}`);
      }

      const data = await response.json();
      const list = Array.isArray(data?.agents) ? (data.agents as AgentSummary[]) : [];
      setAgents(
        list.filter(agent => agent.remoteUserChatEnabled !== false || agent.remoteUserChatUrl)
      );
    } catch (error) {
      console.error('Failed to load agents', error);
      setAgentsError(
        error instanceof Error ? error.message : 'Unable to load agents. Please try again.'
      );
      setAgents([]);
    } finally {
      setAgentsLoading(false);
    }
  }, [accessToken]);

  const loadChats = useCallback(async () => {
    if (!accessToken) {
      setChats([]);
      return;
    }

    try {
      setChatsLoading(true);
      setChatsError(null);

      const response = await fetch(`${API_BASE_URL}/users/me/chats?limit=100`, {
        method: 'GET',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${accessToken}`,
        },
      });

      if (!response.ok) {
        if (response.status === 404) {
          setChats([]);
          return;
        }
        throw new Error(`HTTP ${response.status}: ${response.statusText}`);
      }

      const data = await response.json();
      const list = Array.isArray(data?.conversations)
        ? (data.conversations as ConversationSummary[])
        : [];
      setChats(list);
    } catch (error) {
      console.error('Failed to load chats', error);
      setChatsError(
        error instanceof Error ? error.message : 'Unable to load chats. Please try again.'
      );
      setChats([]);
    } finally {
      setChatsLoading(false);
    }
  }, [accessToken]);

  const openAgentsPanel = useCallback(() => {
    setShowAgentsMenu(true);
    void loadAgents();
  }, [loadAgents]);

  const openChatsPanel = useCallback(() => {
    setShowChatsMenu(true);
    void loadChats();
  }, [loadChats]);

  useEffect(() => {
    if (accessToken) {
      void loadAgents();
      void loadChats();
    } else {
      setAgents([]);
      setChats([]);
    }
  }, [accessToken, loadAgents, loadChats]);

  const AGENT_BUILDER_ID = 'agent-builder';
  const TASK_BUILDER_ID = 'task-builder';
  const TOOL_BUILDER_ID = 'tool-builder';
  const BROWSER_TOOL_BUILDER_ID = 'browser-tool-builder';
  const CONTAINER_BUILDER_ID = 'container-builder';

  const chatShortcuts = useMemo(
    () => [
      {
        key: 'your-agents',
        title: 'Chat with Agents',
        description: 'Pick from your available remote agents and start talking instantly.',
        icon: 'people-circle-outline' as const,
        onPress: openAgentsPanel,
      },
      {
        key: 'your-chats',
        title: 'Your Chats',
        description: 'Review every conversation and continue exactly where you left off.',
        icon: 'albums-outline' as const,
        onPress: openChatsPanel,
      },
    ],
    [openAgentsPanel, openChatsPanel]
  );

  const buildShortcuts = useMemo(
    () => [
      {
        key: 'build-agents',
        title: 'Agents',
        description: 'Design new assistants with Agent Builder.',
        icon: 'people-outline' as const,
        onPress: () => openBuilderChat(AGENT_BUILDER_ID, 'Agent Builder'),
      },
      {
        key: 'build-tasks',
        title: 'Tasks',
        description: 'Schedule recurring automations using Task Builder.',
        icon: 'clipboard-outline' as const,
        onPress: () => openBuilderChat(TASK_BUILDER_ID, 'Task Builder'),
      },
      {
        key: 'build-tools',
        title: 'Tools',
        description: 'Generate browser, app, or shell tools in one shared workspace.',
        icon: 'construct-outline' as const,
        onPress: () => openBuilderChat(TOOL_BUILDER_ID, 'Tool Builder'),
      },
      {
        key: 'build-browsers',
        title: 'Browsers',
        description: 'Automate the web with Browser Tool Builder.',
        icon: 'globe-outline' as const,
        onPress: () => openBuilderChat(BROWSER_TOOL_BUILDER_ID, 'Browser Tool Builder'),
      },
      {
        key: 'build-containers',
        title: 'Containers',
        description: 'Spin up isolated environments with Container Builder.',
        icon: 'cube-outline' as const,
        onPress: () => openBuilderChat(CONTAINER_BUILDER_ID, 'Container Builder'),
      },
    ],
    [openBuilderChat]
  );

  const openAgentChat = useCallback(
    (agent: AgentSummary) => {
      setShowAgentsMenu(false);
      setActiveChat({
        agentId: agent.id,
        title: agent.name,
        remoteUrl: agent.remoteUserChatUrl ?? null,
      });
    },
    [setShowAgentsMenu]
  );

  const openConversationChat = useCallback(
    (conversation: ConversationSummary) => {
      setShowChatsMenu(false);
      setActiveChat({
        agentId: conversation.agentId,
        sessionId: conversation.id,
        title: conversation.title || conversation.agentName,
        remoteUrl: conversation.remoteUserChatUrl ?? null,
      });
    },
    [setShowChatsMenu]
  );

  const handlePrivacyPress = useCallback(() => {
    setInfoModal({
      title: 'Privacy Policy',
      url: 'https://app.aglit.ai/privacy?client=mobile',
    });
  }, []);

  const handleTermsPress = useCallback(() => {
    setInfoModal({
      title: 'Terms of Service',
      url: 'https://app.aglit.ai/terms?client=mobile',
    });
  }, []);

  const renderAgentsMenu = () => (
    <Modal visible={showAgentsMenu} transparent animationType="fade" onRequestClose={() => setShowAgentsMenu(false)}>
      <View style={styles.menuBackdrop}>
        <View style={styles.menuContainer}>
          <View style={styles.menuHeader}>
            <Text style={styles.menuTitle}>Anywhere Agents</Text>
            <TouchableOpacity
              style={styles.menuCloseButton}
              onPress={() => setShowAgentsMenu(false)}
            >
              <Ionicons name="close" size={20} color="#94a3b8" />
            </TouchableOpacity>
          </View>

          {agentsLoading ? (
            <View style={styles.menuLoader}>
              <ActivityIndicator size="small" color="#38bdf8" />
              <Text style={styles.menuLoaderLabel}>Loading agents…</Text>
            </View>
          ) : agentsError ? (
            <View style={styles.menuError}>
              <Text style={styles.menuErrorText}>{agentsError}</Text>
            </View>
          ) : agents.length === 0 ? (
            <View style={styles.menuEmpty}>
              <Text style={styles.menuEmptyTitle}>No remote agents yet</Text>
              <Text style={styles.menuEmptyBody}>
                Enable Anywhere Access for an agent on your desktop app to use it here.
              </Text>
            </View>
          ) : (
            <ScrollView contentContainerStyle={styles.menuItems}>
              {agents.map(agent => (
                <TouchableOpacity
                  key={agent.id}
                  style={styles.menuItem}
                  onPress={() => openAgentChat(agent)}
                >
                  <View style={styles.menuItemIcon}>
                    <Ionicons name="sparkles-outline" size={18} color="#38bdf8" />
                  </View>
                  <View style={styles.menuItemContent}>
                    <Text style={styles.menuItemTitle}>{agent.name}</Text>
                    <Text style={styles.menuItemSubtitle} numberOfLines={2}>
                      {agent.shortDescription || agent.description || 'Ready to help anywhere.'}
                    </Text>
                  </View>
                  <Ionicons name="chevron-forward" size={18} color="#475569" />
                </TouchableOpacity>
              ))}
            </ScrollView>
          )}
        </View>
      </View>
    </Modal>
  );

  const renderChatsMenu = () => (
    <Modal visible={showChatsMenu} transparent animationType="fade" onRequestClose={() => setShowChatsMenu(false)}>
      <View style={styles.menuBackdrop}>
        <View style={styles.menuContainer}>
          <View style={styles.menuHeader}>
            <Text style={styles.menuTitle}>Recent Chats</Text>
            <TouchableOpacity
              style={styles.menuCloseButton}
              onPress={() => setShowChatsMenu(false)}
            >
              <Ionicons name="close" size={20} color="#94a3b8" />
            </TouchableOpacity>
          </View>

          {chatsLoading ? (
            <View style={styles.menuLoader}>
              <ActivityIndicator size="small" color="#38bdf8" />
              <Text style={styles.menuLoaderLabel}>Loading chats…</Text>
            </View>
          ) : chatsError ? (
            <View style={styles.menuError}>
              <Text style={styles.menuErrorText}>{chatsError}</Text>
            </View>
          ) : chats.length === 0 ? (
            <View style={styles.menuEmpty}>
              <Text style={styles.menuEmptyTitle}>No chats yet</Text>
              <Text style={styles.menuEmptyBody}>
                Start a conversation with one of your agents and it will appear here.
              </Text>
            </View>
          ) : (
            <ScrollView contentContainerStyle={styles.menuItems}>
              {chats.map(conversation => (
                <TouchableOpacity
                  key={conversation.id}
                  style={styles.menuItem}
                  onPress={() => openConversationChat(conversation)}
                >
                  <View style={styles.menuItemIcon}>
                    <Ionicons name="chatbubble-ellipses-outline" size={18} color="#38bdf8" />
                  </View>
                  <View style={styles.menuItemContent}>
                    <Text style={styles.menuItemTitle}>
                      {conversation.title || conversation.agentName || 'Untitled chat'}
                    </Text>
                    <Text style={styles.menuItemSubtitle} numberOfLines={2}>
                      {conversation.preview || 'Continue the conversation from any device.'}
                    </Text>
                    <Text style={styles.menuItemMeta}>
                      {conversation.agentName} • {formatRelativeTime(conversation.lastActivity)}
                    </Text>
                  </View>
                  <Ionicons name="chevron-forward" size={18} color="#475569" />
                </TouchableOpacity>
              ))}
            </ScrollView>
          )}
        </View>
      </View>
    </Modal>
  );

  const renderChatModal = () => (
    <Modal visible={!!activeChat && !!chatSource} animationType="slide" onRequestClose={() => setActiveChat(null)}>
      <SafeAreaView style={styles.chatSafeArea}>
        <View style={styles.chatHeader}>
          <TouchableOpacity style={styles.chatBackButton} onPress={() => setActiveChat(null)}>
            <Ionicons name="chevron-back" size={20} color="#e2e8f0" />
            <Text style={styles.chatBackLabel}>Back</Text>
          </TouchableOpacity>
          <Text style={styles.chatTitle} numberOfLines={1}>
            {activeChat?.title || 'Remote Chat'}
          </Text>
          <View style={styles.chatHeaderSpacer} />
        </View>
        {chatSource ? (
          <WebView
            source={chatSource}
            startInLoadingState
            renderLoading={() => (
              <View style={styles.chatLoader}>
                <ActivityIndicator size="large" color="#38bdf8" />
              </View>
            )}
            style={styles.chatWebView}
            javaScriptEnabled
            domStorageEnabled
            allowsInlineMediaPlayback
            sharedCookiesEnabled
          />
        ) : (
          <View style={styles.chatLoader}>
            <ActivityIndicator size="large" color="#38bdf8" />
          </View>
        )}
      </SafeAreaView>
    </Modal>
  );

  const renderInfoModal = () => (
    <Modal visible={!!infoModal} animationType="slide" onRequestClose={() => setInfoModal(null)}>
      <SafeAreaView style={styles.chatSafeArea}>
        <View style={styles.chatHeader}>
          <TouchableOpacity style={styles.chatBackButton} onPress={() => setInfoModal(null)}>
            <Ionicons name="chevron-back" size={20} color="#e2e8f0" />
            <Text style={styles.chatBackLabel}>Back</Text>
          </TouchableOpacity>
          <Text style={styles.chatTitle} numberOfLines={1}>
            {infoModal?.title || ''}
          </Text>
          <View style={styles.chatHeaderSpacer} />
        </View>
        {infoModal ? (
          <WebView
            source={{ uri: infoModal.url }}
            startInLoadingState
            renderLoading={() => (
              <View style={styles.chatLoader}>
                <ActivityIndicator size="large" color="#38bdf8" />
              </View>
            )}
            style={styles.chatWebView}
            javaScriptEnabled
            domStorageEnabled
            allowsInlineMediaPlayback
            sharedCookiesEnabled
          />
        ) : (
          <View style={styles.chatLoader}>
            <ActivityIndicator size="large" color="#38bdf8" />
          </View>
        )}
      </SafeAreaView>
    </Modal>
  );

  return (
    <SafeAreaView style={styles.safeArea}>
      <StatusBar style="light" />
      <View style={styles.gradientBackground} />
      <View
        pointerEvents="none"
        style={[
          styles.backgroundGlow,
          {
            width: windowWidth * 0.9,
            height: windowWidth * 0.9,
            left: -windowWidth * 0.35,
            top: -windowWidth * 0.4,
          },
        ]}
      />
      <View
        pointerEvents="none"
        style={[
          styles.backgroundGlowSecondary,
          {
            width: windowWidth * 0.85,
            height: windowWidth * 0.85,
            right: -windowWidth * 0.25,
            bottom: -windowWidth * 0.3,
          },
        ]}
      />
      <View pointerEvents="none" style={styles.particlesLayer}>
        {floatingParticles.map((particle, index) => {
          const animation = floatingAnimations[index];
          const translateY = animation.interpolate({
            inputRange: [0, 1],
            outputRange: [0, particle.floatRange],
          });
          const translateX = animation.interpolate({
            inputRange: [0, 1],
            outputRange: [
              0,
              index % 2 === 0 ? particle.floatRange / 2 : -particle.floatRange / 2,
            ],
          });

          return (
            <Animated.View
              key={`particle-${index}`}
              style={[
                styles.particle,
                {
                  width: particle.size,
                  height: particle.size,
                  borderRadius: particle.size / 2,
                  backgroundColor: particle.color,
                  left: windowWidth * particle.x,
                  top: windowHeight * particle.y,
                  transform: [{ translateY }, { translateX }],
                },
              ]}
            />
          );
        })}
      </View>

      <View style={styles.container}>

        <ScrollView contentContainerStyle={[styles.content, !accessToken && styles.centeredContent]}>
          <View style={styles.heroCard}>
            <View style={styles.heroCardGradient} />
            <View style={styles.heroCardAccent} />
            <View style={styles.heroContent}>
              <View style={styles.heroBadge}>
                <Image
                  source={{ uri: AGLIT_LOGO_URI }}
                  style={styles.heroBadgeLogo}
                  resizeMode="contain"
                />
                <Text style={styles.heroBadgeText}>Aglit AI</Text>
              </View>
              <Text style={styles.heroTitle}>
                Build agents in <Text style={styles.heroTitleAccent}>minutes</Text>
                {'\n'}not months.
              </Text>
              <Text style={styles.heroSubtitle}>
                <Text style={styles.heroSubtitleAccent}>One click.</Text> Production-ready AI agents
                that follow you from desktop to mobile.
              </Text>
              <Text style={styles.requirementNote}>{DESKTOP_REQUIREMENT_COPY}</Text>

              {authError ? <Text style={styles.errorText}>{authError}</Text> : null}

              {accessToken ? (
                <View style={styles.authenticatedSection}>
                  <View style={styles.userBadge}>
                    <Ionicons name="person-circle-outline" size={24} color="#38bdf8" />
                    <View style={styles.userBadgeText}>
                      <Text style={styles.userBadgeLabel}>
                        {userEmail || 'Signed in with Google'}
                      </Text>
                      <Text style={styles.userBadgeCaption}>
                        Tokens refresh automatically while you stay signed in.
                      </Text>
                    </View>
                  </View>

                  <TouchableOpacity style={styles.signOutButton} onPress={handleSignOut}>
                    <Ionicons name="log-out-outline" size={18} color="#f87171" />
                    <Text style={styles.signOutLabel}>Sign out</Text>
                  </TouchableOpacity>

                  <View style={styles.legalRow}>
                    <TouchableOpacity onPress={handleTermsPress}>
                      <Text style={styles.legalLink}>Terms of Service</Text>
                    </TouchableOpacity>
                    <Text style={styles.legalSeparator}>•</Text>
                    <TouchableOpacity onPress={handlePrivacyPress}>
                      <Text style={styles.legalLink}>Privacy</Text>
                    </TouchableOpacity>
                  </View>
                  <View style={styles.footerCopyrightContainer}>
                    <Text style={styles.footerCopyright}>© {new Date().getFullYear()} Aglit AI</Text>
                  </View>
                </View>
              ) : (
                <View style={styles.unauthenticatedSection}>
                  <TouchableOpacity
                    style={[styles.primaryButton, isSigningIn && styles.primaryButtonDisabled]}
                    disabled={isSigningIn}
                    onPress={handleSignIn}
                    activeOpacity={0.85}
                  >
                    {isSigningIn ? (
                      <ActivityIndicator color="#0f172a" />
                    ) : (
                      <>
                        <Ionicons name="logo-google" size={18} color="#0f172a" />
                        <Text style={styles.primaryButtonLabel}>Sign in with Google</Text>
                      </>
                    )}
                  </TouchableOpacity>

                  <View style={styles.legalRow}>
                    <TouchableOpacity onPress={handleTermsPress}>
                      <Text style={styles.legalLink}>Terms of Service</Text>
                    </TouchableOpacity>
                    <Text style={styles.legalSeparator}>•</Text>
                    <TouchableOpacity onPress={handlePrivacyPress}>
                      <Text style={styles.legalLink}>Privacy</Text>
                    </TouchableOpacity>
                  </View>
                  <View style={styles.footerCopyrightContainer}>
                    <Text style={styles.footerCopyright}>© {new Date().getFullYear()} Aglit AI</Text>
                  </View>
                </View>
              )}
            </View>
          </View>

          {accessToken ? (
            <>
              <View style={styles.section}>
                <View style={styles.sectionHeader}>
                  <Ionicons name="chatbubbles-outline" size={18} color="#38bdf8" />
                  <View>
                    <Text style={styles.sectionTitle}>Your Chats</Text>
                    <Text style={styles.sectionSubtitle}>
                      Manage and resume conversations from anywhere.
                    </Text>
                  </View>
                </View>

                <View style={styles.sectionSurface}>
                  {chatShortcuts.map(item => (
                    <TouchableOpacity
                      key={item.key}
                      style={styles.navCard}
                      onPress={item.onPress}
                    >
                      <View style={styles.navIcon}>
                        <Ionicons name={item.icon} size={18} color="#38bdf8" />
                      </View>
                      <View style={styles.navContent}>
                        <Text style={styles.navTitle}>{item.title}</Text>
                        <Text style={styles.navDescription}>{item.description}</Text>
                      </View>
                      <Ionicons name="chevron-forward" size={18} color="#475569" />
                    </TouchableOpacity>
                  ))}
                </View>
              </View>

              <View style={styles.section}>
                <View style={styles.sectionHeader}>
                  <Ionicons name="construct-outline" size={18} color="#38bdf8" />
                  <View>
                    <Text style={styles.sectionTitle}>Build</Text>
                    <Text style={styles.sectionSubtitle}>
                      Launch dedicated builders for agents, tasks, tools, browsers, and containers.
                    </Text>
                  </View>
                </View>

                <View style={styles.sectionSurface}>
                  {buildShortcuts.map(item => (
                    <TouchableOpacity
                      key={item.key}
                      style={styles.navCard}
                      onPress={item.onPress}
                    >
                      <View style={styles.navIcon}>
                        <Ionicons name={item.icon} size={18} color="#38bdf8" />
                      </View>
                      <View style={styles.navContent}>
                        <Text style={styles.navTitle}>{item.title}</Text>
                        <Text style={styles.navDescription}>{item.description}</Text>
                      </View>
                      <Ionicons name="chevron-forward" size={18} color="#475569" />
                    </TouchableOpacity>
                  ))}
                </View>
              </View>
            </>
          ) : null}
        </ScrollView>

      </View>

      {renderAgentsMenu()}
      {renderChatsMenu()}
      {renderChatModal()}
      {renderInfoModal()}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: '#020617',
  },
  gradientBackground: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: '#020617',
  },
  container: {
    flex: 1,
    paddingHorizontal: 20,
    paddingBottom: 16,
  },
  backgroundGlow: {
    position: 'absolute',
    borderRadius: 600,
    backgroundColor: 'rgba(59,130,246,0.18)',
    transform: [{ rotate: '18deg' }],
  },
  backgroundGlowSecondary: {
    position: 'absolute',
    borderRadius: 600,
    backgroundColor: 'rgba(14,116,144,0.2)',
    transform: [{ rotate: '-12deg' }],
  },
  particlesLayer: {
    ...StyleSheet.absoluteFillObject,
    pointerEvents: 'none',
  },
  particle: {
    position: 'absolute',
    opacity: 0.65,
    shadowColor: '#38bdf8',
    shadowOpacity: 0.4,
    shadowRadius: 30,
    shadowOffset: { width: 0, height: 0 },
  },
  content: {
    paddingTop: 24,
    paddingBottom: 48,
    gap: 28,
  },
  centeredContent: {
    flexGrow: 1,
    justifyContent: 'center',
  },
  heroCard: {
    position: 'relative',
    borderRadius: 28,
    paddingVertical: 32,
    paddingHorizontal: 24,
    borderWidth: 1,
    borderColor: 'rgba(56,189,248,0.22)',
    marginBottom: 12,
    backgroundColor: 'rgba(10,25,47,0.85)',
    overflow: 'hidden',
    shadowColor: '#1d4ed8',
    shadowOpacity: 0.28,
    shadowRadius: 32,
    shadowOffset: { width: 0, height: 24 },
    elevation: 8,
  },
  heroCardGradient: {
    ...StyleSheet.absoluteFillObject,
    borderRadius: 28,
    backgroundColor: 'rgba(2,6,23,0.92)',
    opacity: 0.96,
  },
  heroCardAccent: {
    ...StyleSheet.absoluteFillObject,
    borderRadius: 28,
    backgroundColor: 'rgba(37,99,235,0.18)',
    transform: [{ rotate: '-4deg' }],
    opacity: 0.75,
  },
  heroContent: {
    alignItems: 'center',
    gap: 14,
  },
  heroBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: 'rgba(56,189,248,0.25)',
    backgroundColor: 'rgba(15,23,42,0.65)',
    paddingVertical: 8,
    paddingHorizontal: 18,
  },
  heroBadgeLogo: {
    width: 22,
    height: 22,
    tintColor: '#f8fafc',
    opacity: 0.92,
  },
  heroBadgeText: {
    color: '#38bdf8',
    fontSize: 12,
    fontWeight: '700',
    letterSpacing: 4,
    textTransform: 'uppercase',
  },
  heroTitle: {
    fontSize: 28,
    color: '#f8fafc',
    fontWeight: '800',
    textAlign: 'center',
    lineHeight: 34,
  },
  heroTitleAccent: {
    color: '#38bdf8',
  },
  heroSubtitle: {
    color: '#cbd5f5',
    fontSize: 15,
    lineHeight: 22,
    textAlign: 'center',
    maxWidth: 320,
  },
  heroSubtitleAccent: {
    color: '#7dd3fc',
    fontWeight: '700',
  },
  requirementNote: {
    color: '#94a3b8',
    fontSize: 12,
    lineHeight: 18,
    textAlign: 'center',
    maxWidth: 320,
  },
  errorText: {
    marginTop: 12,
    color: '#fca5a5',
    fontSize: 13,
  },
  unauthenticatedSection: {
    marginTop: 0,
    gap: 20,
    alignItems: 'center',
    justifyContent: 'center',
    alignSelf: 'stretch',
    flexGrow: 1,
  },
  callout: {
    color: '#e2e8f0',
    fontSize: 14,
    lineHeight: 21,
    textAlign: 'center',
    maxWidth: 320,
  },
  primaryButton: {
    marginTop: 4,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
    backgroundColor: '#38bdf8',
    borderRadius: 16,
    paddingVertical: 14,
    paddingHorizontal: 18,
    alignSelf: 'stretch',
    shadowColor: '#38bdf8',
    shadowOpacity: 0.35,
    shadowRadius: 18,
    shadowOffset: { width: 0, height: 12 },
    elevation: 6,
  },
  primaryButtonDisabled: {
    opacity: 0.7,
  },
  primaryButtonLabel: {
    color: '#0f172a',
    fontWeight: '700',
    fontSize: 15,
  },
  authenticatedSection: {
    marginTop: 18,
    gap: 14,
  },
  userBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    padding: 14,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: 'rgba(56,189,248,0.2)',
    backgroundColor: 'rgba(15,23,42,0.6)',
  },
  userBadgeText: {
    flex: 1,
  },
  userBadgeLabel: {
    color: '#e2e8f0',
    fontWeight: '600',
    fontSize: 15,
  },
  userBadgeCaption: {
    marginTop: 2,
    color: '#94a3b8',
    fontSize: 12,
  },
  signOutButton: {
    alignSelf: 'flex-start',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingVertical: 10,
    paddingHorizontal: 14,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: 'rgba(248,113,113,0.3)',
  },
  signOutLabel: {
    color: '#fca5a5',
    fontWeight: '600',
    fontSize: 13,
  },
  legalRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  legalLink: {
    color: '#7dd3fc',
    fontSize: 12,
    fontWeight: '600',
  },
  footerCopyrightContainer: {
    marginTop: 12,
    alignItems: 'center',
  },
  footerCopyright: {
    color: '#f8fafc',
    fontSize: 11,
    textAlign: 'center',
  },
  legalSeparator: {
    color: '#f8fafc',
    fontSize: 12,
  },
  section: {
    marginBottom: 28,
    gap: 14,
  },
  sectionSurface: {
    gap: 12,
    padding: 14,
    borderRadius: 22,
    borderWidth: 1,
    borderColor: 'rgba(56,189,248,0.18)',
    backgroundColor: 'rgba(5,16,32,0.82)',
    shadowColor: '#0ea5e9',
    shadowOpacity: 0.16,
    shadowRadius: 24,
    shadowOffset: { width: 0, height: 18 },
    elevation: 6,
  },
  sectionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  sectionTitle: {
    color: '#f8fafc',
    fontSize: 16,
    fontWeight: '700',
  },
  sectionSubtitle: {
    color: '#94a3b8',
    fontSize: 12,
    maxWidth: 300,
  },
  navCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 16,
    paddingVertical: 16,
    paddingHorizontal: 18,
    borderRadius: 20,
    borderWidth: 1,
    borderColor: 'rgba(56,189,248,0.16)',
    backgroundColor: 'rgba(3,13,27,0.9)',
    shadowColor: '#0ea5e9',
    shadowOpacity: 0.12,
    shadowRadius: 16,
    shadowOffset: { width: 0, height: 12 },
    elevation: 4,
  },
  navIcon: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: 'rgba(37,99,235,0.25)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  navContent: {
    flex: 1,
    gap: 2,
  },
  navTitle: {
    color: '#f8fafc',
    fontSize: 14,
    fontWeight: '600',
  },
  navDescription: {
    color: '#94a3b8',
    fontSize: 12,
    lineHeight: 18,
  },
  footer: {
    marginTop: 12,
    paddingVertical: 18,
    paddingHorizontal: 18,
    borderTopWidth: 1,
    borderTopColor: 'rgba(56,189,248,0.12)',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(4,12,24,0.8)',
    borderRadius: 20,
  },
  footerNote: {
    color: '#64748b',
    fontSize: 12,
  },
  menuBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(2,6,23,0.85)',
    justifyContent: 'flex-end',
    padding: 20,
  },
  menuContainer: {
    backgroundColor: 'rgba(15,23,42,0.95)',
    borderRadius: 24,
    borderWidth: 1,
    borderColor: 'rgba(56,189,248,0.15)',
    maxHeight: '80%',
    paddingBottom: 12,
  },
  menuHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 20,
    paddingTop: 18,
    paddingBottom: 12,
  },
  menuTitle: {
    fontSize: 18,
    fontWeight: '700',
    color: '#e2e8f0',
  },
  menuCloseButton: {
    width: 32,
    height: 32,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: 'rgba(148,163,184,0.3)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  menuLoader: {
    alignItems: 'center',
    gap: 12,
    paddingVertical: 28,
  },
  menuLoaderLabel: {
    color: '#94a3b8',
    fontSize: 13,
  },
  menuError: {
    paddingHorizontal: 20,
    paddingVertical: 18,
  },
  menuErrorText: {
    color: '#fda4af',
    fontSize: 13,
  },
  menuEmpty: {
    paddingHorizontal: 20,
    paddingVertical: 26,
    gap: 6,
  },
  menuEmptyTitle: {
    color: '#e2e8f0',
    fontSize: 16,
    fontWeight: '600',
  },
  menuEmptyBody: {
    color: '#94a3b8',
    fontSize: 13,
    lineHeight: 20,
  },
  menuItems: {
    paddingHorizontal: 10,
    paddingBottom: 12,
    gap: 8,
  },
  menuItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 14,
    paddingHorizontal: 12,
    borderRadius: 16,
    backgroundColor: 'rgba(15,23,42,0.75)',
    borderWidth: 1,
    borderColor: 'rgba(56,189,248,0.12)',
  },
  menuItemIcon: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: 'rgba(56,189,248,0.2)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  menuItemContent: {
    flex: 1,
  },
  menuItemTitle: {
    color: '#f8fafc',
    fontWeight: '600',
    fontSize: 14,
  },
  menuItemSubtitle: {
    marginTop: 2,
    color: '#94a3b8',
    fontSize: 12,
  },
  menuItemMeta: {
    marginTop: 4,
    color: '#64748b',
    fontSize: 11,
  },
  chatSafeArea: {
    flex: 1,
    backgroundColor: '#020617',
  },
  chatHeader: {
    paddingHorizontal: 16,
    paddingVertical: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderBottomWidth: 1,
    borderBottomColor: 'rgba(56,189,248,0.15)',
  },
  chatBackButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  chatBackLabel: {
    color: '#e2e8f0',
    fontSize: 14,
  },
  chatTitle: {
    flex: 1,
    textAlign: 'center',
    color: '#f8fafc',
    fontWeight: '600',
    fontSize: 15,
    paddingHorizontal: 16,
  },
  chatHeaderSpacer: {
    width: 60,
  },
  chatLoader: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#020617',
  },
  chatWebView: {
    flex: 1,
    backgroundColor: '#020617',
  },
});
