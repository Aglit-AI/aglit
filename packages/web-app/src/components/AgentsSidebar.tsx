/**
 * Agents Sidebar - Slide-out panel showing user's agents
 */
import { useEffect, useRef, useState } from 'react';

import { RuntimeApiEndpoint } from '@aglit-ai/types';

import anywhereAccessScreenshot from '../assets/anywhere-access-setup.png';
import { useAuth } from '../hooks/useAuth';
import { useTypedTranslation } from '../i18n';
import { buildTrackedExternalUrl, trackEvent, trackLinkClick } from '../utils/analytics';
import { buildUserChatPath } from '../utils/chatPaths';
import { invokeRemoteRuntime, isRemoteSessionSetupRequiredError } from '../utils/remoteSessionApi';
import { getBuilderContextForAgentId, resolveRootAgentContext } from '../utils/rootAgentContext';
import { AnywhereAccessHint } from './AnywhereAccessHint';
import { AnywhereAccessSetupDialog } from './AnywhereAccessSetupDialog';
import { AlertCircle, Bot as BotIcon, Loader2, X } from './icons';

interface Agent {
  id: string;
  name: string;
  shortDescription: string;
  description: string;
  picture?: string;
  tags?: string[];
  remoteAccessEnabled?: boolean;
  remotePublicChatEnabled?: boolean;
  remotePublicChatUrl?: string | null;
  remotePublicChatDomain?: string | null;
}

interface AgentsSidebarProps {
  isOpen: boolean;
  onClose: () => void;
}

const ROOT_AGENT_ID = 'root-agent';
const DEVICE_SETUP_REQUIRED = 'device_setup_required';

