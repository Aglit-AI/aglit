/**
 * Public Chats Page
 *
 * Displays all user conversation history in a public web interface.
 * Requires authentication, paid plan, and full remote access enabled.
 *
 * Features:
 * - Login button (top left)
 * - Navigation to agents/chats (top right)
 * - Full-page conversations list (reuses RecentConversationsPanel)
 * - Click conversation to open PublicChatPage
 */

import { useEffect, useState, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import api from '@/hooks/api';
import { useAuth } from '@/hooks/useAuth';
import { useUserContext } from '@/hooks/useUser';
import {
  Sparkles,
  LogIn,
  MessageSquare,
  Grid3x3,
  AlertCircle,
  Loader2,
  Lock,
  Clock,
  Hash,
} from 'lucide-react';
import type { ConversationSummary } from '@aglit-ai/types';

interface PublicChatsResponse {
  success: boolean;
  conversations: ConversationSummary[];
  totalCount: number;
  lastScanTime: Date;
  userEmail: string;
}

export function PublicChatsPage() {
  const navigate = useNavigate();
  const { user, signIn, signOut } = useAuth();
  const { subscription } = useUserContext();

  const [conversations, setConversations] = useState<ConversationSummary[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [canAccessPublicAPIs, setCanAccessPublicAPIs] = useState(false);

  // Check if user can access public APIs
  useEffect(() => {
    checkAccess();
  }, [user, subscription]);

  // Load conversations
  useEffect(() => {
    if (canAccessPublicAPIs) {
      loadConversations();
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

  const loadConversations = async () => {
    try {
      setIsLoading(true);
      setError(null);

      const response = await api.call<PublicChatsResponse>({
        method: 'GET',
        path: '/public/chats?limit=50',
      });

      if (response.success) {
        setConversations(response.conversations as ConversationSummary[]);
      }
    } catch (err: any) {
      console.error('Failed to load public chats:', err);
      setError(err.message || 'Failed to load conversations');
    } finally {
      setIsLoading(false);
    }
  };

  const handleConversationClick = useCallback((conversation: ConversationSummary) => {
    navigate(`/public-chat?sessionId=${conversation.id}&agentId=${conversation.agentId}`);
  }, [navigate]);

  // Render login prompt if not authenticated
  if (!user) {
    return (
      <div className="min-h-screen bg-gradient-to-b from-gray-900 to-black text-white flex flex-col">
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
              <MessageSquare className="w-6 h-6 text-blue-400" />
              <h1 className="text-xl font-bold">Public Chats</h1>
            </div>
          </div>
        </header>

        <div className="flex-1 flex items-center justify-center p-8">
          <div className="text-center max-w-md">
            <Lock className="w-16 h-16 text-gray-600 mx-auto mb-4" />
            <h2 className="text-2xl font-bold mb-2">Authentication Required</h2>
            <p className="text-gray-400 mb-6">
              Please sign in to view public chats.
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
        <header className="border-b border-gray-800 bg-gray-900/50 backdrop-blur-sm">
          <div className="container mx-auto px-4 py-4 flex items-center justify-between">
            <div className="flex items-center space-x-2">
              <MessageSquare className="w-6 h-6 text-blue-400" />
              <h1 className="text-xl font-bold">Public Chats</h1>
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
            <MessageSquare className="w-6 h-6 text-blue-400" />
            <span className="text-sm text-gray-400">{user?.email}</span>
          </div>

          {/* Right: Navigation */}
          <div className="flex items-center space-x-4">
            <button
              onClick={() => navigate('/public-agents')}
              className="flex items-center space-x-2 px-3 py-2 bg-gray-700 hover:bg-gray-600 rounded-lg text-sm font-medium transition-colors"
            >
              <Grid3x3 className="w-4 h-4" />
              <span>Agents</span>
            </button>
            <button
              onClick={() => navigate('/public-chats')}
              className="flex items-center space-x-2 px-3 py-2 bg-blue-600 rounded-lg text-sm font-medium"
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
            <span className="ml-3 text-gray-400">Loading conversations...</span>
          </div>
        ) : error ? (
          <div className="bg-red-500/10 border border-red-500/20 rounded-lg p-6 text-center">
            <AlertCircle className="w-8 h-8 text-red-400 mx-auto mb-2" />
            <p className="text-red-400">{error}</p>
            <button
              onClick={loadConversations}
              className="mt-4 px-4 py-2 bg-red-600 hover:bg-red-700 rounded-lg text-sm transition-colors"
            >
              Retry
            </button>
          </div>
        ) : (
          <>
            <h1 className="text-3xl font-bold mb-8">Your Conversations</h1>
            <div className="space-y-3">
              {conversations.map((conversation) => (
                <ConversationCard
                  key={conversation.id}
                  conversation={conversation}
                  onClick={() => handleConversationClick(conversation)}
                />
              ))}
            </div>

            {conversations.length === 0 && (
              <div className="text-center py-16">
                <MessageSquare className="w-16 h-16 text-gray-600 mx-auto mb-4" />
                <h2 className="text-xl font-semibold text-gray-400 mb-2">No Conversations Found</h2>
                <p className="text-gray-500">Start chatting with agents to see conversations here.</p>
              </div>
            )}
          </>
        )}
      </main>
    </div>
  );
}

// Conversation Card Component
interface ConversationCardProps {
  conversation: ConversationSummary;
  onClick: () => void;
}

function ConversationCard({ conversation, onClick }: ConversationCardProps) {
  const timeAgo = (date: Date) => {
    const now = new Date();
    const lastActivity = new Date(date);
    const diffMs = now.getTime() - lastActivity.getTime();
    const diffMins = Math.floor(diffMs / 60000);
    const diffHours = Math.floor(diffMins / 60);
    const diffDays = Math.floor(diffHours / 24);

    if (diffDays > 0) return `${diffDays}d ago`;
    if (diffHours > 0) return `${diffHours}h ago`;
    if (diffMins > 0) return `${diffMins}m ago`;
    return 'Just now';
  };

  return (
    <button
      onClick={onClick}
      className="w-full bg-gray-800/50 border border-gray-700 rounded-lg p-4 hover:border-blue-500/50 hover:bg-gray-800 transition-all text-left"
    >
      <div className="flex items-start justify-between mb-2">
        <div className="flex-1 min-w-0">
          <h3 className="font-semibold text-white truncate">{conversation.title}</h3>
          <p className="text-sm text-gray-400 mt-1">{conversation.agentName}</p>
        </div>
        <div className="flex items-center space-x-2 text-xs text-gray-500 ml-4">
          <Clock className="w-3 h-3" />
          <span>{timeAgo(conversation.lastActivity)}</span>
        </div>
      </div>

      {conversation.preview && (
        <p className="text-sm text-gray-500 line-clamp-2 mb-2">{conversation.preview}</p>
      )}

      <div className="flex items-center space-x-4 text-xs text-gray-500">
        <div className="flex items-center space-x-1">
          <MessageSquare className="w-3 h-3" />
          <span>{conversation.messageCount} messages</span>
        </div>
        <div className="flex items-center space-x-1">
          <Hash className="w-3 h-3" />
          <span>{conversation.toolExecutionCount} tools</span>
        </div>
        {conversation.hasErrors && (
          <span className="text-red-400">⚠ Errors</span>
        )}
        {conversation.hasPendingApproval && (
          <span className="text-amber-400">⏸ Pending</span>
        )}
      </div>
    </button>
  );
}
