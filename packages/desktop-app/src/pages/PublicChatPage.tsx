import { useEffect, useState } from 'react';

import { AgentConfig } from '@aglit-ai/types';

import { AgentSessionDialog } from '../components/AgentSessionDialog';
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

  // Load agent info on mount
  useEffect(() => {
    const loadAgent = async () => {
      try {
        setIsInitializing(true);
        // Extract agent ID from URL query parameter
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
  }, []);

  if (isInitializing) {
    return (
      <div className="h-screen w-full flex items-center justify-center bg-gradient-to-br from-slate-50 to-blue-50 dark:from-slate-900 dark:to-blue-950">
        <div className="text-center space-y-4">
          <div className="w-12 h-12 mx-auto border-4 border-blue-500 border-t-transparent rounded-full animate-spin"></div>
          <p className="text-neutral-600 dark:text-neutral-400">Loading chat interface...</p>
        </div>
      </div>
    );
  }

  if (error || !agent || !agentId) {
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
    <div className="h-screen w-full">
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
    </div>
  );
}
