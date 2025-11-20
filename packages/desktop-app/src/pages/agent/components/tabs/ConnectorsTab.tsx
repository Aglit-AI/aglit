import { getAssetPath } from '@/utils/assets';

import { useCallback, useEffect, useMemo, useState } from 'react';

import { AgentConfig, Provider } from '@aglit-ai/types';
import { Server, Sparkles, Terminal } from 'lucide-react';

import { DetailSectionCard } from '../../../../components/DetailSectionCard';
import { GradientButton } from '../../../../components/GradientButton';
import api from '../../../../hooks/api';
import { type RemoteAccessResult, useDomainSetup } from '../../../../hooks/useDomainSetup';
import { useUserContext } from '../../../../hooks/useUser';
import { useAgentStatusStore } from '../../../../stores/agentStatusStore';
import { useAgentStore } from '../../../../stores/agentStore';
import { useThemeStore } from '../../../../stores/themeStore';
import { copyToClipboard, truncateUrl } from '../../../../utils/urlUtils';
import { MCPEndpointSection } from '../shared/MCPEndpointSection';
import { McpConfigManager } from '../shared/McpConfigManager';

type ConnectorProvider =
  | 'claude-code'
  | 'claude-desktop'
  | 'claude-web'
  | 'mcp'
  | 'stdio'
  | 'chatgpt'
  | 'codex'
  | 'gemini-code'
  | 'gemini-web'
  | 'qwen-code';

interface ConnectorsTabProps {
  item: AgentConfig;
  onLaunchAgent: (agentId: string, message?: string) => void;
}

interface InstallationInfoResponse {
  success: boolean;
  installation?: {
    appInstallationPath?: string | null;
    mcpStandalonePath?: string | null;
    mcpStandaloneRelativePath?: string | null;
    nodeExecutablePath?: string | null;
    claudeCliPath?: string | null;
    codexCliPath?: string | null;
    geminiCliPath?: string | null;
    qwenCliPath?: string | null;
    environment?: Record<string, string | null>;
  };
}

interface TerminalPreviewProps {
  commands: string[];
  loading: boolean;
  emptyMessage: string;
}

const TerminalPreview = ({ commands, loading, emptyMessage }: TerminalPreviewProps) => {
  const content = useMemo(() => {
    if (!commands.length) {
      return '';
    }
    return commands.map(cmd => `$ ${cmd}`).join('\n');
  }, [commands]);

  if (!commands.length) {
    return (
      <div className="rounded-xl border border-slate-700/70 bg-slate-950/80 px-3 py-3 text-xs text-slate-300">
        {loading ? 'Resolving CLI paths…' : emptyMessage}
      </div>
    );
  }

  return (
    <div className="rounded-xl border border-slate-700/70 bg-slate-950/80 px-3 py-3 font-mono text-xs text-slate-100 whitespace-pre-wrap break-words">
      {content}
    </div>
  );
};

