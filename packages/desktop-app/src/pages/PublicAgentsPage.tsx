/**
 * Public Agents Page
 *
 * Displays all user agents in a public web interface.
 * Requires authentication, paid plan, and full remote access enabled.
 *
 * Features:
 * - Login button (top left)
 * - Navigation to agents/chats (top right)
 * - Agent cards with example phrases
 * - Click to launch agent in PublicChatPage
 */

import { useEffect, useState, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import api from '@/hooks/api';
import { useAuth } from '@/hooks/useAuth';
import { useUserContext } from '@/hooks/useUser';
import { getAssetPath } from '@/utils/assets';
import { Sparkles, LogIn, MessageSquare, Grid3x3, AlertCircle, Loader2, Lock } from 'lucide-react';

interface PublicAgent {
  id: string;
  name: string;
  shortDescription?: string;
  description?: string;
  picture?: string;
  tags?: string[];
  examplePhrases?: Array<{ phrase: string }>;
  version?: number;
  remoteAccessEnabled?: boolean;
  remoteAccessDomain?: string;
}

interface PublicAgentsResponse {
  success: boolean;
  agents: PublicAgent[];
  totalCount: number;
  userEmail: string;
}

export function PublicAgentsPage() {
  const navigate = useNavigate();
  const { user, signIn, signOut } = useAuth();
  const { subscription } = useUserContext();

  const [agents, setAgents] = useState<PublicAgent[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [canAccessPublicAPIs, setCanAccessPublicAPIs] = useState(false);

  // Check if user can access public APIs
  useEffect(() => {
    checkAccess();
  }, [user, subscription]);

  // Load agents
  useEffect(() => {
    if (canAccessPublicAPIs) {
      loadAgents();
    }
  }, [canAccessPublicAPIs]);

  const checkAccess = async () => {
    if (!user) {
      setCanAccessPublicAPIs(false);
      setIsLoading(false);
      return;
    }

    try {
      const response = await api.call<{
        success: boolean;
        canAccessPublicAPIs: boolean;
        hasPaidPlan: boolean;
        hasRemoteAccessEnabled: boolean;
        currentPlan: string;
      }>({
        method: 'GET',
        path: '/user/settings/can-access-public-apis',
      });

      setCanAccessPublicAPIs(response.canAccessPublicAPIs);
    } catch (err) {
      console.error('Failed to check public API access:', err);
      setCanAccessPublicAPIs(false);
    }
  };

  const loadAgents = async () => {
    try {
      setIsLoading(true);
      setError(null);

      const response = await api.call<PublicAgentsResponse>({
        method: 'GET',
        path: '/public/agents',
      });

      if (response.success) {
        setAgents(response.agents);
      }
    } catch (err: any) {
      console.error('Failed to load public agents:', err);
      setError(err.message || 'Failed to load agents');
    } finally {
      setIsLoading(false);
    }
  };

  const handleAgentClick = useCallback((agentId: string) => {
    navigate(`/public-chat?agentId=${agentId}`);
  }, [navigate]);

  const handleExamplePhraseClick = useCallback((agentId: string, phrase: string) => {
    navigate(`/public-chat?agentId=${agentId}&message=${encodeURIComponent(phrase)}`);
  }, [navigate]);

  // Render login prompt if not authenticated
  if (!user) {
    return (
      <div className="min-h-screen bg-gradient-to-b from-gray-900 to-black text-white flex flex-col">
        {/* Header */}
        <header className="border-b border-gray-800 bg-gray-900/50 backdrop-blur-sm">
          <div className="container mx-auto px-4 py-4 flex items-center justify-between">
            {/* Left: Login button */}
            <button
              onClick={signIn}
              className="flex items-center space-x-2 px-4 py-2 bg-blue-600 hover:bg-blue-700 rounded-lg transition-colors"
            >
              <LogIn className="w-4 h-4" />
              <span>Sign In</span>
            </button>

            {/* Right: Logo/Title */}
            <div className="flex items-center space-x-2">
              <Sparkles className="w-6 h-6 text-blue-400" />
              <h1 className="text-xl font-bold">Public Agents</h1>
            </div>
          </div>
        </header>

        {/* Content */}
        <div className="flex-1 flex items-center justify-center p-8">
          <div className="text-center max-w-md">
            <Lock className="w-16 h-16 text-gray-600 mx-auto mb-4" />
            <h2 className="text-2xl font-bold mb-2">Authentication Required</h2>
            <p className="text-gray-400 mb-6">
              Please sign in to view public agents.
            </p>
            <button
              onClick={signIn}
              className="px-6 py-3 bg-blue-600 hover:bg-blue-700 rounded-lg transition-colors font-medium"
            >
              Sign In with Google
            </button>
          </div>
        </div>
      </div>
    );
  }

  // Render access denied if user doesn't have permissions
  if (!isLoading && !canAccessPublicAPIs) {
    return (
      <div className="min-h-screen bg-gradient-to-b from-gray-900 to-black text-white flex flex-col">
        {/* Header */}
        <header className="border-b border-gray-800 bg-gray-900/50 backdrop-blur-sm">
          <div className="container mx-auto px-4 py-4 flex items-center justify-between">
            <div className="flex items-center space-x-2">
              <Sparkles className="w-6 h-6 text-blue-400" />
              <h1 className="text-xl font-bold">Public Agents</h1>
            </div>
            <div className="flex items-center space-x-4">
              <span className="text-sm text-gray-400">{user.email}</span>
              <button
                onClick={signOut}
                className="px-3 py-1.5 text-sm text-gray-400 hover:text-white transition-colors"
              >
                Sign Out
              </button>
            </div>
          </div>
        </header>

        {/* Content */}
        <div className="flex-1 flex items-center justify-center p-8">
          <div className="text-center max-w-md">
            <AlertCircle className="w-16 h-16 text-amber-400 mx-auto mb-4" />
            <h2 className="text-2xl font-bold mb-2">Access Denied</h2>
            <p className="text-gray-400 mb-6">
              This feature requires a paid plan and full remote access to be enabled.
            </p>
            <a
              href="/settings"
              className="inline-block px-6 py-3 bg-blue-600 hover:bg-blue-700 rounded-lg transition-colors font-medium"
            >
              Go to Settings
            </a>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-gradient-to-b from-gray-900 to-black text-white flex flex-col">
      {/* Header */}
      <header className="border-b border-gray-800 bg-gray-900/50 backdrop-blur-sm sticky top-0 z-50">
        <div className="container mx-auto px-4 py-4 flex items-center justify-between">
          {/* Left: User Info */}
          <div className="flex items-center space-x-4">
            <Sparkles className="w-6 h-6 text-blue-400" />
            <span className="text-sm text-gray-400">{user?.email}</span>
          </div>

          {/* Right: Navigation */}
          <div className="flex items-center space-x-4">
            <button
              onClick={() => navigate('/public-agents')}
              className="flex items-center space-x-2 px-3 py-2 bg-blue-600 rounded-lg text-sm font-medium"
            >
              <Grid3x3 className="w-4 h-4" />
              <span>Agents</span>
            </button>
            <button
              onClick={() => navigate('/public-chats')}
              className="flex items-center space-x-2 px-3 py-2 bg-gray-700 hover:bg-gray-600 rounded-lg text-sm font-medium transition-colors"
            >
              <MessageSquare className="w-4 h-4" />
              <span>Chats</span>
            </button>
            <button
              onClick={signOut}
              className="px-3 py-1.5 text-sm text-gray-400 hover:text-white transition-colors"
            >
              Sign Out
            </button>
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="flex-1 container mx-auto px-4 py-8">
        {isLoading ? (
          <div className="flex items-center justify-center py-16">
            <Loader2 className="w-8 h-8 animate-spin text-blue-400" />
            <span className="ml-3 text-gray-400">Loading agents...</span>
          </div>
        ) : error ? (
          <div className="bg-red-500/10 border border-red-500/20 rounded-lg p-6 text-center">
            <AlertCircle className="w-8 h-8 text-red-400 mx-auto mb-2" />
            <p className="text-red-400">{error}</p>
            <button
              onClick={loadAgents}
              className="mt-4 px-4 py-2 bg-red-600 hover:bg-red-700 rounded-lg text-sm transition-colors"
            >
              Retry
            </button>
          </div>
        ) : (
          <>
            <h1 className="text-3xl font-bold mb-8">Your Public Agents</h1>
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
              {agents.map((agent) => (
                <AgentCard
                  key={agent.id}
                  agent={agent}
                  onCardClick={() => handleAgentClick(agent.id)}
                  onPhraseClick={(phrase) => handleExamplePhraseClick(agent.id, phrase)}
                />
              ))}
            </div>

            {agents.length === 0 && (
              <div className="text-center py-16">
                <Grid3x3 className="w-16 h-16 text-gray-600 mx-auto mb-4" />
                <h2 className="text-xl font-semibold text-gray-400 mb-2">No Agents Found</h2>
                <p className="text-gray-500">Create some agents to see them here.</p>
              </div>
            )}
          </>
        )}
      </main>
    </div>
  );
}

// Agent Card Component
interface AgentCardProps {
  agent: PublicAgent;
  onCardClick: () => void;
  onPhraseClick: (phrase: string) => void;
}

function AgentCard({ agent, onCardClick, onPhraseClick }: AgentCardProps) {
  const [currentPhraseIndex, setCurrentPhraseIndex] = useState(0);

  useEffect(() => {
    if (!agent.examplePhrases || agent.examplePhrases.length <= 1) return;

    const interval = setInterval(() => {
      setCurrentPhraseIndex((prev) => (prev + 1) % agent.examplePhrases!.length);
    }, 5000);

    return () => clearInterval(interval);
  }, [agent.examplePhrases]);

  const currentPhrase = agent.examplePhrases?.[currentPhraseIndex];

  return (
    <div className="bg-gray-800/50 border border-gray-700 rounded-lg p-6 hover:border-blue-500/50 transition-all cursor-pointer group">
      <div onClick={onCardClick}>
        {/* Avatar */}
        <div className="w-16 h-16 rounded-lg bg-gradient-to-br from-blue-500 to-purple-600 flex items-center justify-center mb-4 group-hover:scale-105 transition-transform">
          {agent.picture ? (
            <img src={getAssetPath(agent.picture)} alt={agent.name} className="w-full h-full rounded-lg object-cover" />
          ) : (
            <Sparkles className="w-8 h-8 text-white" />
          )}
        </div>

        {/* Name & Description */}
        <h3 className="text-lg font-semibold text-white mb-2">{agent.name}</h3>
        {agent.shortDescription && (
          <p className="text-sm text-gray-400 mb-4 line-clamp-2">{agent.shortDescription}</p>
        )}

        {/* Tags */}
        {agent.tags && agent.tags.length > 0 && (
          <div className="flex flex-wrap gap-2 mb-4">
            {agent.tags.slice(0, 3).map((tag, idx) => (
              <span key={idx} className="px-2 py-1 bg-blue-500/10 text-blue-400 text-xs rounded">
                {tag}
              </span>
            ))}
          </div>
        )}
      </div>

      {/* Example Phrase */}
      {currentPhrase && (
        <button
          onClick={(e) => {
            e.stopPropagation();
            onPhraseClick(currentPhrase.phrase);
          }}
          className="w-full text-left text-xs italic text-blue-300/70 hover:text-blue-300 hover:underline transition-colors mt-2"
        >
          "{currentPhrase.phrase}"
        </button>
      )}

      {/* Launch Button */}
      <button
        onClick={(e) => {
          e.stopPropagation();
          onCardClick();
        }}
        className="w-full mt-4 px-4 py-2 bg-blue-600 hover:bg-blue-700 rounded-lg text-sm font-medium transition-colors"
      >
        Launch
      </button>
    </div>
  );
}
