import { AlertCircle, Check, Code, Copy, ExternalLink, Globe, Loader2, Sparkles, X } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';

import api from '../../hooks/api';
import { useDomainSetup, type RemoteAccessResult } from '../../hooks/useDomainSetup';
import { useUserContext } from '../../hooks/useUser';
import { AgentConfig } from '../../shared/types/agent-types';
import { useAgentStore } from '../../stores/agentStore';
import { useAgentStatusStore } from '../../stores/agentStatusStore';
import { copyToClipboard, truncateUrl } from '../../utils/urlUtils';
import { FlexibleTabs } from '../universal/FlexibleTabs';
import { GradientButton } from '../universal/GradientButton';

interface SecureRemoteModalProps {
  agent: AgentConfig;
  isOpen: boolean;
  onClose: () => void;
  onSuccess?: () => void;
}

type ModalStep = 'confirm' | 'setting-up' | 'success' | 'error' | 'disable-confirm' | 'disabling';

type CompanyTab = 'anthropic' | 'openai' | 'google' | 'xai';
type ImplementationType = 'website' | 'sdk';

export function SecureRemoteModal({ agent, isOpen, onClose, onSuccess }: SecureRemoteModalProps) {
  const [currentStep, setCurrentStep] = useState<ModalStep>('confirm');
  const [remoteAccessResult, setRemoteAccessResult] = useState<RemoteAccessResult | null>(null);
  const [activeCompanyTab, setActiveCompanyTab] = useState<CompanyTab>('anthropic');
  const [activeImplementation, setActiveImplementation] = useState<ImplementationType>('website');
  const [pollingTempUrl, setPollingTempUrl] = useState(false);

  // Get user subscription info to determine if they should see trycloudflare URL or permanent domain
  const { subscription } = useUserContext();

  // Get agent status from store
  const agentStatus = useAgentStatusStore(state =>
    agent?.id ? state.getAgentStatus(agent.id) : null
  );
  const { isOnline, lastHeartbeat, remoteAccessEnabled, remoteAccessDomain, trycloudflareUrl } = agentStatus || {
    isOnline: false,
    lastHeartbeat: null,
    remoteAccessEnabled: false,
    remoteAccessDomain: null,
    trycloudflareUrl: null
  };

  // Replace the old startMonitoring/stopMonitoring functions with store operations
  const startMonitoring = useCallback(() => {
    if (agent?.id) {
      useAgentStatusStore.getState().refreshAgent(agent.id);
    }
  }, [agent?.id]); // Remove agentStatusStore from deps - Zustand stores are stable

  const stopMonitoring = useCallback(() => {
    // No specific action needed - the store handles its own state
  }, []);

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

  // Poll for temporary cloudflare URL
  const pollForTempUrl = useCallback(async (agentId: string) => {
    if (pollingTempUrl) return; // Already polling

    setPollingTempUrl(true);
    console.log(`🔄 [Modal] Starting polling for temp URL for agent: ${agentId}`);

    const maxAttempts = 12; // 12 attempts = ~60 seconds (12 * 5sec)
    let attempts = 0;

    const poll = async (): Promise<void> => {
      if (attempts >= maxAttempts) {
        console.log(`⏰ [Modal] Polling timeout for agent: ${agentId}`);
        setPollingTempUrl(false);
        return;
      }

      attempts++;

      try {
        const response = await api.call<{
          success: boolean;
          trycloudflareUrl: string | null;
          isActive: boolean;
          tunnelStatus: string | null;
          message: string;
        }>({
          method: 'GET',
          path: `/remote-access/agent/${agentId}/temp-url`
        });

        if (response.success && response.trycloudflareUrl) {
          console.log(`✅ [Modal] Got temp URL for ${agentId}: ${response.trycloudflareUrl}`);
          // Force re-render by updating the status service hook
          if (agentId) {
            useAgentStatusStore.getState().refreshAgent(agentId);
          }
          setPollingTempUrl(false);

          // Transition to success state for free tier users
          setCurrentStep('success');
          // Update agent store with remote access state (for free tier, we may not have remoteAccessResult)
          if (agent) {
            // For free users, we don't have a permanent domain, but we mark as enabled
            setAgentRemoteAccess(agent.id, true, undefined, undefined);
          }
          onSuccess?.();
          return;
        }

        console.log(`⏳ [Modal] Still waiting for temp URL... attempt ${attempts}/${maxAttempts}`);

        // Continue polling
        setTimeout(poll, 5000); // Wait 5 seconds before next attempt
      } catch (error) {
        console.error(`❌ [Modal] Error polling for temp URL:`, error);
        setTimeout(poll, 5000); // Continue polling even on error
      }
    };

    // Start polling
    poll();
  }, [pollingTempUrl, agent, setAgentRemoteAccess, onSuccess]);

  // Early return if agent is not provided
  if (!agent) {
    return null;
  }

  useEffect(() => {
    if (!isOpen) {
      resetDomainSetup();
      // No need to explicitly stop monitoring - store handles its own state
    } else {
      // Determine initial step based on remote access status from the separate store
      if (remoteAccessEnabled) {
        setCurrentStep('success');
        // Set up existing remote access result
        if (remoteAccessDomain) {
          setRemoteAccessResult({
            domain: remoteAccessDomain,
            subdomain: remoteAccessDomain.split('.')[0],
            publicKey: '', // We don't store public key, but it's not needed for display
          });
        }
        if (agent?.id) {
          useAgentStatusStore.getState().refreshAgent(agent.id);
        }
      } else {
        setCurrentStep('confirm');
      }
    }
  }, [isOpen, remoteAccessEnabled, remoteAccessDomain, resetDomainSetup]);

  useEffect(() => {
    if (domainStatus === 'idle') {
      return;
    }

    if (domainStatus === 'running') {
      setCurrentStep('setting-up');
      return;
    }

    if (domainStatus === 'success') {
      if (agent?.id) {
        useAgentStatusStore.getState().refreshAgent(agent.id);
      }
      const timer = setTimeout(() => {
        // For free tier users, start polling but stay in setting-up state
        if (subscription.tier === 'free') {
          if (agent?.id) {
            useAgentStatusStore.getState().refreshAgent(agent.id);
          }
          pollForTempUrl(agent.id);
          // Stay in setting-up state - pollForTempUrl will change to success when done
        } else {
          // For paid tier users, go to success immediately
          setCurrentStep('success');
          // Update agent store with remote access state
          if (remoteAccessResult && agent) {
            setAgentRemoteAccess(agent.id, true, remoteAccessResult.domain, remoteAccessResult.publicKey);
          }
          onSuccess?.();
        }
      }, 1000);

      return () => {
        clearTimeout(timer);
      };
    }

    if (domainStatus === 'error') {
      setCurrentStep('error');
      // No longer need polling - store fetches fresh data when needed
    }
  }, [domainStatus, onSuccess, remoteAccessResult, agent, setAgentRemoteAccess, subscription.tier, pollForTempUrl]);

  const handleEnableRemote = useCallback(async () => {
    if (domainStatus === 'running') return;
    const result = await setupRemoteAccess();
    if (result) {
      setRemoteAccessResult(result);
    }
  }, [domainStatus, setupRemoteAccess]);

  const handleRetry = useCallback(() => {
    resetDomainSetup();
    setCurrentStep('confirm');
  }, [resetDomainSetup]);

  const handleDisable = useCallback(async () => {
    setCurrentStep('disabling');
    try {
      // Call backend API to unpublish the agent
      const success = await unpublishRemoteAccess();

      if (success) {
        // Update local store after successful API call
        setAgentRemoteAccess(agent.id, false);

        // Refresh agents from backend to ensure state consistency
        await refreshAgents();

        // Stop monitoring since agent is no longer published
        // No longer need polling - store fetches fresh data when needed

        // Close the modal
        onClose();
      } else {
        // If unpublish failed, show error state
        setCurrentStep('error');
      }
    } catch (error) {
      console.error('Failed to disable remote access:', error);
      setCurrentStep('error');
    }
  }, [agent.id, unpublishRemoteAccess, setAgentRemoteAccess, refreshAgents, onClose]);

  const handleClose = useCallback(() => {
    if (currentStep === 'setting-up') return; // Prevent closing during setup
    resetDomainSetup();
    onClose();
  }, [currentStep, onClose, resetDomainSetup]);

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50">
      <div className="bg-white rounded-lg shadow-xl max-w-2xl w-full mx-4">
        {/* Header */}
        <div className="flex items-center justify-between p-6 border-b">
          <div className="flex items-center space-x-3">
            <div className="p-2 bg-blue-100 rounded-lg">
              <Globe className="h-5 w-5 text-blue-600" />
            </div>
            <div>
              <h3 className="text-lg font-semibold text-gray-900">
                {currentStep === 'success' || remoteAccessEnabled ? 'Published Agent' : 'Publish Agent'}
              </h3>
              <p className="text-sm text-gray-500">{agent.name || agent.id}</p>
            </div>
          </div>
          {currentStep !== 'setting-up' && (
            <button
              onClick={handleClose}
              className="text-gray-400 hover:text-gray-600 transition-colors"
            >
              <X className="h-5 w-5" />
            </button>
          )}
        </div>

        {/* Content */}
        <div className="p-6">
          {currentStep === 'confirm' && (
            <div className="space-y-4">
              {subscription.tier === 'free' && (
              <div className="p-4 bg-blue-50 rounded-lg border border-blue-200">
                <div className="flex items-start space-x-3">
                  <Sparkles className="h-5 w-5 text-blue-600 mt-0.5 flex-shrink-0" />
                  <div>
                    <h4 className="font-medium text-blue-900 mb-1">Free Plan - Temporary Endpoint</h4>
                    <p className="text-sm text-blue-800 mb-2">
                      Your agent will be published with a temporary endpoint.
                      Upgrade for a permanent domain.
                    </p>
                    <GradientButton
                      variant="secondary"
                      size="sm"
                      className="text-xs"
                    >
                      Learn about Paid Plans →
                    </GradientButton>
                  </div>
                </div>
              </div>
            )}

              <div className="space-y-2 text-sm text-gray-600">
                <div className="flex items-center space-x-2">
                  <Check className="h-4 w-4 text-green-500" />
                  <span>Creates a secure tunnel to your computer</span>
                </div>
                <div className="flex items-center space-x-2">
                  <Check className="h-4 w-4 text-green-500" />
                  <span>Guarded by OAuth and API Key</span>
                </div>
                <div className="flex items-center space-x-2">
                  <Check className="h-4 w-4 text-green-500" />
                  <span>Creates an MCP compliant server</span>
                </div>
              </div>

              <div className="flex space-x-3 pt-4">
                <button
                  onClick={handleClose}
                  className="flex-1 px-4 py-2 border border-gray-300 rounded-md text-gray-700 hover:bg-gray-50 transition-colors"
                >
                  Cancel
                </button>
                <button
                  onClick={handleEnableRemote}
                  disabled={domainStatus === 'running'}
                  className="flex-1 px-4 py-2 bg-blue-600 text-white rounded-md hover:bg-blue-700 transition-colors disabled:opacity-60 disabled:cursor-not-allowed"
                >
                  {domainStatus === 'running' ? 'Publishing...' : 'Publish'}
                </button>
              </div>
            </div>
          )}

          {currentStep === 'setting-up' && (
            <div className="space-y-6">
              <div className="text-center">
                <div className="mx-auto w-16 h-16 bg-blue-100 rounded-full flex items-center justify-center mb-4">
                  <Loader2 className="h-8 w-8 text-blue-600 animate-spin" />
                </div>
                <h4 className="font-medium text-gray-900 mb-2">Publishing agent</h4>
                <p className="text-sm text-gray-600">
                  {subscription.tier === 'free' && pollingTempUrl
                    ? 'Generating temporary endpoint...'
                    : 'This may take a few moments...'
                  }
                </p>
              </div>

              <div className="space-y-3">
                <div className="flex justify-between text-sm">
                  <span className="text-gray-600">Progress</span>
                  <span className="text-gray-900">{progress}%</span>
                </div>
                <div className="w-full bg-gray-200 rounded-full h-2">
                  <div
                    className="bg-blue-600 h-2 rounded-full transition-all duration-500"
                    style={{ width: `${progress}%` }}
                  />
                </div>
                {statusMessage && (
                  <p className="text-xs text-gray-500 text-center">{statusMessage}</p>
                )}
              </div>
            </div>
          )}

          {currentStep === 'success' && (
            <div className="space-y-6">
              <div className="text-center">
                <p className="text-sm text-gray-600 inline">
                  Your agent is now securely published and accessible by any LLM.
                </p>
              </div>

              {/* Show endpoint information based on user plan and available data */}
              {(remoteAccessResult || trycloudflareUrl || subscription.tier === 'free') && (
                <div className="space-y-4">
                  {/* Show upgrade prompt for free users */}


                  {/* Company Tabs */}
                  <FlexibleTabs
                    tabs={[
                      {
                        id: 'anthropic',
                        name: 'Anthropic',
                        icon: <img src="/anthropic.png" alt="Anthropic" className="w-5 h-5 rounded" />,
                      },
                      {
                        id: 'openai',
                        name: 'OpenAI',
                        icon: <img src="/chat-gpt.png" alt="OpenAI" className="w-5 h-5 rounded" />,
                      },
                      {
                        id: 'google',
                        name: 'Google',
                        icon: <img src="/google.png" alt="Google" className="w-5 h-5 rounded" />,
                      },
                      {
                        id: 'xai',
                        name: 'xAI',
                        icon: <img src="/xai.png" alt="xAI" className="w-5 h-5 rounded" />,
                      },
                    ]}
                    activeTab={activeCompanyTab}
                    onTabChange={tabId => setActiveCompanyTab(tabId as CompanyTab)}
                    variant="pills"
                  />

                  {/* Implementation Pills */}
                  <div className="flex gap-2">
                    <button
                      onClick={() => setActiveImplementation('website')}
                      className={`flex items-center gap-2 px-3 py-1.5 rounded-full text-xs font-medium transition-colors ${
                        activeImplementation === 'website'
                          ? 'bg-blue-100 text-blue-700'
                          : 'bg-gray-100 text-gray-600 hover:bg-gray-200'
                      }`}
                    >
                      <Globe className="h-3 w-3" />
                      Website
                    </button>
                    <button
                      onClick={() => setActiveImplementation('sdk')}
                      className={`flex items-center gap-2 px-3 py-1.5 rounded-full text-xs font-medium transition-colors ${
                        activeImplementation === 'sdk'
                          ? 'bg-blue-100 text-blue-700'
                          : 'bg-gray-100 text-gray-600 hover:bg-gray-200'
                      }`}
                    >
                      <Code className="h-3 w-3" />
                      SDK
                    </button>
                  </div>

                  {/* Content based on company + implementation */}
                  <div className="border border-gray-200 rounded-lg p-4">
                    {activeImplementation === 'website' && (() => {
                      // Determine which URL to show based on user plan and available data
                      const displayUrl = subscription.tier === 'free' && trycloudflareUrl
                        ? `https://${trycloudflareUrl}`
                        : subscription.tier !== 'free' && remoteAccessResult
                        ? `https://${remoteAccessResult.domain}`
                        : subscription.tier !== 'free' && remoteAccessDomain
                        ? `https://${remoteAccessDomain}`
                        : trycloudflareUrl
                        ? `https://${trycloudflareUrl}`
                        : null;

                      const isTemporary = subscription.tier === 'free' && trycloudflareUrl;

                      return displayUrl ? (
                        <div className="space-y-3">
                          <h3 className="text-sm font-semibold text-gray-900">
                            {activeCompanyTab === 'anthropic' && 'Claude MCP Integration'}
                            {activeCompanyTab === 'openai' && 'ChatGPT MCP Integration'}
                            {activeCompanyTab === 'google' && 'Gemini MCP Integration'}
                            {activeCompanyTab === 'xai' && 'Grok MCP Integration'}
                          </h3>

                          <div className={`p-3 rounded-lg border ${
                            isTemporary
                              ? 'bg-yellow-50 border-yellow-200'
                              : 'bg-blue-50 border-blue-200'
                          }`}>
                            <div className="flex items-center justify-between mb-2">
                              <div className="flex items-center space-x-2">
                                <Globe className={`h-4 w-4 ${
                                  isTemporary ? 'text-yellow-600' : 'text-blue-600'
                                }`} />
                                <span className={`text-sm font-medium ${
                                  isTemporary ? 'text-yellow-900' : 'text-blue-900'
                                }`}>
                                  {isTemporary ? 'Temporary MCP Endpoint' : 'MCP Endpoint'}
                                </span>
                                {isTemporary && (
                                  <span className="text-xs bg-yellow-200 text-yellow-800 px-2 py-0.5 rounded-full">
                                    Changes on restart
                                  </span>
                                )}
                              </div>
                              <div className="flex items-center space-x-2">
                                <button
                                  onClick={() => copyToClipboard(displayUrl)}
                                  className={`px-2 py-1 text-xs rounded hover:opacity-80 transition-colors ${
                                    isTemporary
                                      ? 'bg-yellow-100 text-yellow-700'
                                      : 'bg-blue-100 text-blue-700'
                                  }`}
                                  title="Copy MCP URL"
                                >
                                  <Copy className="h-3 w-3 inline mr-1" />
                                  Copy
                                </button>
                                <button
                                  onClick={() => window.open(displayUrl, '_blank')}
                                  className={`px-2 py-1 text-xs rounded hover:opacity-80 transition-colors ${
                                    isTemporary
                                      ? 'bg-yellow-100 text-yellow-700'
                                      : 'bg-blue-100 text-blue-700'
                                  }`}
                                  title="Open in browser"
                                >
                                  <ExternalLink className="h-3 w-3 inline mr-1" />
                                  Visit
                                </button>
                              </div>
                            </div>
                            <div
                              className={`px-3 py-2 rounded font-mono text-sm cursor-pointer hover:opacity-80 transition-colors ${
                                isTemporary
                                  ? 'bg-yellow-100 text-yellow-800'
                                  : 'bg-blue-100 text-blue-800'
                              }`}
                              onClick={() => copyToClipboard(displayUrl)}
                              title={`Click to copy: ${displayUrl}`}
                            >
                              <span>
                                {truncateUrl(displayUrl, 50)}
                              </span>
                            </div>
                            <p className={`text-xs mt-2 ${
                              isTemporary ? 'text-yellow-600' : 'text-blue-600'
                            }`}>
                              {activeCompanyTab === 'anthropic' && 'Configure in Claude Desktop settings under Model Context Protocol'}
                              {activeCompanyTab === 'openai' && 'Add to your ChatGPT MCP server configurations'}
                              {activeCompanyTab === 'google' && 'Configure in Gemini API MCP settings'}
                              {activeCompanyTab === 'xai' && 'Add to your Grok MCP server list'}
                              {isTemporary && ' • Note: This URL is temporary and will change when your agent restarts.'}
                            </p>
                          </div>
                        </div>
                      ) : (
                        <div className="text-center text-gray-500">
                          <p>
                            {subscription.tier === 'free'
                              ? 'Generating temporary endpoint... This may take a moment.'
                              : 'No endpoint available yet. Please try publishing again.'
                            }
                          </p>
                        </div>
                      );
                    })()}

                    {activeImplementation === 'sdk' && (() => {
                      // Determine which URL to show based on user plan and available data
                      const displayUrl = subscription.tier === 'free' && trycloudflareUrl
                        ? `https://${trycloudflareUrl}`
                        : subscription.tier !== 'free' && remoteAccessResult
                        ? `https://${remoteAccessResult.domain}`
                        : subscription.tier !== 'free' && remoteAccessDomain
                        ? `https://${remoteAccessDomain}`
                        : trycloudflareUrl
                        ? `https://${trycloudflareUrl}`
                        : null;

                      const isTemporary = subscription.tier === 'free' && trycloudflareUrl;

                      return displayUrl ? (
                        <div className="space-y-3">
                          <h3 className="text-sm font-semibold text-gray-900">
                            {activeCompanyTab === 'anthropic' && 'Anthropic SDK Integration'}
                            {activeCompanyTab === 'openai' && 'OpenAI SDK Integration'}
                            {activeCompanyTab === 'google' && 'Google AI SDK Integration'}
                            {activeCompanyTab === 'xai' && 'xAI SDK Integration'}
                          </h3>

                          {/* SDK Code Example */}
                          <div>
                            <div className="flex items-center justify-between mb-2">
                              <span className="text-xs font-semibold text-gray-700">
                                {activeCompanyTab === 'anthropic' && 'npm install @anthropic-ai/sdk'}
                                {activeCompanyTab === 'openai' && 'npm install openai'}
                                {activeCompanyTab === 'google' && 'npm install @google-ai/generative-ai'}
                                {activeCompanyTab === 'xai' && 'npm install @xai/sdk'}
                              </span>
                              <button
                                onClick={() => {
                                  const installCmd = activeCompanyTab === 'anthropic' ? 'npm install @anthropic-ai/sdk' :
                                                    activeCompanyTab === 'openai' ? 'npm install openai' :
                                                    activeCompanyTab === 'google' ? 'npm install @google-ai/generative-ai' :
                                                    'npm install @xai/sdk';
                                  copyToClipboard(installCmd);
                                }}
                                className="px-2 py-1 text-xs bg-blue-100 text-blue-700 rounded hover:bg-blue-200 transition-colors"
                              >
                                Copy
                              </button>
                            </div>

                            <div className="flex items-center justify-between mb-2">
                              <span className="text-xs font-semibold text-gray-700">Node.js Example</span>
                              <button
                                onClick={() => {
                                  const agentIdSanitized = agent.id.replace(/[^a-zA-Z0-9_-]/g, '-');

                                  const codeExample = activeCompanyTab === 'anthropic'
                                    ? `import Anthropic from '@anthropic-ai/sdk';\nconst client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY! });\nconst response = await client.beta.tools.messages.create({\n  model: 'claude-3-7-sonnet-20250219',\n  betas: ['mcp-tool-use-2025-02-12'],\n  tools: [{ type: 'mcp', name: '${agentIdSanitized}', server: { type: 'http', url: '${displayUrl}' } }],\n  messages: [{ role: 'user', content: 'List your tools.' }],\n});`
                                    : activeCompanyTab === 'openai'
                                    ? `import OpenAI from 'openai';\nconst client = new OpenAI({ apiKey: process.env.OPENAI_API_KEY! });\nconst response = await client.responses.create({\n  model: 'gpt-4.1-mini',\n  input: 'List your tools.',\n  tools: [{ type: 'mcp', name: '${agentIdSanitized}', server: { url: '${displayUrl}', transport: 'http' } }],\n});`
                                    : activeCompanyTab === 'google'
                                    ? `import { GoogleGenerativeAI } from '@google-ai/generative-ai';\nconst genAI = new GoogleGenerativeAI(process.env.GOOGLE_API_KEY!);\nconst model = genAI.getGenerativeModel({\n  model: 'gemini-2.0-flash',\n  tools: [{ type: 'mcp', name: '${agentIdSanitized}', server: { url: '${displayUrl}', transport: 'http' } }],\n});\nconst result = await model.generateContent('List your tools.');`
                                    : `import Xai from 'xai';\nconst client = new Xai({ apiKey: process.env.XAI_API_KEY! });\nconst response = await client.responses.create({\n  model: 'grok-2-latest',\n  input: 'List your tools.',\n  tools: [{ type: 'mcp', name: '${agentIdSanitized}', server: { url: '${displayUrl}', transport: 'http' } }],\n});`;

                                  copyToClipboard(codeExample);
                                }}
                                className="px-2 py-1 text-xs bg-blue-100 text-blue-700 rounded hover:bg-blue-200 transition-colors"
                              >
                                Copy
                              </button>
                            </div>

                            <pre className={`text-xs text-gray-800 border border-gray-200 rounded-lg px-3 py-2 whitespace-pre overflow-x-auto max-h-32 ${
                              isTemporary ? 'bg-yellow-50' : 'bg-gray-50'
                            }`}>
                              {activeCompanyTab === 'anthropic' &&
`import Anthropic from '@anthropic-ai/sdk';
const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY! });
const response = await client.beta.tools.messages.create({
  model: 'claude-3-7-sonnet-20250219',
  betas: ['mcp-tool-use-2025-02-12'],
  tools: [{ type: 'mcp', name: '${agent.id.replace(/[^a-zA-Z0-9_-]/g, '-')}', server: { type: 'http', url: '${displayUrl}' } }],
  messages: [{ role: 'user', content: 'List your tools.' }],
});`}

                              {activeCompanyTab === 'openai' &&
`import OpenAI from 'openai';
const client = new OpenAI({ apiKey: process.env.OPENAI_API_KEY! });
const response = await client.responses.create({
  model: 'gpt-4.1-mini',
  input: 'List your tools.',
  tools: [{ type: 'mcp', name: '${agent.id.replace(/[^a-zA-Z0-9_-]/g, '-')}', server: { url: '${displayUrl}', transport: 'http' } }],
});`}

                              {activeCompanyTab === 'google' &&
`import { GoogleGenerativeAI } from '@google-ai/generative-ai';
const genAI = new GoogleGenerativeAI(process.env.GOOGLE_API_KEY!);
const model = genAI.getGenerativeModel({
  model: 'gemini-2.0-flash',
  tools: [{ type: 'mcp', name: '${agent.id.replace(/[^a-zA-Z0-9_-]/g, '-')}', server: { url: '${displayUrl}', transport: 'http' } }],
});
const result = await model.generateContent('List your tools.');`}

                              {activeCompanyTab === 'xai' &&
`import Xai from 'xai';
const client = new Xai({ apiKey: process.env.XAI_API_KEY! });
const response = await client.responses.create({
  model: 'grok-2-latest',
  input: 'List your tools.',
  tools: [{ type: 'mcp', name: '${agent.id.replace(/[^a-zA-Z0-9_-]/g, '-')}', server: { url: '${displayUrl}', transport: 'http' } }],
});`}
                            </pre>

                            <p className={`text-xs mt-2 ${
                              isTemporary ? 'text-yellow-600' : 'text-gray-600'
                            }`}>
                              {activeCompanyTab === 'anthropic' && 'Enable the Claude MCP beta for your workspace before using this sample.'}
                              {activeCompanyTab === 'openai' && 'Requires openai@4.56.0+ for Responses API MCP support with OPENAI_API_KEY set.'}
                              {activeCompanyTab === 'google' && 'Gemini MCP bindings are in preview; confirm the SDK release you install.'}
                              {activeCompanyTab === 'xai' && 'Grok MCP support is evolving; adjust method names to the SDK build you use.'}
                              {isTemporary && ' Note: This endpoint is temporary and will change when your agent restarts.'}
                            </p>
                          </div>
                        </div>
                      ) : (
                        <div className="text-center text-gray-500">
                          <p>
                            {subscription.tier === 'free'
                              ? 'Generating temporary endpoint... This may take a moment.'
                              : 'No endpoint available yet. Please try publishing again.'
                            }
                          </p>
                        </div>
                      );
                    })()}
                  </div>
                </div>
              )}

              {isOnline && (
                <div className="p-3 bg-green-50 rounded-lg">
                  <div className="flex items-center space-x-2">
                    <div className="w-2 h-2 bg-green-500 rounded-full animate-pulse"></div>
                    <span className="text-sm font-medium text-green-800">Agent is online</span>
                  </div>
                  {lastHeartbeat && (
                    <p className="text-xs text-green-600 mt-1">
                      Last seen: {new Date(lastHeartbeat).toLocaleTimeString()}
                    </p>
                  )}
                </div>
              )}

              <div className="flex space-x-3">
                <button
                  onClick={handleDisable}
                  className="flex-1 px-4 py-2 bg-red-100 text-red-700 rounded-md hover:bg-red-200 transition-colors"
                >
                  Unpublish
                </button>
                <button
                  onClick={handleClose}
                  className="flex-1 px-4 py-2 bg-blue-600 text-white rounded-md hover:bg-blue-700 transition-colors"
                >
                  Done
                </button>
              </div>
            </div>
          )}

          {currentStep === 'disabling' && (
            <div className="space-y-6">
              <div className="text-center">
                <div className="mx-auto w-16 h-16 bg-red-100 rounded-full flex items-center justify-center mb-4">
                  <Loader2 className="h-8 w-8 text-red-600 animate-spin" />
                </div>
                <h4 className="font-medium text-gray-900 mb-2">Unpublishing agent</h4>
                <p className="text-sm text-gray-600">Taking your agent offline...</p>
              </div>
            </div>
          )}

          {currentStep === 'error' && (
            <div className="space-y-4">
              <div className="text-center">
                <div className="mx-auto w-16 h-16 bg-red-100 rounded-full flex items-center justify-center mb-4">
                  <AlertCircle className="h-8 w-8 text-red-600" />
                </div>
                <h4 className="font-medium text-gray-900 mb-2">
                  {error?.includes('Rate limited') ? 'Rate limited' : 'Setup failed'}
                </h4>
                <p className="text-sm text-gray-600 mb-4">
                  {error?.includes('Rate limited')
                    ? 'Too many requests have been made recently. Please wait before trying again to avoid overloading the verification service.'
                    : error?.includes('Registration failed')
                    ? 'The domain registration service is temporarily unavailable. This usually resolves quickly.'
                    : error?.includes('Tunnel setup failed')
                    ? 'Your agent was published successfully, but the tunnel connection failed. You can try refreshing or the tunnel may reconnect automatically.'
                    : error || 'An unexpected error occurred while setting up remote access.'
                  }
                </p>
                {error?.includes('Rate limited') && (
                  <div className="bg-blue-50 border border-blue-200 rounded-md p-3 mb-4">
                    <p className="text-xs text-blue-700">
                      💡 <strong>Tip:</strong> Rate limiting protects the service from overload.
                      The wait time increases with repeated attempts, so waiting longer before retrying helps.
                    </p>
                  </div>
                )}
              </div>

              <div className="flex space-x-3">
                <button
                  onClick={handleClose}
                  className="flex-1 px-4 py-2 border border-gray-300 rounded-md text-gray-700 hover:bg-gray-50 transition-colors"
                >
                  Cancel
                </button>
                <button
                  onClick={handleRetry}
                  className="flex-1 px-4 py-2 bg-blue-600 text-white rounded-md hover:bg-blue-700 transition-colors"
                >
                  Try Again
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
