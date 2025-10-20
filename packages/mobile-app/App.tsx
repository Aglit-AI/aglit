import { Ionicons } from '@expo/vector-icons';
import * as AuthSession from 'expo-auth-session';
import * as SecureStore from 'expo-secure-store';
import { StatusBar } from 'expo-status-bar';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Image,
  Modal,
  SafeAreaView,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View
} from 'react-native';
import { WebView } from 'react-native-webview';

const API_BASE_URL = 'https://api.aglit.ai';
const CHAT_HOST_URL = 'https://app.aglit.ai';
const GOOGLE_CLIENT_ID =
  '457287340016-sck0kldalaia2m28vpm0j1jra3m7s6iu.apps.googleusercontent.com';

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

  const handleSignIn = useCallback(async () => {
    try {
      setAuthError(null);
      setIsSigningIn(true);

      const redirectUri = AuthSession.makeRedirectUri({
        preferLocalhost: true,
        path: 'auth-callback',
      });

      const discovery = {
        authorizationEndpoint: 'https://accounts.google.com/o/oauth2/v2/auth',
      };

      const request = await AuthSession.loadAsync(
        {
          responseType: AuthSession.ResponseType.Code,
          clientId: GOOGLE_CLIENT_ID,
          redirectUri,
          scopes: ['openid', 'email', 'profile'],
          extraParams: {
            access_type: 'offline',
            prompt: 'consent',
          },
        },
        discovery
      );

      const result = await request.promptAsync(discovery, {});

      if (result.type !== 'success') {
        return;
      }

      if (result.params?.state && result.params.state !== request.state) {
        setAuthError('The login attempt expired. Please try again.');
        return;
      }

      const code = result.params?.code;
      if (!code) {
        setAuthError('No authorization code returned from Google.');
        return;
      }

      const exchangeResponse = await fetch(`${API_BASE_URL}/users/create-with-oauth`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          authorizationCode: code,
          redirectUri,
        }),
      });

      if (!exchangeResponse.ok) {
        const reason = await exchangeResponse.text();
        throw new Error(reason || 'Failed to complete OAuth exchange.');
      }

      const payload: AuthPayload = await exchangeResponse.json();
      await applyAuthPayload(payload);
      scheduleRefresh(accessExpiryRef.current);
    } catch (error) {
      console.error('Sign-in failed', error);
      setAuthError(
        error instanceof Error ? error.message : 'Unable to sign in. Please try again later.'
      );
    } finally {
      setIsSigningIn(false);
    }
  }, [applyAuthPayload, scheduleRefresh]);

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
      url: 'https://aglit.ai/#privacy',
    });
  }, []);

  const handleTermsPress = useCallback(() => {
    setInfoModal({
      title: 'Terms of Service',
      url: 'https://aglit.ai/#terms',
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
      <View style={styles.backgroundOverlay} />

      <View style={styles.container}>
        <View style={styles.header}>
          <View>
            <Text style={styles.smallCaps}>Aglit AI</Text>
            <Text style={styles.headline}>Anywhere Access</Text>
          </View>

          {accessToken ? (
            <View style={styles.headerActions}>
              <TouchableOpacity style={styles.hamburgerButton} onPress={openAgentsPanel}>
                <Ionicons name="sparkles-outline" size={20} color="#38bdf8" />
                <Text style={styles.hamburgerLabel}>Agents</Text>
              </TouchableOpacity>
              <TouchableOpacity style={styles.hamburgerButton} onPress={openChatsPanel}>
                <Ionicons name="chatbubbles-outline" size={20} color="#38bdf8" />
                <Text style={styles.hamburgerLabel}>Chats</Text>
              </TouchableOpacity>
            </View>
          ) : null}
        </View>

        <ScrollView contentContainerStyle={styles.content}>
          <View style={styles.heroCard}>
            <View style={styles.heroBadge}>
              <Image
                source={{ uri: 'https://aglit.ai/logo.png' }}
                style={styles.heroBadgeLogo}
                resizeMode="contain"
              />
              <Text style={styles.heroBadgeText}>Aglit AI</Text>
            </View>
            <Text style={styles.heroTitle}>Build once. Use anywhere.</Text>
            <Text style={styles.heroSubtitle}>
              Keep your desktop agents and conversations accessible from your phone while the Aglit
              desktop app is running.
            </Text>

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
                  <TouchableOpacity onPress={handlePrivacyPress}>
                    <Text style={styles.legalLink}>Privacy</Text>
                  </TouchableOpacity>
                  <Text style={styles.legalSeparator}>•</Text>
                  <TouchableOpacity onPress={handleTermsPress}>
                    <Text style={styles.legalLink}>Terms of Service</Text>
                  </TouchableOpacity>
                </View>
              </View>
            ) : (
              <View style={styles.unauthenticatedSection}>
                <Text style={styles.callout}>
                  Sign in with your Google account to sync tokens securely and unlock Anywhere
                  Access for your agents.
                </Text>
                <TouchableOpacity
                  style={styles.primaryButton}
                  disabled={isSigningIn}
                  onPress={handleSignIn}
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
                  <TouchableOpacity onPress={handlePrivacyPress}>
                    <Text style={styles.legalLink}>Privacy</Text>
                  </TouchableOpacity>
                  <Text style={styles.legalSeparator}>•</Text>
                  <TouchableOpacity onPress={handleTermsPress}>
                    <Text style={styles.legalLink}>Terms of Service</Text>
                  </TouchableOpacity>
                </View>
              </View>
            )}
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

                <View style={styles.navGrid}>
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

                <View style={styles.navGrid}>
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

        <View style={styles.footer}>
          <Text style={styles.footerNote}>© {new Date().getFullYear()} Aglit AI</Text>
        </View>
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
  backgroundOverlay: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: '#020617',
  },
  container: {
    flex: 1,
    paddingHorizontal: 20,
  },
  header: {
    paddingTop: 16,
    paddingBottom: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  smallCaps: {
    textTransform: 'uppercase',
    letterSpacing: 6,
    color: '#38bdf8',
    fontSize: 12,
    fontWeight: '600',
  },
  headline: {
    marginTop: 4,
    fontSize: 26,
    color: '#e2e8f0',
    fontWeight: '700',
  },
  headerActions: {
    flexDirection: 'row',
    gap: 12,
  },
  hamburgerButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingVertical: 8,
    paddingHorizontal: 14,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: 'rgba(56,189,248,0.35)',
    backgroundColor: 'rgba(15,23,42,0.6)',
  },
  hamburgerLabel: {
    color: '#e2e8f0',
    fontSize: 13,
    fontWeight: '600',
  },
  content: {
    paddingBottom: 32,
  },
  heroCard: {
    backgroundColor: 'rgba(15,23,42,0.75)',
    borderRadius: 24,
    paddingVertical: 26,
    paddingHorizontal: 22,
    borderWidth: 1,
    borderColor: 'rgba(56,189,248,0.15)',
    marginBottom: 24,
    alignItems: 'center',
    gap: 12,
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
  },
  heroBadgeText: {
    color: '#38bdf8',
    fontSize: 12,
    fontWeight: '700',
    letterSpacing: 4,
    textTransform: 'uppercase',
  },
  heroTitle: {
    fontSize: 24,
    color: '#f8fafc',
    fontWeight: '700',
    textAlign: 'center',
  },
  heroSubtitle: {
    color: '#cbd5f5',
    fontSize: 15,
    lineHeight: 22,
    textAlign: 'center',
  },
  errorText: {
    marginTop: 12,
    color: '#fca5a5',
    fontSize: 13,
  },
  unauthenticatedSection: {
    marginTop: 18,
    gap: 16,
    alignItems: 'center',
  },
  callout: {
    color: '#e2e8f0',
    fontSize: 14,
    lineHeight: 21,
    textAlign: 'center',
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
  legalSeparator: {
    color: '#64748b',
    fontSize: 12,
  },
  section: {
    marginBottom: 24,
    gap: 12,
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
  navGrid: {
    gap: 12,
  },
  navCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    paddingVertical: 14,
    paddingHorizontal: 16,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: 'rgba(56,189,248,0.12)',
    backgroundColor: 'rgba(15,23,42,0.7)',
  },
  navIcon: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: 'rgba(56,189,248,0.2)',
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
    paddingVertical: 18,
    borderTopWidth: 1,
    borderTopColor: 'rgba(56,189,248,0.12)',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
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
