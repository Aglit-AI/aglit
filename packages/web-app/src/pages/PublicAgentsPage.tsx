/**
 * Public Agents Page (app.aglit.ai)
 *
 * Displays all user agents via OAuth-protected proxy.
 * Accessed at app.aglit.ai/agents
 *
 * Architecture:
 * - OAuth cookies set ONLY on app.aglit.ai (never on aglit.ai)
 * - Calls /api/users/agents-proxy which validates OAuth and proxies to user's desktop
 * - Worker looks up user's tunnel URL from KV and proxies request
 *
 * Features:
 * - Login button (top left)
 * - Navigation to agents/chats (top right)
 * - Agent cards with example phrases
 * - Click to launch agent in chat
 */

import { useEffect, useState, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../hooks/useAuth';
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
  const { user, signIn, signOut, checkAuth } = useAuth();

  const [agents, setAgents] = useState<PublicAgent[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Handle OAuth callback
  useEffect(() => {
    const handleOAuthCallback = async () => {
      const params = new URLSearchParams(window.location.search);
      const code = params.get('code');
      const state = params.get('state');

      if (code && state) {
        try {
          // Verify state
          const savedState = localStorage.getItem('oauth_state');
          if (savedState !== state) {
            console.error('Invalid OAuth state');
            return;
          }

          // Exchange code for tokens via worker
          const response = await fetch('https://api.aglit.ai/users/oauth/callback', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
            },
            credentials: 'include', // Include cookies
            body: JSON.stringify({ code, state }),
          });

          if (response.ok) {
            const data = await response.json();
            if (data.access_token) {
              localStorage.setItem('google_access_token', data.access_token);
            }
            localStorage.removeItem('oauth_state');

            // Clean up URL
            window.history.replaceState({}, document.title, window.location.pathname);

            // Check auth status
            checkAuth();
          }
        } catch (error) {
          console.error('OAuth callback error:', error);
        }
      }
    };

    handleOAuthCallback();
  }, [checkAuth]);

  // Load agents when user is authenticated
  useEffect(() => {
    if (user) {
      loadAgents();
    } else {
      setIsLoading(false);
    }
  }, [user]);

  const loadAgents = async () => {
    try {
      setIsLoading(true);
      setError(null);

      // Call OAuth-protected proxy endpoint
      // Worker validates OAuth, looks up tunnel URL, and proxies to user's desktop
      const response = await fetch('https://api.aglit.ai/users/me/agents', {
        method: 'GET',
        headers: {
          'Content-Type': 'application/json',
          // OAuth token is sent via cookies on app.aglit.ai domain
        },
        credentials: 'include', // Include cookies
      });

      if (!response.ok) {
        throw new Error(`HTTP ${response.status}: ${response.statusText}`);
      }

      const data: PublicAgentsResponse = await response.json();

      if (data.success) {
        setAgents(data.agents);
      }
    } catch (err: any) {
      console.error('Failed to load public agents:', err);
      setError(err.message || 'Failed to load agents');
    } finally {
      setIsLoading(false);
    }
  };

  const handleAgentClick = useCallback((agentId: string) => {
    navigate(`/chat?agentId=${agentId}`);
  }, [navigate]);

  const handleExamplePhraseClick = useCallback((agentId: string, phrase: string) => {
    navigate(`/chat?agentId=${agentId}&message=${encodeURIComponent(phrase)}`);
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

  return (
    <div className="min-h-screen bg-gradient-to-b from-gray-900 to-black text-white flex flex-col">
      {/* Header */}
      <header className="border-b border-gray-800 bg-gray-900/50 backdrop-blur-sm sticky top-0 z-50">
        <div className="container mx-auto px-4 py-4 flex items-center justify-between">
          {/* Left: Navigation */}
          <div className="flex items-center space-x-4">
            <Sparkles className="w-6 h-6 text-blue-400" />
            <button
              onClick={() => navigate('/agents')}
              className="flex items-center space-x-2 px-3 py-2 bg-blue-600 rounded-lg text-sm font-medium"
            >
              <Grid3x3 className="w-4 h-4" />
              <span>Agents</span>
            </button>
            <button
              onClick={() => navigate('/chats')}
              className="flex items-center space-x-2 px-3 py-2 bg-gray-700 hover:bg-gray-600 rounded-lg text-sm font-medium transition-colors"
            >
              <MessageSquare className="w-4 h-4" />
              <span>Chats</span>
            </button>
          </div>

          {/* Right: User Info */}
          <div className="flex items-center space-x-4">
            <span className="text-sm text-gray-400">{user?.email}</span>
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
            <img src={agent.picture} alt={agent.name} className="w-full h-full rounded-lg object-cover" />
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