export function ConnectorsTab({ item: agent, onLaunchAgent }: ConnectorsTabProps) {
  // Provider state
  const [activeProvider, setActiveProvider] = useState<ConnectorProvider>('mcp');

  // Provider config states
  type ConfigStatus = 'idle' | 'configuring' | 'success' | 'error';

  // Types for providers that support terminal launching
  type CLILaunchProvider = 'claude-code' | 'codex' | 'gemini-code' | 'qwen-code';

  const [claudeWebConfigStatus, setClaudeWebConfigStatus] = useState<ConfigStatus>('idle');
  const [claudeDesktopConfigStatus, setClaudeDesktopConfigStatus] = useState<ConfigStatus>('idle');
  const [claudeCodeConfigStatus, setClaudeCodeConfigStatus] = useState<ConfigStatus>('idle');
  const [chatgptConfigStatus, setChatgptConfigStatus] = useState<ConfigStatus>('idle');
  const [codexConfigStatus, setCodexConfigStatus] = useState<ConfigStatus>('idle');
  const [geminiCodeConfigStatus, setGeminiCodeConfigStatus] = useState<ConfigStatus>('idle');
  const [qwenCodeConfigStatus, setQwenCodeConfigStatus] = useState<ConfigStatus>('idle');
  const [localInstructions, setLocalInstructions] = useState<string>('');

  const [mcpStandalonePath, setMcpStandalonePath] = useState<string | null>(null);
  const [appInstallationPath, setAppInstallationPath] = useState<string | null>(null);
  const [nodeExecutablePath, setNodeExecutablePath] = useState<string | null>(null);
  const [claudeCliPath, setClaudeCliPath] = useState<string | null>(null);
  const [codexCliPath, setCodexCliPath] = useState<string | null>(null);
  const [geminiCliPath, setGeminiCliPath] = useState<string | null>(null);
  const [qwenCliPath, setQwenCliPath] = useState<string | null>(null);
  const [installationInfoLoading, setInstallationInfoLoading] = useState(true);

  // Remote access state
  const [remoteAccessResult, setRemoteAccessResult] = useState<RemoteAccessResult | null>(null);
  const [pollingTempUrl, setPollingTempUrl] = useState(false);

  // Get user subscription info
  const {
    subscription,
    isLoading: isLoadingSubscription,
    syncSubscriptionStatus,
  } = useUserContext();

  // Get theme
  const { theme } = useThemeStore();

  // Get agent status from store
  const agentStatus = useAgentStatusStore(state =>
    agent?.id ? state.getAgentStatus(agent.id) : null
  );
  const { isOnline, lastHeartbeat, remoteMcpEnabled, remotePublicChatDomain, tunnelUrl } =
    agentStatus || {
      isOnline: false,
      lastHeartbeat: null,
      remoteMcpEnabled: false,
      remotePublicChatDomain: null,
      tunnelUrl: null,
    };

  const { setAgentRemoteAccess, refreshAgents } = useAgentStore();
  const {
    setupRemoteAccess,
    unpublishRemoteAccess,
    reset: resetDomainSetup,
    status: domainStatus,
    progress,
    statusMessage,
    error,
  } = useDomainSetup(agent?.id);

  // Provider enable handlers
  const handleEnableForClaudeWeb = useCallback(async () => {
    setClaudeWebConfigStatus('configuring');
    try {
      const response = await api.call<{ success: boolean }>({
        method: 'POST',
        path: `/agents/${agent.id}/configure-claude`,
      });

      if (response.success) {
        setClaudeWebConfigStatus('success');
      } else {
        setClaudeWebConfigStatus('error');
      }
    } catch (error) {
      console.error('Failed to configure Claude Web/Mobile:', error);
      setClaudeWebConfigStatus('error');
    }
  }, [agent.id]);

  const handleEnableForClaudeDesktop = useCallback(async () => {
    setClaudeDesktopConfigStatus('configuring');
    try {
      const response = await api.call<{ success: boolean }>({
        method: 'POST',
        path: `/agents/${agent.id}/configure-claude`,
        body: { autoRestart: true },
      });

      if (response?.success !== false) {
        setClaudeDesktopConfigStatus('success');
      } else {
        console.error('❌ [IntegrationsTab] Claude Desktop config failed:', response);
        setClaudeDesktopConfigStatus('error');
      }
    } catch (error) {
      console.error('❌ [IntegrationsTab] Failed to configure Claude Desktop:', error);
      setClaudeDesktopConfigStatus('error');
    }
  }, [agent.id]);

  const launchConnectorTerminal = useCallback(
    async (provider: 'claude-code' | 'codex' | 'gemini-code' | 'qwen-code') => {
      let setStatus;
      switch (provider) {
        case 'claude-code':
          setStatus = setClaudeCodeConfigStatus;
          break;
        case 'codex':
          setStatus = setCodexConfigStatus;
          break;
        case 'gemini-code':
          setStatus = setGeminiCodeConfigStatus;
          break;
        case 'qwen-code':
          setStatus = setQwenCodeConfigStatus;
          break;
        default:
          setStatus = setClaudeCodeConfigStatus; // fallback
          break;
      }
      setStatus('configuring');
      try {
        const response = await api.call<{ success: boolean; error?: string }>({
          method: 'POST',
          path: '/system/connectors/:providerId/launch-terminal',
          params: { providerId: provider },
          body: { agentId: agent.id, agentName: agent.name ?? agent.id },
        });

        if (response?.success) {
          setStatus('success');
        } else {
          console.error('Failed to open connector terminal:', response?.error);
          setStatus('error');
        }
      } catch (error) {
        console.error('Failed to open connector terminal:', error);
        setStatus('error');
      }
    },
    [agent.id, agent.name]
  );

  const handleEnableForClaudeCode = useCallback(() => {
    void launchConnectorTerminal('claude-code');
  }, [launchConnectorTerminal]);

  const handleEnableForChatGPT = useCallback(async () => {
    setChatgptConfigStatus('configuring');
    try {
      const response = await api.call<{ success: boolean; instructions?: string }>({
        method: 'POST',
        path: `/agents/${agent.id}/configure-chatgpt`,
      });

      if (response.success && response.instructions) {
        setLocalInstructions(response.instructions);
        setChatgptConfigStatus('success');
      } else {
        setChatgptConfigStatus('error');
      }
    } catch (error) {
      console.error('Failed to generate ChatGPT instructions:', error);
      setChatgptConfigStatus('error');
    }
  }, [agent.id]);

  const handleEnableForCodex = useCallback(() => {
    void launchConnectorTerminal('codex');
  }, [launchConnectorTerminal]);

  const handleEnableForGeminiCode = useCallback(() => {
    void launchConnectorTerminal('gemini-code');
  }, [launchConnectorTerminal]);

  const handleEnableForQwenCode = useCallback(() => {
    void launchConnectorTerminal('qwen-code');
  }, [launchConnectorTerminal]);

  useEffect(() => {
    let cancelled = false;

    const fetchInstallationInfo = async () => {
      setInstallationInfoLoading(true);
      try {
        const response = await api.call<InstallationInfoResponse>({
          method: 'GET',
          path: '/system/installation-info',
        });

        if (cancelled) {
          return;
        }

        if (response?.success && response.installation) {
          setMcpStandalonePath(response.installation.mcpStandalonePath ?? null);
          setAppInstallationPath(response.installation.appInstallationPath ?? null);
          setNodeExecutablePath(response.installation.nodeExecutablePath ?? null);
          setClaudeCliPath(response.installation.claudeCliPath ?? null);
          setCodexCliPath(response.installation.codexCliPath ?? null);
          setGeminiCliPath(response.installation.geminiCliPath ?? null);
          setQwenCliPath(response.installation.qwenCliPath ?? null);
        } else {
          setMcpStandalonePath(null);
          setAppInstallationPath(null);
          setNodeExecutablePath(null);
          setClaudeCliPath(null);
          setCodexCliPath(null);
          setGeminiCliPath(null);
          setQwenCliPath(null);
        }
      } catch (error) {
        if (!cancelled) {
          console.error(
            '❌ [ConnectorsTab] Failed to fetch installation info for stdio configuration:',
            error
          );
          setMcpStandalonePath(null);
          setAppInstallationPath(null);
          setNodeExecutablePath(null);
          setClaudeCliPath(null);
          setCodexCliPath(null);
          setGeminiCliPath(null);
          setQwenCliPath(null);
        }
      } finally {
        if (!cancelled) {
          setInstallationInfoLoading(false);
        }
      }
    };

    fetchInstallationInfo();

    return () => {
      cancelled = true;
    };
  }, []);

  // Remote access handlers
  const pollForTempUrl = useCallback(
    async (agentId: string) => {
      if (pollingTempUrl) return;

      setPollingTempUrl(true);
      console.log(`🔄 [IntegrationsTab] Starting polling for temp URL for agent: ${agentId}`);

      const maxAttempts = 12;
      let attempts = 0;

      const poll = async (): Promise<void> => {
        if (attempts >= maxAttempts) {
          console.log(`⏰ [IntegrationsTab] Polling timeout for agent: ${agentId}`);
          setPollingTempUrl(false);
          return;
        }

        attempts++;

        try {
          const response = await api.call<{
            success: boolean;
            tunnelUrl: string | null;
            isActive: boolean;
            tunnelStatus: string | null;
            message: string;
          }>({
            method: 'GET',
            path: `/remote-access/agent/${agentId}/temp-url`,
          });

          if (response.success && response.tunnelUrl) {
            console.log(`✅ [IntegrationsTab] Got temp URL for ${agentId}: ${response.tunnelUrl}`);
            if (agentId) {
              useAgentStatusStore.getState().refreshAgent(agentId);
            }
            setPollingTempUrl(false);
            if (agent) {
              setAgentRemoteAccess(agent.id, true, undefined, undefined);
            }
            return;
          }

          console.log(
            `⏳ [IntegrationsTab] Still waiting for temp URL... attempt ${attempts}/${maxAttempts}`
          );
          setTimeout(poll, 5000);
        } catch (error) {
          console.error(`❌ [IntegrationsTab] Error polling for temp URL:`, error);
          setTimeout(poll, 5000);
        }
      };

      poll();
    },
    [pollingTempUrl, agent, setAgentRemoteAccess]
  );

  useEffect(() => {
    // Sync subscription status when component mounts
    syncSubscriptionStatus().catch(error => {
      console.warn('Failed to sync subscription on integrations tab:', error);
    });

    // Force refresh agent status to get latest published state
    if (agent?.id) {
      useAgentStatusStore.getState().refreshAgent(agent.id);
    }
  }, [agent?.id, syncSubscriptionStatus]);

  useEffect(() => {
    if (domainStatus === 'idle') return;

    if (domainStatus === 'success') {
      if (agent?.id) {
        useAgentStatusStore.getState().refreshAgent(agent.id);
      }
      const timer = setTimeout(() => {
        if (!subscription.tier || subscription.tier === 'free') {
          if (agent?.id) {
            useAgentStatusStore.getState().refreshAgent(agent.id);
          }
          pollForTempUrl(agent.id);
        } else {
          if (remoteAccessResult && agent) {
            setAgentRemoteAccess(
              agent.id,
              true,
              remoteAccessResult.domain,
              remoteAccessResult.publicKey
            );
          }
        }
      }, 1000);

      return () => {
        clearTimeout(timer);
      };
    }
  }, [
    domainStatus,
    remoteAccessResult,
    agent,
    setAgentRemoteAccess,
    subscription.tier,
    pollForTempUrl,
  ]);

  const handleEnableRemote = useCallback(async () => {
    if (!agent?.id || domainStatus === 'running') return;

    try {
      // Set up remote MCP (domain + enables remoteMcpEnabled)
      const result = await setupRemoteAccess('mcp');
      if (result) {
        setRemoteAccessResult(result);
      }

      await refreshAgents();
      await useAgentStatusStore.getState().refreshAgent(agent.id);
    } catch (error) {
      console.error('Failed to enable MCP:', error);
    }
  }, [agent?.id, domainStatus, setupRemoteAccess, refreshAgents]);

  const handleDisable = useCallback(async () => {
    if (!agent?.id) return;

    try {
      // Just disable MCP - keep the domain if chat is still enabled
      await api.call({
        method: 'PUT',
        path: `/agents/${agent.id}`,
        body: { remoteMcpEnabled: false },
      });

      await refreshAgents();
      await useAgentStatusStore.getState().refreshAgent(agent.id);
    } catch (error) {
      console.error('Failed to disable MCP:', error);
    }
  }, [agent?.id, refreshAgents]);

  const getProviderIcon = (provider: ConnectorProvider) => {
    switch (provider) {
      case 'claude-web':
      case 'claude-desktop':
      case 'claude-code':
        return (
          <img
            src={getAssetPath('claude.png')}
            alt={getProviderLabel(provider)}
            className="w-5 h-5 rounded"
          />
        );
      case 'chatgpt':
      case 'codex':
        return (
          <img
            src={getAssetPath('chat-gpt.png')}
            alt={getProviderLabel(provider)}
            className="w-5 h-5 rounded"
          />
        );
      case 'gemini-code':
      case 'gemini-web':
        return (
          <img
            src={getAssetPath('google.png')}
            alt={getProviderLabel(provider)}
            className="w-5 h-5 rounded"
          />
        );
      case 'qwen-code':
        return (
          <img
            src={getAssetPath('qwen.png')}
            alt={getProviderLabel(provider)}
            className="w-5 h-5 rounded"
          />
        );
      case 'mcp':
        return (
          <Server className="w-5 h-5 text-neutral-500 dark:text-neutral-300" aria-hidden="true" />
        );
      case 'stdio':
        return (
          <Terminal className="w-5 h-5 text-neutral-500 dark:text-neutral-300" aria-hidden="true" />
        );
    }
  };

  const getProviderLabel = (provider: ConnectorProvider) => {
    switch (provider) {
      case 'claude-web':
        return 'Claude Web';
      case 'claude-desktop':
        return 'Claude Desktop';
      case 'claude-code':
        return 'Claude Code';
      case 'chatgpt':
        return 'ChatGPT';
      case 'codex':
        return 'Codex';
      case 'gemini-code':
        return 'Gemini Code';
      case 'gemini-web':
        return 'Gemini Web';
      case 'qwen-code':
        return 'Qwen Code';
      case 'mcp':
        return 'MCP URL';
      case 'stdio':
        return 'MCP StdIO';
    }
  };

  const getProviderStatus = (provider: ConnectorProvider) => {
    switch (provider) {
      case 'claude-web':
        return claudeWebConfigStatus;
      case 'claude-desktop':
        return claudeDesktopConfigStatus;
      case 'claude-code':
        return claudeCodeConfigStatus;
      case 'chatgpt':
        return chatgptConfigStatus;
      case 'codex':
        return codexConfigStatus;
      case 'gemini-code':
        return geminiCodeConfigStatus;
      case 'qwen-code':
        return qwenCodeConfigStatus;
      case 'mcp':
      case 'stdio':
        return 'idle';
    }
  };

  const getProviderHandler = (provider: ConnectorProvider) => {
    switch (provider) {
      case 'claude-web':
        return handleEnableForClaudeWeb;
      case 'claude-desktop':
        return handleEnableForClaudeDesktop;
      case 'claude-code':
        return handleEnableForClaudeCode;
      case 'chatgpt':
        return handleEnableForChatGPT;
      case 'codex':
        return handleEnableForCodex;
      case 'gemini-code':
        return handleEnableForGeminiCode;
      case 'qwen-code':
        return handleEnableForQwenCode;
      case 'mcp':
      case 'stdio':
        return undefined;
    }
  };

  const allProviders: ConnectorProvider[] = [
    'mcp',
    'stdio',
    'claude-code',
    'claude-desktop',
    'claude-web',
    'codex',
    'chatgpt',
    'gemini-code',
    'qwen-code',
  ];

  const remoteEndpointUrl = useMemo(() => {
    const preferredDomain = remotePublicChatDomain || remoteAccessResult?.domain;

    if (subscription.tier !== 'free' && preferredDomain) {
      return `https://${preferredDomain}`;
    }
    if (tunnelUrl) {
      return `https://${tunnelUrl}`;
    }
    if (preferredDomain) {
      return `https://${preferredDomain}`;
    }
    return '';
  }, [subscription.tier, remotePublicChatDomain, remoteAccessResult?.domain, tunnelUrl]);

  const { sdkDomain, sdkSubdomain } = useMemo(() => {
    const normalizeHost = (value?: string | null) =>
      value?.replace(/^https?:\/\//, '').split('/')[0] ?? '';

    const parseHost = (host: string, preferredSubdomain?: string) => {
      if (!host) {
        return { domain: '', subdomain: '' };
      }

      if (preferredSubdomain && host.startsWith(`${preferredSubdomain}.`)) {
        return {
          subdomain: preferredSubdomain,
          domain: host.slice(preferredSubdomain.length + 1),
        };
      }

      const segments = host.split('.').filter(Boolean);
      if (segments.length >= 3) {
        return {
          subdomain: segments[0],
          domain: segments.slice(1).join('.'),
        };
      }

      return { domain: host, subdomain: '' };
    };

    const resultDomain = normalizeHost(remoteAccessResult?.domain);
    const statusDomain = normalizeHost(remotePublicChatDomain);

    const candidateHost = resultDomain || statusDomain;
    const parsedCandidate = parseHost(candidateHost, remoteAccessResult?.subdomain);

    let domain = parsedCandidate.domain;
    let subdomain = remoteAccessResult?.subdomain || parsedCandidate.subdomain;

    if (!domain && remoteAccessResult?.domain) {
      const parsed = parseHost(resultDomain, remoteAccessResult.subdomain);
      domain = parsed.domain;
      if (!subdomain) {
        subdomain = parsed.subdomain;
      }
    }

    if (!domain && statusDomain) {
      const parsed = parseHost(statusDomain);
      domain = parsed.domain;
      if (!subdomain) {
        subdomain = parsed.subdomain;
      }
    }

    return {
      sdkDomain: domain,
      sdkSubdomain: subdomain,
    };
  }, [remotePublicChatDomain, remoteAccessResult]);

  const stdioCommand = useMemo(() => {
    const executable = mcpStandalonePath
      ? JSON.stringify(mcpStandalonePath)
      : '<path-to-standalone>'; // JSON stringify safely quotes paths with spaces
    return `node ${executable} --agent-id ${agent.id}`;
  }, [agent.id, mcpStandalonePath]);

  const sanitizedAgentId = useMemo(() => {
    const safeId = agent.id || 'agent';
    const sanitized = safeId.replace(/[^a-zA-Z0-9_-]/g, '-');
    return sanitized || 'agent';
  }, [agent.id]);

  const stdioServerKey = useMemo(() => `aglit-${sanitizedAgentId}`, [sanitizedAgentId]);

  const quoteForShell = useCallback((value: string | null | undefined, fallback?: string) => {
    if (!value || value.trim().length === 0) {
      return fallback ?? '';
    }
    const escaped = value.replace(/"/g, '\\"');
    return value.includes(' ') || value.includes('(') || value.includes(')')
      ? `"${escaped}"`
      : value;
  }, []);

  const buildCliCommands = useCallback(
    (
      cliPath: string | null,
      serverName: string,
      agentIdentifier: string,
      nodePath: string | null,
      cliFallback: string
    ): string[] => {
      const resolvedNode = quoteForShell(nodePath, 'node');
      const resolvedCli = cliPath ? quoteForShell(cliPath) : null;
      const fallbackCommand = quoteForShell(cliFallback, cliFallback);
      const cliInvocation = resolvedCli ? `${resolvedNode} ${resolvedCli}` : fallbackCommand;
      const resolvedServer = quoteForShell(serverName);
      const resolvedMcp = quoteForShell(mcpStandalonePath, '<path-to-standalone>');
      const resolvedAgent = quoteForShell(agentIdentifier);

      if (!resolvedServer || !resolvedMcp || !resolvedAgent || !cliInvocation) {
        return [];
      }

      const removeCmd = `${cliInvocation} mcp remove ${resolvedServer}`;
      const addCmd = `${cliInvocation} mcp add ${resolvedServer} ${resolvedNode} -- ${resolvedMcp} --agent-id ${resolvedAgent}`;
      const launchCmd = cliInvocation;
      return [removeCmd, addCmd, launchCmd];
    },
    [mcpStandalonePath, quoteForShell]
  );

  const claudeCliCommands = useMemo(() => {
    return buildCliCommands(claudeCliPath, stdioServerKey, agent.id, nodeExecutablePath, 'claude');
  }, [agent.id, buildCliCommands, claudeCliPath, nodeExecutablePath, stdioServerKey]);

  const codexCliCommands = useMemo(() => {
    return buildCliCommands(codexCliPath, stdioServerKey, agent.id, nodeExecutablePath, 'codex');
  }, [agent.id, buildCliCommands, codexCliPath, nodeExecutablePath, stdioServerKey]);

  const geminiCliCommands = useMemo(() => {
    return buildCliCommands(geminiCliPath, stdioServerKey, agent.id, nodeExecutablePath, 'gemini');
  }, [agent.id, buildCliCommands, geminiCliPath, nodeExecutablePath, stdioServerKey]);

  const qwenCliCommands = useMemo(() => {
    return buildCliCommands(qwenCliPath, stdioServerKey, agent.id, nodeExecutablePath, 'qwen');
  }, [agent.id, buildCliCommands, qwenCliPath, nodeExecutablePath, stdioServerKey]);

  const formatPathForDisplay = useCallback((value: string | null | undefined) => {
    if (!value || value.trim().length === 0) {
      return '<path-to-mcp-stdio-server.js>';
    }
    let normalized = value.replace(/\\/g, '/');
    const aglitIndex = normalized.indexOf('/.aglit-ai/');
    if (aglitIndex !== -1) {
      normalized = `~${normalized.slice(aglitIndex)}`;
    }
    return normalized;
  }, []);

  const sanitizeCommands = useCallback(
    (commands: string[], provider: Provider): string[] => {
      if (!commands.length) {
        return [];
      }

      const replacements: Array<[string | null | undefined, string]> = [
        [nodeExecutablePath, 'node'],
        [mcpStandalonePath, formatPathForDisplay(mcpStandalonePath)],
      ];

      const providerMap: Partial<
        Record<
          Provider,
          {
            path: string | null;
            label: string;
          }
        >
      > = {
        claude: { path: claudeCliPath, label: 'claude' },
        codex: { path: codexCliPath, label: 'codex' },
        gemini: { path: geminiCliPath, label: 'gemini' },
        qwen: { path: qwenCliPath, label: 'qwen' },
      };

      const providerInfo = providerMap[provider];
      if (providerInfo) {
        replacements.push([providerInfo.path, providerInfo.label]);
      }

      const applyReplacements = (input: string): string => {
        return replacements.reduce((acc, [from, to]) => {
          if (!from || !to) {
            return acc;
          }
          const escaped = from.replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&');
          return acc.replace(new RegExp(escaped, 'g'), to);
        }, input);
      };

      const cliNames = Object.values(providerMap)
        .map(info => info?.label)
        .filter((label): label is string => Boolean(label));
      const cliRegex = cliNames.length
        ? new RegExp(`^node\\s+(${cliNames.join('|')})(\\b|\\s)`)
        : null;

      return commands
        .map(command => applyReplacements(command).replace(/\\"/g, '"'))
        .map(cmd => (cliRegex ? cmd.replace(cliRegex, '$1$2') : cmd));
    },
    [
      claudeCliPath,
      codexCliPath,
      formatPathForDisplay,
      geminiCliPath,
      mcpStandalonePath,
      nodeExecutablePath,
      qwenCliPath,
    ]
  );

  const claudeDisplayCommands = useMemo(() => {
    return sanitizeCommands(claudeCliCommands, 'claude');
  }, [claudeCliCommands, sanitizeCommands]);

  const codexDisplayCommands = useMemo(() => {
    return sanitizeCommands(codexCliCommands, 'codex');
  }, [codexCliCommands, sanitizeCommands]);

  const geminiDisplayCommands = useMemo(() => {
    return sanitizeCommands(geminiCliCommands, 'gemini');
  }, [geminiCliCommands, sanitizeCommands]);

  const qwenDisplayCommands = useMemo(() => {
    return sanitizeCommands(qwenCliCommands, 'qwen');
  }, [qwenCliCommands, sanitizeCommands]);

  const stdioConfigSnippet = useMemo(() => {
    if (!mcpStandalonePath) {
      return '';
    }

    const serverEntry: Record<string, unknown> = {
      type: 'stdio',
      command: 'node',
      args: [mcpStandalonePath, '--agent-id', agent.id],
    };

    if (appInstallationPath) {
      serverEntry.env = {
        AGLIT_AI_PATH: appInstallationPath,
      };
    }

    const config = {
      mcpServers: {
        [stdioServerKey]: serverEntry,
      },
    };

    return JSON.stringify(config, null, 2);
  }, [agent.id, appInstallationPath, mcpStandalonePath, stdioServerKey]);

  const stdioConfigStatusMessage = installationInfoLoading
    ? 'Resolving packaged path…'
    : 'Unable to resolve packaged path automatically. Use the fallback command below to print it.';

  const renderRemoteSection = (context: 'claude-web' | 'chatgpt' | 'mcp') => {
    const isAnthropic = context === 'claude-web';
    const isChatGPT = context === 'chatgpt';

    return (
      <div>
        {remoteMcpEnabled ? (
          <div className="space-y-3">
            <MCPEndpointSection
              displayUrl={remoteEndpointUrl}
              agentId={agent.id}
              subscription={subscription}
              copyToClipboard={copyToClipboard}
              truncateUrl={truncateUrl}
              variant={isAnthropic ? 'anthropic' : 'openai'}
              isLoadingSubscription={isLoadingSubscription}
            />

            {isAnthropic ? (
              <div className="text-xs text-neutral-600 dark:text-neutral-400">
                <p className="mb-2 font-medium">Setup Instructions:</p>
                <ol className="list-decimal list-inside space-y-1 ml-2">
                  <li>
                    Go to{' '}
                    <a
                      href="https://claude.ai/settings/connectors"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-blue-600 hover:text-blue-800 dark:text-blue-400 dark:hover:text-blue-300 underline"
                    >
                      claude.ai/settings/connectors
                    </a>
                  </li>
                  <li>Click "Add custom connector"</li>
                  <li>Enter the MCP endpoint above</li>
                  <br />
                  <i>
                    Note: We recommend disabling your other connectors to avoid confusing the LLM.
                  </i>
                </ol>
              </div>
            ) : isChatGPT ? (
              <div className="text-xs text-neutral-600 dark:text-neutral-400">
                <p className="mb-2 font-medium">Setup Instructions:</p>
                <ol className="list-decimal list-inside space-y-1 ml-2">
                  <li>Open ChatGPT and create or edit a Custom GPT.</li>
                  <li>
                    In the Configure tab, open the Actions section and choose &quot;Add
                    action&quot;.
                  </li>
                  <li>
                    Use the MCP endpoint above with a generated API key to connect your agent.
                  </li>
                  <br />
                  <i>
                    Tip: After connecting, use the Generate Instructions button below to finish the
                    Custom GPT setup.
                  </i>
                </ol>
                <div className="mt-4 space-y-3">
                  <img
                    src="/openai-connector.png"
                    alt="OpenAI connectors panel showing how to add an MCP endpoint"
                    className="w-full rounded-lg border border-neutral-200 dark:border-neutral-600 shadow-sm"
                  />
                  <img
                    src="/openai-dev-mode.png"
                    alt="OpenAI dev mode instructions for configuring custom GPT actions"
                    className="w-full rounded-lg border border-neutral-200 dark:border-neutral-600 shadow-sm"
                  />
                </div>
              </div>
            ) : (
              <div className="space-y-3 text-xs text-neutral-600 dark:text-neutral-400">
                <div>
                  <p className="mb-2 font-medium">Setup Instructions:</p>
                  <ol className="list-decimal list-inside space-y-1 ml-2">
                    <li>Copy the MCP endpoint above and generate an API key.</li>
                    <li>
                      Add a new MCP server in clients like Cursor, Windsurf, or Claude Desktop.
                    </li>
                    <li>
                      Use the copied endpoint URL and API key when the client prompts for connection
                      details.
                    </li>
                    <br />
                    <i>
                      Most clients accept HTTPS MCP servers with optional bearer authentication.
                    </i>
                  </ol>
                </div>
              </div>
            )}

            {isAnthropic && (
              <div className="mt-4">
                <img
                  src={`/anthropic-remote-guide-${theme}.png`}
                  alt="Anthropic Remote Guide - How to add MCP connector in Claude.ai"
                  className="w-full rounded-lg border border-neutral-200 dark:border-neutral-600 shadow-sm"
                />
              </div>
            )}

            <div className="flex justify-end pt-4">
              <button
                onClick={handleDisable}
                className="px-4 py-2 rounded-lg border border-slate-600/60 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800/50 transition-colors duration-300 text-sm"
              >
                Unpublish
              </button>
            </div>
          </div>
        ) : (
          <div>
            <p className="text-xs text-neutral-700 dark:text-neutral-300 mb-3">
              {isAnthropic
                ? 'Publish your agent to get an MCP endpoint that can be used with Claude Web/Mobile.'
                : isChatGPT
                  ? 'Publish your agent to get an MCP endpoint that can be used with ChatGPT Web and Custom GPTs.'
                  : 'Publish your agent to get a secure MCP endpoint compatible with Cursor, Windsurf, Claude Desktop, and any other Model Context Protocol client.'}
            </p>
            <p className="text-xs text-neutral-500 dark:text-neutral-400 mb-4">
              Use the &quot;Publish&quot; button below to create an MCP endpoint.
            </p>
            <div className="flex justify-end">
              <GradientButton
                variant="primary"
                onClick={handleEnableRemote}
                disabled={domainStatus === 'running'}
              >
                <Sparkles className="h-4 w-4" />
                <span>{domainStatus === 'running' ? 'Publishing...' : 'Publish'}</span>
              </GradientButton>
            </div>
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="space-y-6 py-8">
      <DetailSectionCard
        title="Connectors"
        description="Use these tools in other areas such as ChatGPT Web/Mobile, Claude Desktop, Codex, Claude Web/Mobile, generic MCP clients, and StdIO integrations."
      >
        <div className="space-y-6">
          <div className="overflow-x-auto">
            <div className="flex min-w-max gap-2">
              {allProviders.map(provider => (
                <button
                  key={provider}
                  onClick={() => setActiveProvider(provider)}
                  className={`flex items-center gap-2 rounded-full px-4 py-2 text-sm font-medium transition-colors whitespace-nowrap ${
                    activeProvider === provider
                      ? 'bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-300'
                      : 'bg-gray-100 text-gray-600 hover:bg-gray-200 dark:bg-neutral-700 dark:text-neutral-300 dark:hover:bg-neutral-600'
                  }`}
                >
                  {getProviderIcon(provider)}
                  {getProviderLabel(provider)}
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-4">
            {activeProvider === 'claude-web' && renderRemoteSection('claude-web')}
            {activeProvider === 'mcp' && renderRemoteSection('mcp')}

            {activeProvider === 'claude-desktop' && (
              <div>
                <div className="text-xs text-neutral-600 dark:text-neutral-400 mb-3">
                  <p className="mb-2 font-medium">Setup Instructions:</p>
                  <ol className="list-decimal list-inside space-y-1 ml-2">
                    <li>Press the Configure button below</li>
                    <li>This will automatically configure Claude Desktop with this agent</li>
                    <li>Launch Claude Desktop to start using this agent</li>
                    <br />
                    <i>
                      Note: We recommend disabling your other connectors to avoid confusing the LLM.
                    </i>
                  </ol>
                </div>
                {getProviderStatus(activeProvider) === 'success' && (
                  <div className="p-3 bg-green-50 dark:bg-green-900/20 border border-green-200 dark:border-green-800 rounded-lg mb-3">
                    <div className="flex items-center space-x-2">
                      <div className="w-2 h-2 bg-green-500 rounded-full"></div>
                      <span className="text-sm font-medium text-green-800 dark:text-green-300">
                        ✅ Successfully configured for Claude Desktop
                      </span>
                    </div>
                  </div>
                )}
                {getProviderStatus(activeProvider) === 'error' && (
                  <div className="p-3 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg mb-3">
                    <span className="text-sm text-red-800 dark:text-red-300">
                      ❌ Configuration failed. Use the Configure button below to try again.
                    </span>
                  </div>
                )}
                <div className="mb-4">
                  <McpConfigManager provider="claude-desktop" />
                </div>
                <div className="mb-4">
                  <img
                    src={`/anthropic-local-guide-${theme}.png`}
                    alt="Claude Desktop Guide - How to configure agents in Claude Desktop"
                    className="w-full rounded-lg border border-neutral-200 dark:border-neutral-600 shadow-sm"
                  />
                </div>

                {/* Configure button */}
                <div className="flex justify-end">
                  <GradientButton
                    variant="primary"
                    onClick={getProviderHandler(activeProvider)}
                    disabled={getProviderStatus(activeProvider) === 'configuring'}
                  >
                    <Sparkles className="h-4 w-4" />
                    <span>
                      {getProviderStatus(activeProvider) === 'configuring' && 'Configuring...'}
                      {getProviderStatus(activeProvider) === 'success' && '✅ Configured'}
                      {getProviderStatus(activeProvider) === 'error' && 'Try Again'}
                      {getProviderStatus(activeProvider) === 'idle' && 'Configure'}
                    </span>
                  </GradientButton>
                </div>
              </div>
            )}

            {activeProvider === 'claude-code' && (
              <div>
                <div className="text-xs text-neutral-600 dark:text-neutral-400 mb-3 space-y-2">
                  <p className="font-medium">Setup Instructions:</p>
                  <ol className="list-decimal list-inside space-y-1 ml-2">
                    <li>
                      Review the commands below. They remove any existing server and add this agent.
                    </li>
                    <li>
                      Click Launch to open a terminal that runs them for you and then starts the
                      Claude CLI.
                    </li>
                    <li>
                      If you prefer manual setup, copy and paste the commands into your own
                      terminal.
                    </li>
                  </ol>
                </div>

                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-neutral-700 dark:text-neutral-200">
                      Commands we run
                    </span>
                    <button
                      onClick={() =>
                        claudeDisplayCommands.length &&
                        copyToClipboard(claudeDisplayCommands.join('\n'))
                      }
                      className={`ml-2 p-1 text-neutral-500 hover:text-neutral-700 dark:text-neutral-400 dark:hover:text-neutral-200 ${claudeDisplayCommands.length ? '' : 'cursor-not-allowed opacity-50'}`}
                      title="Copy commands"
                      disabled={!claudeDisplayCommands.length}
                    >
                      <svg
                        className="w-4 h-4"
                        fill="none"
                        stroke="currentColor"
                        viewBox="0 0 24 24"
                      >
                        <path
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          strokeWidth={2}
                          d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z"
                        />
                      </svg>
                    </button>
                  </div>
                  <TerminalPreview
                    commands={claudeDisplayCommands}
                    loading={installationInfoLoading}
                    emptyMessage={
                      'Unable to locate the packaged Claude CLI. We will fall back to the global `claude` binary if available.'
                    }
                  />
                </div>

                <br />

                <div className="flex justify-end">
                  <GradientButton
                    variant="primary"
                    onClick={getProviderHandler(activeProvider)}
                    disabled={
                      getProviderStatus(activeProvider) === 'configuring' ||
                      claudeCliCommands.length === 0
                    }
                  >
                    <Sparkles className="h-4 w-4" />
                    <span>
                      {getProviderStatus(activeProvider) === 'configuring' && 'Enabling…'}
                      {getProviderStatus(activeProvider) === 'success' && '✅ MCP Enabled'}
                      {getProviderStatus(activeProvider) === 'error' && 'Try Again'}
                      {getProviderStatus(activeProvider) === 'idle' && 'Enable MCP Server'}
                    </span>
                  </GradientButton>
                </div>
              </div>
            )}

            {activeProvider === 'stdio' && (
              <div>
                <div className="text-xs text-neutral-600 dark:text-neutral-400 mb-3 space-y-1">
                  <p className="font-medium">Add the standalone MCP server over stdio:</p>
                  <ol className="list-decimal list-inside space-y-1 ml-2">
                    <li>
                      Open your MCP config (Claude Desktop/CLI: <code>~/.claude.json</code>, Codex
                      CLI: <code>~/.config/codex/config.json</code>).
                    </li>
                    <li>
                      Insert the JSON entry below under the <code>"mcpServers"</code> section.
                    </li>
                    <li>
                      Restart your MCP client so it picks up the <code>{stdioServerKey}</code>{' '}
                      server.
                    </li>
                  </ol>
                  <p className="pt-2">
                    The snippet includes the fully resolved path to the packaged stdio bridge
                    bundled with the desktop app.
                  </p>
                </div>

                <div className="mb-4 p-3 bg-neutral-100 dark:bg-neutral-800 rounded-lg border border-neutral-200 dark:border-neutral-700">
                  <div className="flex items-center justify-between mb-2">
                    <span className="text-xs font-semibold text-neutral-700 dark:text-neutral-200">
                      mcpServers entry
                    </span>
                    <button
                      onClick={() => stdioConfigSnippet && copyToClipboard(stdioConfigSnippet)}
                      className={`ml-2 p-1 text-neutral-500 hover:text-neutral-700 dark:text-neutral-400 dark:hover:text-neutral-200 ${!stdioConfigSnippet ? 'opacity-50 cursor-not-allowed' : ''}`}
                      title="Copy JSON"
                      disabled={!stdioConfigSnippet}
                    >
                      <svg
                        className="w-4 h-4"
                        fill="none"
                        stroke="currentColor"
                        viewBox="0 0 24 24"
                      >
                        <path
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          strokeWidth={2}
                          d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z"
                        />
                      </svg>
                    </button>
                  </div>
                  <pre className="text-xs font-mono text-neutral-800 dark:text-neutral-200 whitespace-pre-wrap break-words">
                    {stdioConfigSnippet || stdioConfigStatusMessage}
                  </pre>
                </div>

                {!stdioConfigSnippet && !installationInfoLoading && (
                  <div className="mb-4 p-3 bg-neutral-100 dark:bg-neutral-800 rounded-lg border border-neutral-200 dark:border-neutral-700">
                    <div className="flex items-center justify-between">
                      <code className="text-sm font-mono text-neutral-800 dark:text-neutral-200 break-all">
                        {stdioCommand}
                      </code>
                      <button
                        onClick={() => copyToClipboard(stdioCommand)}
                        className="ml-2 p-1 text-neutral-500 hover:text-neutral-700 dark:text-neutral-400 dark:hover:text-neutral-200"
                        title="Copy command"
                      >
                        <svg
                          className="w-4 h-4"
                          fill="none"
                          stroke="currentColor"
                          viewBox="0 0 24 24"
                        >
                          <path
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            strokeWidth={2}
                            d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z"
                          />
                        </svg>
                      </button>
                    </div>
                    <p className="mt-2 text-[11px] text-neutral-500 dark:text-neutral-400">
                      Run this helper once to print the packaged path, then update the command
                      argument in your config entry.
                    </p>
                  </div>
                )}

                <p className="text-[11px] text-neutral-500 dark:text-neutral-400">
                  Keep the desktop app running so the stdio bridge can connect to the local MCP HTTP
                  server on <code>http://localhost:49117</code>.
                </p>
              </div>
            )}

            {activeProvider === 'chatgpt' && (
              <div className="space-y-4">
                {renderRemoteSection('chatgpt')}
                <div>
                  <h3 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100 mb-2">
                    ChatGPT (Custom Instructions)
                  </h3>
                  <p className="text-xs text-neutral-700 dark:text-neutral-300 mb-3">
                    Generate custom GPT instructions that you can copy and paste into ChatGPT to
                    create a custom GPT with this agent&apos;s capabilities.
                  </p>

                  {getProviderStatus(activeProvider) === 'success' && localInstructions && (
                    <div className="mb-4 p-4 bg-neutral-50 dark:bg-neutral-900 rounded-lg">
                      <div className="flex items-center justify-between mb-2">
                        <h4 className="text-xs font-semibold text-neutral-900 dark:text-neutral-100">
                          Custom GPT Instructions
                        </h4>
                        <button
                          onClick={() => navigator.clipboard.writeText(localInstructions)}
                          className="px-2 py-1 text-xs bg-sky-100 dark:bg-sky-900/20 text-sky-700 dark:text-sky-300 rounded hover:bg-sky-200 dark:hover:bg-sky-900/40 transition-colors"
                        >
                          Copy
                        </button>
                      </div>
                      <pre className="text-xs text-neutral-700 dark:text-neutral-300 whitespace-pre-wrap max-h-32 overflow-y-auto">
                        {localInstructions}
                      </pre>
                      <p className="text-xs text-neutral-500 dark:text-neutral-400 mt-2">
                        Copy these instructions and paste them into a new Custom GPT in ChatGPT.
                      </p>
                    </div>
                  )}

                  {/* Generate button */}
                  <div className="flex justify-end">
                    <GradientButton
                      variant="primary"
                      onClick={getProviderHandler(activeProvider)}
                      disabled={getProviderStatus(activeProvider) === 'configuring'}
                    >
                      <Sparkles className="h-4 w-4" />
                      <span>
                        {getProviderStatus(activeProvider) === 'configuring' && 'Generating...'}
                        {getProviderStatus(activeProvider) === 'success' && '✅ Generated'}
                        {getProviderStatus(activeProvider) === 'error' && 'Try Again'}
                        {getProviderStatus(activeProvider) === 'idle' && 'Generate Instructions'}
                      </span>
                    </GradientButton>
                  </div>
                </div>
              </div>
            )}

            {activeProvider === 'codex' && (
              <div>
                <div className="text-xs text-neutral-600 dark:text-neutral-400 mb-3 space-y-2">
                  <p className="font-medium">Setup Instructions:</p>
                  <ol className="list-decimal list-inside space-y-1 ml-2">
                    <li>
                      Review the commands below. They remove any existing server and add this agent.
                    </li>
                    <li>
                      Click Launch to open a terminal that executes them and then starts the Codex
                      CLI.
                    </li>
                    <li>Copy them if you want to perform the steps manually.</li>
                  </ol>
                </div>

                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-neutral-700 dark:text-neutral-200">
                      Commands we run
                    </span>
                    <button
                      onClick={() =>
                        codexDisplayCommands.length &&
                        copyToClipboard(codexDisplayCommands.join('\n'))
                      }
                      className={`ml-2 p-1 text-neutral-500 hover:text-neutral-700 dark:text-neutral-400 dark:hover:text-neutral-200 ${codexDisplayCommands.length ? '' : 'cursor-not-allowed opacity-50'}`}
                      title="Copy commands"
                      disabled={!codexDisplayCommands.length}
                    >
                      <svg
                        className="w-4 h-4"
                        fill="none"
                        stroke="currentColor"
                        viewBox="0 0 24 24"
                      >
                        <path
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          strokeWidth={2}
                          d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z"
                        />
                      </svg>
                    </button>
                  </div>
                  <TerminalPreview
                    commands={codexDisplayCommands}
                    loading={installationInfoLoading}
                    emptyMessage={
                      'Unable to locate the packaged Codex CLI. We will fall back to the global `codex` binary if available.'
                    }
                  />
                </div>

                <br />

                <div className="flex justify-end">
                  <GradientButton
                    variant="primary"
                    onClick={getProviderHandler(activeProvider)}
                    disabled={
                      getProviderStatus(activeProvider) === 'configuring' ||
                      codexCliCommands.length === 0
                    }
                  >
                    <Sparkles className="h-4 w-4" />
                    <span>
                      {getProviderStatus(activeProvider) === 'configuring' && 'Enabling…'}
                      {getProviderStatus(activeProvider) === 'success' && '✅ MCP Enabled'}
                      {getProviderStatus(activeProvider) === 'error' && 'Try Again'}
                      {getProviderStatus(activeProvider) === 'idle' && 'Enable MCP Server'}
                    </span>
                  </GradientButton>
                </div>
              </div>
            )}

            {activeProvider === 'gemini-code' && (
              <div>
                <div className="text-xs text-neutral-600 dark:text-neutral-400 mb-3 space-y-2">
                  <p className="font-medium">Setup Instructions:</p>
                  <ol className="list-decimal list-inside space-y-1 ml-2">
                    <li>
                      Review the commands below. They remove any existing server and add this agent.
                    </li>
                    <li>
                      Click Launch to open a terminal that executes them and then starts the Gemini
                      CLI.
                    </li>
                    <li>Copy them if you want to perform the steps manually.</li>
                  </ol>
                </div>

                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-neutral-700 dark:text-neutral-200">
                      Commands we run
                    </span>
                    <button
                      onClick={() =>
                        geminiDisplayCommands.length &&
                        copyToClipboard(geminiDisplayCommands.join('\n'))
                      }
                      className={`ml-2 p-2 text-neutral-500 hover:text-neutral-700 dark:text-neutral-400 dark:hover:text-neutral-200 ${geminiDisplayCommands.length ? '' : 'cursor-not-allowed opacity-50'}`}
                      title="Copy commands"
                      disabled={!geminiDisplayCommands.length}
                    >
                      <svg
                        className="w-4 h-4"
                        fill="none"
                        stroke="currentColor"
                        viewBox="0 0 24 24"
                      >
                        <path
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          strokeWidth={2}
                          d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z"
                        />
                      </svg>
                    </button>
                  </div>
                  <TerminalPreview
                    commands={geminiDisplayCommands}
                    loading={installationInfoLoading}
                    emptyMessage={
                      'Unable to locate the packaged Gemini CLI. We will fall back to the global `gemini` binary if available.'
                    }
                  />
                </div>

                <br />

                <div className="flex justify-end">
                  <GradientButton
                    variant="primary"
                    onClick={getProviderHandler(activeProvider)}
                    disabled={
                      getProviderStatus(activeProvider) === 'configuring' ||
                      geminiCliCommands.length === 0
                    }
                  >
                    <Sparkles className="h-4 w-4" />
                    <span>
                      {getProviderStatus(activeProvider) === 'configuring' && 'Enabling…'}
                      {getProviderStatus(activeProvider) === 'success' && '✅ MCP Enabled'}
                      {getProviderStatus(activeProvider) === 'error' && 'Try Again'}
                      {getProviderStatus(activeProvider) === 'idle' && 'Enable MCP Server'}
                    </span>
                  </GradientButton>
                </div>
              </div>
            )}

            {activeProvider === 'qwen-code' && (
              <div>
                <div className="text-xs text-neutral-600 dark:text-neutral-400 mb-3 space-y-2">
                  <p className="font-medium">Setup Instructions:</p>
                  <ol className="list-decimal list-inside space-y-1 ml-2">
                    <li>
                      Review the commands below. They remove any existing server and add this agent.
                    </li>
                    <li>
                      Click Launch to open a terminal that executes them and then starts the Qwen
                      CLI.
                    </li>
                    <li>Copy them if you want to perform the steps manually.</li>
                  </ol>
                </div>

                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-neutral-700 dark:text-neutral-200">
                      Commands we run
                    </span>
                    <button
                      onClick={() =>
                        qwenDisplayCommands.length &&
                        copyToClipboard(qwenDisplayCommands.join('\n'))
                      }
                      className={`ml-2 p-2 text-neutral-500 hover:text-neutral-700 dark:text-neutral-400 dark:hover:text-neutral-200 ${qwenDisplayCommands.length ? '' : 'cursor-not-allowed opacity-50'}`}
                      title="Copy commands"
                      disabled={!qwenDisplayCommands.length}
                    >
                      <svg
                        className="w-4 h-4"
                        fill="none"
                        stroke="currentColor"
                        viewBox="0 0 24 24"
                      >
                        <path
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          strokeWidth={2}
                          d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z"
                        />
                      </svg>
                    </button>
                  </div>
                  <TerminalPreview
                    commands={qwenDisplayCommands}
                    loading={installationInfoLoading}
                    emptyMessage={
                      'Unable to locate the packaged Qwen CLI. We will fall back to the global `qwen` binary if available.'
                    }
                  />
                </div>

                <br />

                <div className="flex justify-end">
                  <GradientButton
                    variant="primary"
                    onClick={getProviderHandler(activeProvider)}
                    disabled={
                      getProviderStatus(activeProvider) === 'configuring' ||
                      qwenCliCommands.length === 0
                    }
                  >
                    <Sparkles className="h-4 w-4" />
                    <span>
                      {getProviderStatus(activeProvider) === 'configuring' && 'Enabling…'}
                      {getProviderStatus(activeProvider) === 'success' && '✅ MCP Enabled'}
                      {getProviderStatus(activeProvider) === 'error' && 'Try Again'}
                      {getProviderStatus(activeProvider) === 'idle' && 'Enable MCP Server'}
                    </span>
                  </GradientButton>
                </div>
              </div>
            )}
          </div>
        </div>
      </DetailSectionCard>
    </div>
  );
}
