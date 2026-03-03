import type { ChatUIMode } from '@/components/chat/dialog/types';
import { useTypedTranslation } from '@/i18n';
import { getAssetPath } from '@/utils/assets';

import { useCallback, useEffect, useMemo, useState } from 'react';

import { Provider } from '@aglit-ai/types';
import { Plug, Server, Terminal } from 'lucide-react';

import { typedApi } from '../../../../api/desktop-api';
import { DetailSectionCard } from '../../../../components/DetailSectionCard';
import { type RemoteAccessResult, useDomainSetup } from '../../../../hooks/useDomainSetup';
import { executeTool } from '../../../../hooks/useToolsAPI';
import { useUserContext } from '../../../../hooks/useUser';
import { useAgentStatusStore } from '../../../../stores/agentStatusStore';
import { useAgentStore } from '../../../../stores/agentStore';
import type { Agent } from '../../../../stores/agentStore';
import { useThemeStore } from '../../../../stores/themeStore';
import type { ApiAgent } from '../../../../types/api';
import { copyToClipboard, truncateUrl } from '../../../../utils/urlUtils';
import { ClaudeDesktopConnectorSection } from './connectors/ClaudeDesktopConnectorSection';
import { CliConnectorSection } from './connectors/CliConnectorSection';
import { RemoteConnectorSection } from './connectors/RemoteConnectorSection';
import { StdIoConnectorSection } from './connectors/StdIoConnectorSection';

type MCPProvider = 'mcp' | 'stdio';

type ConnectorProvider =
  | 'claude-code'
  | 'claude-desktop'
  | 'claude-web'
  | 'chatgpt'
  | 'codex'
  | 'gemini-code'
  | 'gemini-web'
  | 'qwen-code';

type ConnectableAgent = ApiAgent | Agent;