export function AgentsSidebar({ isOpen, onClose }: AgentsSidebarProps) {
  const { t } = useTypedTranslation();
  const { user } = useAuth();
  const [agents, setAgents] = useState<Agent[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showAnywhereAccessDialog, setShowAnywhereAccessDialog] = useState(false);
  const openedAnywhereAccessDialogRef = useRef(false);
  const rootAgentFallback: Agent = {
    id: ROOT_AGENT_ID,
    name: t('webApp.appPortal.rootAgentName'),
    shortDescription: t('webApp.appPortal.rootAgentDescription'),
    description: t('webApp.appPortal.rootAgentDescription'),
  };
  const iosDownloadUrl = buildTrackedExternalUrl(
    'https://apps.apple.com/us/app/aglit-ai/id6754395814',
    {
      campaign: 'mobile_download',
      content: 'agents_sidebar_ios',
    }
  );
  const androidDownloadUrl = buildTrackedExternalUrl(
    'https://play.google.com/store/apps/details?id=ai.aglit.mobile',
    {
      campaign: 'mobile_download',
      content: 'agents_sidebar_android',
    }
  );

  useEffect(() => {
    if (isOpen) {
      loadAgents();
    }
  }, [isOpen]);

  useEffect(() => {
    if (error === DEVICE_SETUP_REQUIRED && !openedAnywhereAccessDialogRef.current) {
      openedAnywhereAccessDialogRef.current = true;
      setShowAnywhereAccessDialog(true);
    }
  }, [error]);

  const loadAgents = async () => {
    try {
      setIsLoading(true);
      setError(null);
      const data = await invokeRemoteRuntime<
        typeof RuntimeApiEndpoint.LIST_AGENTS,
        { success?: boolean; agents?: Agent[] }
      >(RuntimeApiEndpoint.LIST_AGENTS, {
        input: { workspaceId: 'personal' },
      });
      if (data.success) {
        const agentList = Array.isArray(data.agents) ? data.agents : [];
        // With user-level anywhere access, all agents are available
        const hasRoot = agentList.some(agent => agent.id === ROOT_AGENT_ID);
        setAgents(
          hasRoot || agentList.length === 0 ? agentList : [rootAgentFallback, ...agentList]
        );
        return;
      }
      setError(DEVICE_SETUP_REQUIRED);
      setAgents([]);
    } catch (error) {
      console.error('Failed to load agents:', error);
      const status = (error as any)?.status;
      const requiresSetup = isRemoteSessionSetupRequiredError(error);
      const message =
        error instanceof Error ? error.message : t('webApp.appPortal.errors.unableLoadAgents');
      if (requiresSetup) {
        setError(DEVICE_SETUP_REQUIRED);
      } else if (status === 404) {
        setError(DEVICE_SETUP_REQUIRED);
      } else {
        setError(message);
      }
      setAgents([]);
    } finally {
      setIsLoading(false);
    }
  };

  const handleAgentClick = (agent: Agent) => {
    if (!agent.id) {
      return;
    }

    const builderContext = getBuilderContextForAgentId(agent.id);
    if (builderContext) {
      const contextPayload = resolveRootAgentContext(builderContext.contextId);
      const builderPath = buildUserChatPath(ROOT_AGENT_ID, {
        context: contextPayload.sessionContext,
        examplePhraseFilter: contextPayload.examplePhraseTagFilter ?? null,
        mode: 'text',
      });
      window.location.assign(builderPath);
      return;
    }

    // For root-agent, include the 'hero' filter to show hero example phrases (same as desktop home)
    const examplePhraseFilter = agent.id === ROOT_AGENT_ID ? 'hero' : undefined;
    const targetUrl = buildUserChatPath(agent.id, { examplePhraseFilter, mode: 'text' });
    window.location.assign(targetUrl);
  };

  if (!isOpen) return null;

  return (
    <>
      {/* Backdrop */}
      <div
        className="fixed inset-0 bg-black/60 backdrop-blur-sm z-50 transition-opacity"
        onClick={onClose}
      />

      {/* Sidebar */}
      <div className="fixed top-0 left-0 h-full w-full sm:w-96 bg-gradient-to-b from-gray-900 to-black border-r border-blue-400/20 shadow-2xl z-50 flex flex-col">
        {/* Header */}
        <div className="flex items-center justify-between p-6 border-b border-blue-400/20">
          <div className="flex items-center gap-3">
            <BotIcon className="w-5 h-5 text-blue-400" />
            <h2 className="text-xl font-bold text-white">{t('webApp.yourAgents')}</h2>
          </div>
          <button onClick={onClose} className="p-2 hover:bg-gray-800 rounded-lg transition-colors">
            <X className="w-5 h-5 text-gray-400" />
          </button>
        </div>

        {/* Content */}
        <div className="flex-1 overflow-y-auto p-6">
          {isLoading ? (
            <div className="flex items-center justify-center py-16">
              <Loader2 className="w-8 h-8 animate-spin text-blue-400" />
              <span className="ml-3 text-gray-400">{t('webApp.loadingAgents')}</span>
            </div>
          ) : error ? (
            <div className="bg-red-500/10 border border-red-500/20 rounded-lg p-6 text-center">
              <AlertCircle className="w-8 h-8 text-red-400 mx-auto mb-2" />
              {error === DEVICE_SETUP_REQUIRED ? (
                <AnywhereAccessHint onOpenDialog={() => setShowAnywhereAccessDialog(true)}>
                  {t('webApp.sidebar.finishVerification')}
                </AnywhereAccessHint>
              ) : (
                <p className="text-red-400">{error}</p>
              )}
              <button
                onClick={loadAgents}
                className="mt-4 px-4 py-2 bg-red-600 hover:bg-red-700 rounded-lg text-sm transition-colors"
              >
                {t('common.action.retry')}
              </button>
            </div>
          ) : agents.length === 0 ? (
            <div className="text-center py-16">
              <h3 className="text-lg font-semibold text-gray-300 mb-3">
                {t('webApp.noRemoteAgentsFound')}
              </h3>
              <p className="text-sm text-gray-500">
                {t('webApp.sidebar.enableAnywhereAccessHint')}
              </p>
              <p className="text-sm text-gray-500 mt-2">
                <a
                  href={iosDownloadUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={() => {
                    trackEvent('download_click', {
                      platform: 'ios',
                      surface: 'agents_sidebar',
                      asset_type: 'mobile_app',
                    });
                    trackLinkClick('download_navigate', iosDownloadUrl, {
                      platform: 'ios',
                      source: 'app_store',
                    });
                  }}
                  className="text-blue-400 hover:text-blue-300 underline"
                >
                  {t('home.anywhereAccess.downloadApp')}
                </a>
                <span className="mx-1">{t('webApp.or')}</span>
                <a
                  href={androidDownloadUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={() => {
                    trackEvent('download_click', {
                      platform: 'android',
                      surface: 'agents_sidebar',
                      asset_type: 'mobile_app',
                    });
                    trackLinkClick('download_navigate', androidDownloadUrl, {
                      platform: 'android',
                      source: 'play_store',
                    });
                  }}
                  className="text-blue-400 hover:text-blue-300 underline"
                >
                  Android app
                </a>{' '}
                {t('home.anywhereAccess.bestExperience')}
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              {agents.map(agent => (
                <button
                  key={agent.id}
                  onClick={() => handleAgentClick(agent)}
                  className="w-full text-left p-4 rounded-lg border transition-all bg-gray-800/50 border-blue-400/20 hover:border-blue-400/50 hover:bg-gray-800 cursor-pointer"
                >
                  <div className="flex items-start gap-3">
                    {agent.picture ? (
                      <img
                        src={agent.picture}
                        alt={agent.name}
                        className="w-10 h-10 rounded-lg object-cover"
                      />
                    ) : (
                      <div className="w-10 h-10 rounded-lg bg-blue-500/20 flex items-center justify-center text-blue-200 font-semibold text-sm uppercase">
                        {agent.name?.[0] ? agent.name[0].toUpperCase() : 'A'}
                      </div>
                    )}

                    <div className="flex-1 min-w-0">
                      <div className="flex items-center justify-between">
                        <h3 className="font-semibold text-white truncate">{agent.name}</h3>
                      </div>
                      <p className="text-sm text-gray-400 mt-1 line-clamp-3">
                        {agent.shortDescription || agent.description}
                      </p>

                      {agent.tags && agent.tags.length > 0 && (
                        <div className="flex flex-wrap gap-1 mt-2">
                          {agent.tags.slice(0, 3).map((tag, idx) => (
                            <span
                              key={idx}
                              className="text-xs px-2 py-0.5 bg-blue-500/10 text-blue-300 rounded"
                            >
                              {tag}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>
      </div>

      <AnywhereAccessSetupDialog
        isOpen={showAnywhereAccessDialog}
        onClose={() => setShowAnywhereAccessDialog(false)}
        onComplete={() => {
          setShowAnywhereAccessDialog(false);
          void loadAgents();
        }}
        userEmail={user?.email ?? null}
        screenshotSrc={anywhereAccessScreenshot}
      />
    </>
  );
}
