import { useEffect, useState } from 'react';

import { AgentConfig } from '@aglit-ai/types';

import { ApiKeyLoginDialog } from '../components/ApiKeyLoginDialog';
import { AgentSessionDialog } from '../components/session-viewer/AgentSessionDialog';
import api from '../hooks/api';

/**
 * PublicChatPage - A full-screen, mobile-friendly chat interface for public agents
 * This reuses the AgentSessionDialog component but renders it in a standalone page context
 */
export function PublicChatPage() {
  const [agent, setAgent] = useState<AgentConfig | null>(null);
  const [isInitializing, setIsInitializing] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [agentId, setAgentId] = useState<string | null>(null);
  const [isAuthenticated, setIsAuthenticated] = useState(false);
  const [showLoginDialog, setShowLoginDialog] = useState(false);

  // Check for injected config first (always available, even without auth)
  useEffect(() => {
    const injectedAgentId = (window as any).__AGENT_ID__;
    const injectedAgentConfig = (window as any).__AGENT_CONFIG__;

    if (injectedAgentId && injectedAgentConfig) {
      console.log('Using injected agent config for public chat:', injectedAgentId);
      setAgentId(injectedAgentId);
      setAgent(injectedAgentConfig as AgentConfig);
    }
  }, []);

  // Check for API key on mount
  useEffect(() => {
    const isPublicChatMode = (window as any).__PUBLIC_CHAT_MODE__;

    if (isPublicChatMode) {
      const apiKey = sessionStorage.getItem('apiKey');
      if (apiKey) {
        setIsAuthenticated(true);
        setIsInitializing(false);
      } else {
        setShowLoginDialog(true);
        setIsInitializing(false);
      }
    } else {
      // Not in public chat mode, no auth required
      setIsAuthenticated(true);
      setIsInitializing(false);
    }
  }, []);

  // Load agent info from API if not injected (fallback)
  useEffect(() => {
    if (!isAuthenticated) return;
    if (agent) return; // Already have agent from injection

    const loadAgent = async () => {
      try {
        setIsInitializing(true);

        // Fallback: Extract agent ID from URL query parameter
        const urlParams = new URLSearchParams(window.location.search);
        const id = urlParams.get('agent') || 'default';
        setAgentId(id);

        const response = await api.call<AgentConfig>({
          method: 'GET',
          path: `/agents/${id}`,
        });

        setAgent(response);
        setIsInitializing(false);
      } catch (error) {
        console.error('Failed to load agent:', error);
        setError('Failed to load chat interface. Please check the URL and try again.');
        setIsInitializing(false);
      }
    };

    loadAgent();
  }, [isAuthenticated, agent]);

  const handleLoginSuccess = (apiKey: string) => {
    setShowLoginDialog(false);
    setIsAuthenticated(true);
  };

  // Show loading only if we're initializing AND not showing login dialog
  if (isInitializing && !showLoginDialog) {
    return (
      <div className="h-screen w-full flex items-center justify-center bg-gradient-to-br from-slate-50 to-blue-50 dark:from-slate-900 dark:to-blue-950">
        <div className="text-center space-y-4">
          <div className="w-12 h-12 mx-auto border-4 border-blue-500 border-t-transparent rounded-full animate-spin"></div>
          <p className="text-neutral-600 dark:text-neutral-400">Loading chat interface...</p>
        </div>
      </div>
    );
  }

  // Show error only if we have an error OR (no agent/agentId AND not showing login dialog AND not initializing)
  if (error || ((!agent || !agentId) && !showLoginDialog && !isInitializing)) {
    return (
      <div className="h-screen w-full flex items-center justify-center bg-gradient-to-br from-slate-50 to-blue-50 dark:from-slate-900 dark:to-blue-950">
        <div className="text-center space-y-4 max-w-md mx-auto px-4">
          <div className="w-12 h-12 mx-auto bg-red-100 dark:bg-red-900/20 rounded-full flex items-center justify-center">
            <span className="text-2xl">⚠️</span>
          </div>
          <h1 className="text-xl font-semibold text-neutral-900 dark:text-neutral-100">
            Failed to Load
          </h1>
          <p className="text-sm text-neutral-600 dark:text-neutral-400">
            {error || 'Agent not found'}
          </p>
        </div>
      </div>
    );
  }

  // Render the session dialog in always-open mode, full screen
  return (
    <div className="h-screen w-full overflow-hidden">
      {/* API Key Login Dialog */}
      <ApiKeyLoginDialog isOpen={showLoginDialog} onSuccess={handleLoginSuccess} />

      {/* Only render AgentSessionDialog after authentication */}
      {isAuthenticated && agent && agentId && (
        <>
          <AgentSessionDialog
            isOpen={true}
            onClose={() => {
              // In public mode, closing just reloads or goes nowhere
              // Optionally redirect to a landing page
            }}
            agentId={agentId}
            provider="claude"
            initialMessage=""
            autoLaunch={false}
            onAutoLaunchComplete={() => {}}
            shouldPrefillInitialMessage={false}
            initialSession={null}
            messagePlaceholder="Type your message..."
            // Override modal styles to make it fullscreen
            enhancementTarget={null}
          />
          <style>{`
        /* Override AgentSessionDialog modal styles for full-screen in public chat */
        [role="dialog"] {
          max-height: 100vh !important;
          height: 100vh !important;
          max-width: 100vw !important;
          width: 100vw !important;
          margin: 0 !important;
          border-radius: 0 !important;
        }
        /* Ensure the dialog content takes full height */
        [role="dialog"] > div {
          height: 100% !important;
          max-height: 100vh !important;
        }
      `}</style>
        </>
      )}
    </div>
  );
}