interface ConnectorsTabProps {
  item: ConnectableAgent;
  onLaunchAgent: (agentId: string, message?: string, mode?: ChatUIMode, windowed?: boolean) => void;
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

export function ConnectorsTab({ item: agent, onLaunchAgent: _onLaunchAgent }: ConnectorsTabProps) {
  const { t } = useTypedTranslation();
  // Provider state
  const [activeMCPProvider, setActiveMCPProvider] = useState<MCPProvider>('mcp');
  const [activeConnectorProvider, setActiveConnectorProvider] =
    useState<ConnectorProvider>('gemini-code');

  // Provider config states
  type ConfigStatus = 'idle' | 'configuring' | 'success' | 'error';

  // Types for providers that support terminal launching
  const [claudeWebConfigStatus, setClaudeWebConfigStatus] = useState<ConfigStatus>('idle');
  const [claudeDesktopConfigStatus, setClaudeDesktopConfigStatus] = useState<ConfigStatus>('idle');
  const [claudeCodeConfigStatus, setClaudeCodeConfigStatus] = useState<ConfigStatus>('idle');
  const [chatgptConfigStatus, setChatgptConfigStatus] = useState<ConfigStatus>('idle');
  const [codexConfigStatus, setCodexConfigStatus] = useState<ConfigStatus>('idle');
  const [geminiCodeConfigStatus, setGeminiCodeConfigStatus] = useState<ConfigStatus>('idle');
  const [qwenCodeConfigStatus, setQwenCodeConfigStatus] = useState<ConfigStatus>('idle');
  const [_localInstructions, setLocalInstructions] = useState<string>('');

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
  const {
    remoteMcpEnabled = false,
    remotePublicChatDomain = null,
    tunnelUrl = null,
  } = agentStatus || {
    remoteMcpEnabled: false,
    remotePublicChatDomain: null,
    tunnelUrl: null,
  };

  const { setAgentRemoteAccess, refreshAgents } = useAgentStore();
  const { setupRemoteAccess, status: domainStatus } = useDomainSetup(agent?.id);

  // Provider enable handlers
  const handleEnableForClaudeWeb = useCallback(async () => {
    setClaudeWebConfigStatus('configuring');
    try {
      const response = await executeTool({
        toolName: 'p1_agent',
        args: { action: 'configure_claude', agentId: agent.id },
        x_aglit_ai_tool_reason: `UI: Configure Claude for ${agent.id}`,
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
      const response = await executeTool({
        toolName: 'p1_agent',
        args: { action: 'configure_claude', agentId: agent.id, autoRestart: true },
        x_aglit_ai_tool_reason: `UI: Configure Claude Desktop for ${agent.id}`,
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
        const response = await typedApi.post(
          '/system/connectors/{providerId}/launch-terminal',
          { agentId: agent.id, agentName: agent.name ?? agent.id },
          { params: { providerId: provider } }
        );

        if (response?.success) {
          setStatus('success');
        } else {
          console.error('Failed to open connector terminal:', response);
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
      const response = await executeTool({
        toolName: 'p1_agent',
        args: { action: 'configure_chatgpt', agentId: agent.id },
        x_aglit_ai_tool_reason: `UI: Configure ChatGPT for ${agent.id}`,
      });
      const instructions = (response.data as { instructions?: string } | undefined)?.instructions;

      if (response.success && instructions) {
        setLocalInstructions(instructions);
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
        const response = (await typedApi.get(
          '/system/installation-info'
        )) as InstallationInfoResponse;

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

      const maxAttempts = 12;
      let attempts = 0;

      const poll = async (): Promise<void> => {
        if (attempts >= maxAttempts) {
          setPollingTempUrl(false);
          return;
        }

        attempts++;

        try {
          const response = await typedApi.get('/remote-access/agent/{agentId}/temp-url', {
            params: { agentId },
          });

          if (response.success && response.tunnelUrl) {
            if (agentId) {
              useAgentStatusStore.getState().refreshAgent(agentId);
            }
            setPollingTempUrl(false);
            if (agent) {
              setAgentRemoteAccess(agent.id, true, undefined, undefined);
            }
            return;
          }

          setTimeout(poll, 5000);
        } catch {
          setTimeout(poll, 5000);
        }
      };

      poll();
    },
    [pollingTempUrl, agent, setAgentRemoteAccess]
  );

  useEffect(() => {
    // Sync subscription status when component mounts
    syncSubscriptionStatus().catch(() => {
      // Ignore subscription sync errors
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
      const result = await executeTool({
        toolName: 'p1_agent',
        args: { action: 'update', agentId: agent.id, remoteMcpEnabled: false },
        x_aglit_ai_tool_reason: `UI: Disable MCP for ${agent.id}`,
      });
      if (!result.success) {
        throw new Error(result.error || 'Failed to disable MCP');
      }

      await refreshAgents();
      await useAgentStatusStore.getState().refreshAgent(agent.id);
    } catch (error) {
      console.error('Failed to disable MCP:', error);
    }
  }, [agent?.id, refreshAgents]);

  const getMCPProviderIcon = (provider: MCPProvider) => {
    switch (provider) {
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

  const getMCPProviderLabel = (provider: MCPProvider) => {
    switch (provider) {
      case 'mcp':
        return t('agents.connectors.mcp.providers.url');
      case 'stdio':
        return t('agents.connectors.mcp.providers.stdio');
    }
  };

  const getConnectorIcon = (provider: ConnectorProvider) => {
    switch (provider) {
      case 'claude-web':
      case 'claude-desktop':
      case 'claude-code':
        return (
          <img
            src={getAssetPath('claude.png')}
            alt={getConnectorLabel(provider)}
            className="w-5 h-5 rounded"
          />
        );
      case 'chatgpt':
      case 'codex':
        return (
          <img
            src={getAssetPath('chat-gpt.png')}
            alt={getConnectorLabel(provider)}
            className="w-5 h-5 rounded"
          />
        );
      case 'gemini-code':
      case 'gemini-web':
        return (
          <img
            src={getAssetPath('google.png')}
            alt={getConnectorLabel(provider)}
            className="w-5 h-5 rounded"
          />
        );
      case 'qwen-code':
        return (
          <img
            src={getAssetPath('qwen.png')}
            alt={getConnectorLabel(provider)}
            className="w-5 h-5 rounded"
          />
        );
    }
  };

  const getConnectorLabel = (provider: ConnectorProvider) => {
    switch (provider) {
      case 'claude-web':
        return t('agents.connectors.providers.claudeWeb');
      case 'claude-desktop':
        return t('agents.connectors.providers.claudeDesktop');
      case 'claude-code':
        return t('agents.connectors.providers.claudeCode');
      case 'chatgpt':
        return t('agents.connectors.providers.chatgpt');
      case 'codex':
        return t('agents.connectors.providers.codex');
      case 'gemini-code':
        return t('agents.connectors.providers.geminiCode');
      case 'gemini-web':
        return t('agents.connectors.providers.geminiWeb');
      case 'qwen-code':
        return t('agents.connectors.providers.qwenCode');
    }
  };

  const getConnectorStatus = (provider: ConnectorProvider): ConfigStatus => {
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
      default:
        return 'idle';
    }
  };

  const getConnectorHandler = (provider: ConnectorProvider) => {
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
    }
  };

  const mcpProviders: MCPProvider[] = ['mcp', 'stdio'];

  const connectorProviders: ConnectorProvider[] = [
    'gemini-code',
    'claude-code',
    'claude-desktop',
    'claude-web',
    'codex',
    'qwen-code',
    'chatgpt',
  ];

  const remoteEndpointUrl = useMemo(() => {
    // For local tunnels (localhost URLs), prioritize tunnelUrl
    if (tunnelUrl && tunnelUrl.includes('localhost')) {
      // Local tunnel URLs are already fully formed (http://localhost:PORT)
      return tunnelUrl.startsWith('http') ? tunnelUrl : `http://${tunnelUrl}`;
    }

    const preferredDomain = remotePublicChatDomain || remoteAccessResult?.domain;

    // For cloudflare/production tunnels
    if (tunnelUrl) {
      return tunnelUrl.startsWith('http') ? tunnelUrl : `https://${tunnelUrl}`;
    }
    if (preferredDomain) {
      return `https://${preferredDomain}`;
    }
    return '';
  }, [remotePublicChatDomain, remoteAccessResult?.domain, tunnelUrl]);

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
      provider: Provider,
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

      const scopeArgs = provider === 'codex' ? [] : ['--scope', 'user'];
      const buildCommand = (parts: string[]): string =>
        parts.filter(part => part && part.trim().length > 0).join(' ');

      const removeCmd = buildCommand([
        cliInvocation,
        'mcp',
        'remove',
        ...scopeArgs,
        resolvedServer,
      ]);
      const addCmd = buildCommand([
        cliInvocation,
        'mcp',
        'add',
        ...scopeArgs,
        resolvedServer,
        resolvedNode,
        '--',
        resolvedMcp,
        '--agent-id',
        resolvedAgent,
      ]);
      const launchCmd = cliInvocation;
      return [removeCmd, addCmd, launchCmd];
    },
    [mcpStandalonePath, quoteForShell]
  );

  const claudeCliCommands = useMemo(() => {
    return buildCliCommands(
      'claude',
      claudeCliPath,
      stdioServerKey,
      agent.id,
      nodeExecutablePath,
      'claude'
    );
  }, [agent.id, buildCliCommands, claudeCliPath, nodeExecutablePath, stdioServerKey]);

  const codexCliCommands = useMemo(() => {
    return buildCliCommands(
      'codex',
      codexCliPath,
      stdioServerKey,
      agent.id,
      nodeExecutablePath,
      'codex'
    );
  }, [agent.id, buildCliCommands, codexCliPath, nodeExecutablePath, stdioServerKey]);

  const geminiCliCommands = useMemo(() => {
    return buildCliCommands(
      'gemini',
      geminiCliPath,
      stdioServerKey,
      agent.id,
      nodeExecutablePath,
      'gemini'
    );
  }, [agent.id, buildCliCommands, geminiCliPath, nodeExecutablePath, stdioServerKey]);

  const qwenCliCommands = useMemo(() => {
    return buildCliCommands(
      'qwen',
      qwenCliPath,
      stdioServerKey,
      agent.id,
      nodeExecutablePath,
      'qwen'
    );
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

      const replacements: Array<[string, string]> = [];

      const addReplacement = (from: string | null | undefined, to: string) => {
        if (!from || !to) {
          return;
        }
        const variants = new Set<string>([from]);
        const quoted = quoteForShell(from);
        if (quoted !== from) {
          variants.add(quoted);
        }
        variants.forEach(value => replacements.push([value, to]));
      };

      addReplacement(nodeExecutablePath, 'node');
      addReplacement(mcpStandalonePath, formatPathForDisplay(mcpStandalonePath));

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
        addReplacement(providerInfo.path, providerInfo.label);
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
        .map(cmd => (cliRegex ? cmd.replace(cliRegex, '$1$2') : cmd))
        .map(cmd => cmd.replace(/^["']?node["']?\s+/, ''));
    },
    [
      claudeCliPath,
      codexCliPath,
      formatPathForDisplay,
      geminiCliPath,
      mcpStandalonePath,
      nodeExecutablePath,
      quoteForShell,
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
    ? t('agents.connectors.stdio.resolvingPackagedPath')
    : t('agents.connectors.stdio.unableResolvePackagedPath');

  return (
    <div className="space-y-6">
      {/* MCP Card */}
      <DetailSectionCard
        title={t('agents.connectors.mcp.title')}
        titleIcon={<Server className="h-4 w-4 text-slate-400" />}
        description={t('agents.connectors.mcp.description')}
      >
        <div className="space-y-6">
          <div className="overflow-x-auto">
            <div className="flex min-w-max gap-2">
              {mcpProviders.map(provider => (
                <button
                  key={provider}
                  onClick={() => setActiveMCPProvider(provider)}
                  className={`flex items-center gap-2 rounded-full px-4 py-2 text-sm font-medium transition-colors whitespace-nowrap ${
                    activeMCPProvider === provider
                      ? 'bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-300'
                      : 'border border-slate-800/60 bg-slate-950/40 text-slate-300 hover:border-slate-600/80 hover:bg-slate-900/70'
                  }`}
                >
                  {getMCPProviderIcon(provider)}
                  {getMCPProviderLabel(provider)}
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-4">
            {activeMCPProvider === 'mcp' && (
              <RemoteConnectorSection
                variant="mcp"
                remoteMcpEnabled={remoteMcpEnabled}
                remoteEndpointUrl={remoteEndpointUrl}
                agentId={agent.id}
                subscription={subscription}
                isLoadingSubscription={isLoadingSubscription}
                copyToClipboard={copyToClipboard}
                truncateUrl={truncateUrl}
                theme={theme}
                onPublish={handleEnableRemote}
                onDisable={handleDisable}
                domainStatus={domainStatus}
              />
            )}

            {activeMCPProvider === 'stdio' && (
              <StdIoConnectorSection
                configSnippet={stdioConfigSnippet}
                command={stdioCommand}
                statusMessage={stdioConfigStatusMessage}
                serverKey={stdioServerKey}
                onCopyCommand={() => copyToClipboard(stdioCommand)}
                showCommandCopy={!stdioConfigSnippet && !installationInfoLoading}
              />
            )}
          </div>
        </div>
      </DetailSectionCard>

      {/* Connectors Card */}
      <DetailSectionCard
        title={t('agents.connectors.title')}
        titleIcon={<Plug className="h-4 w-4 text-slate-400" />}
        description={t('agents.connectors.description')}
      >
        <div className="space-y-6">
          <div className="overflow-x-auto">
            <div className="flex min-w-max gap-2">
              {connectorProviders.map(provider => (
                <button
                  key={provider}
                  onClick={() => setActiveConnectorProvider(provider)}
                  className={`flex items-center gap-2 rounded-full px-4 py-2 text-sm font-medium transition-colors whitespace-nowrap ${
                    activeConnectorProvider === provider
                      ? 'bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-300'
                      : 'border border-slate-800/60 bg-slate-950/40 text-slate-300 hover:border-slate-600/80 hover:bg-slate-900/70'
                  }`}
                >
                  {getConnectorIcon(provider)}
                  {getConnectorLabel(provider)}
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-4">
            {activeConnectorProvider === 'claude-web' && (
              <RemoteConnectorSection
                variant="claude-web"
                remoteMcpEnabled={remoteMcpEnabled}
                remoteEndpointUrl={remoteEndpointUrl}
                agentId={agent.id}
                subscription={subscription}
                isLoadingSubscription={isLoadingSubscription}
                copyToClipboard={copyToClipboard}
                truncateUrl={truncateUrl}
                theme={theme}
                onPublish={handleEnableRemote}
                onDisable={handleDisable}
                domainStatus={domainStatus}
              />
            )}

            {activeConnectorProvider === 'claude-desktop' && (
              <ClaudeDesktopConnectorSection
                status={getConnectorStatus('claude-desktop')}
                onConfigure={handleEnableForClaudeDesktop}
                theme={theme}
              />
            )}

            {activeConnectorProvider === 'claude-code' && (
              <CliConnectorSection
                displayCommands={claudeDisplayCommands}
                loading={installationInfoLoading}
                onCopyCommands={() => {
                  if (claudeDisplayCommands.length) {
                    copyToClipboard(claudeDisplayCommands.join('\n'));
                  }
                }}
                onLaunch={() => getConnectorHandler('claude-code')?.()}
                status={getConnectorStatus('claude-code')}
                launchDisabled={claudeCliCommands.length === 0}
                emptyMessage={t('agents.connectors.cli.emptyMessage.claudeCode')}
              />
            )}

            {activeConnectorProvider === 'chatgpt' && (
              <RemoteConnectorSection
                variant="chatgpt"
                remoteMcpEnabled={remoteMcpEnabled}
                remoteEndpointUrl={remoteEndpointUrl}
                agentId={agent.id}
                subscription={subscription}
                isLoadingSubscription={isLoadingSubscription}
                copyToClipboard={copyToClipboard}
                truncateUrl={truncateUrl}
                theme={theme}
                onPublish={handleEnableRemote}
                onDisable={handleDisable}
                domainStatus={domainStatus}
              />
            )}

            {activeConnectorProvider === 'codex' && (
              <CliConnectorSection
                displayCommands={codexDisplayCommands}
                loading={installationInfoLoading}
                onCopyCommands={() => {
                  if (codexDisplayCommands.length) {
                    copyToClipboard(codexDisplayCommands.join('\n'));
                  }
                }}
                onLaunch={() => getConnectorHandler('codex')?.()}
                status={getConnectorStatus('codex')}
                launchDisabled={codexCliCommands.length === 0}
                emptyMessage={t('agents.connectors.cli.emptyMessage.codex')}
              />
            )}

            {activeConnectorProvider === 'gemini-code' && (
              <CliConnectorSection
                displayCommands={geminiDisplayCommands}
                loading={installationInfoLoading}
                onCopyCommands={() => {
                  if (geminiDisplayCommands.length) {
                    copyToClipboard(geminiDisplayCommands.join('\n'));
                  }
                }}
                onLaunch={() => getConnectorHandler('gemini-code')?.()}
                status={getConnectorStatus('gemini-code')}
                launchDisabled={geminiCliCommands.length === 0}
                emptyMessage={t('agents.connectors.cli.emptyMessage.geminiCode')}
              />
            )}

            {activeConnectorProvider === 'qwen-code' && (
              <CliConnectorSection
                displayCommands={qwenDisplayCommands}
                loading={installationInfoLoading}
                onCopyCommands={() => {
                  if (qwenDisplayCommands.length) {
                    copyToClipboard(qwenDisplayCommands.join('\n'));
                  }
                }}
                onLaunch={() => getConnectorHandler('qwen-code')?.()}
                status={getConnectorStatus('qwen-code')}
                launchDisabled={qwenCliCommands.length === 0}
                emptyMessage={t('agents.connectors.cli.emptyMessage.qwenCode')}
              />
            )}
          </div>
        </div>
      </DetailSectionCard>
    </div>
  );
}
