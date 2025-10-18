/**
 * Chats Sidebar - Slide-out panel showing user's conversation history
 */

import { useEffect, useState } from 'react';
import { X, MessageSquare, Loader2, AlertCircle, Clock, Hash, Settings } from 'lucide-react';

interface ConversationSummary {
  id: string;
  agentId: string;
  agentName: string;
  title: string;
  preview?: string;
  messageCount: number;
  toolExecutionCount: number;
  lastActivity: Date;
  hasErrors?: boolean;
  hasPendingApproval?: boolean;
}

interface ChatsSidebarProps {
  isOpen: boolean;
  onClose: () => void;
}

export function ChatsSidebar({ isOpen, onClose }: ChatsSidebarProps) {
  const [conversations, setConversations] = useState<ConversationSummary[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isRemoteAccessDisabled, setIsRemoteAccessDisabled] = useState(false);

  useEffect(() => {
    if (isOpen) {
      loadConversations();
    }
  }, [isOpen]);

  const loadConversations = async () => {
    try {
      setIsLoading(true);
      setError(null);
      setIsRemoteAccessDisabled(false);

      const response = await fetch('https://api.aglit.ai/users/me/chats?limit=50', {
        method: 'GET',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${localStorage.getItem('google_access_token') || ''}`,
        },
        credentials: 'include',
      });

      if (!response.ok) {
        const data = await response.json().catch(() => ({}));

        // Check if it's a remote access issue
        if (response.status === 404 && data.message?.includes('No remote access tunnel')) {
          setIsRemoteAccessDisabled(true);
          setError(null);
          return;
        }

        throw new Error(`HTTP ${response.status}: ${response.statusText}`);
      }

      const data = await response.json();
      if (data.success) {
        setConversations(data.conversations || []);
      }
    } catch (err: any) {
      console.error('Failed to load conversations:', err);
      setError(err.message || 'Failed to load conversations');
    } finally {
      setIsLoading(false);
    }
  };

  const handleConversationClick = (conversation: ConversationSummary) => {
    // Navigate to chat page (you can customize this behavior)
    window.location.href = `/chat?sessionId=${conversation.id}&agentId=${conversation.agentId}`;
  };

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

  if (!isOpen) return null;

  return (
    <>
      {/* Backdrop */}
      <div
        className="fixed inset-0 bg-black/60 backdrop-blur-sm z-50 transition-opacity"
        onClick={onClose}
      />

      {/* Sidebar */}
      <div className="fixed top-0 left-0 h-full w-full sm:w-[500px] bg-gradient-to-b from-gray-900 to-black border-r border-blue-400/20 shadow-2xl z-50 flex flex-col">
        {/* Header */}
        <div className="flex items-center justify-between p-6 border-b border-blue-400/20">
          <div className="flex items-center gap-3">
            <MessageSquare className="w-5 h-5 text-blue-400" />
            <h2 className="text-xl font-bold text-white">Your Conversations</h2>
          </div>
          <button
            onClick={onClose}
            className="p-2 hover:bg-gray-800 rounded-lg transition-colors"
          >
            <X className="w-5 h-5 text-gray-400" />
          </button>
        </div>

        {/* Content */}
        <div className="flex-1 overflow-y-auto p-6">
          {isLoading ? (
            <div className="flex items-center justify-center py-16">
              <Loader2 className="w-8 h-8 animate-spin text-blue-400" />
              <span className="ml-3 text-gray-400">Loading conversations...</span>
            </div>
          ) : isRemoteAccessDisabled ? (
            <div className="bg-blue-500/10 border border-blue-400/20 rounded-lg p-8 text-center">
              <Settings className="w-16 h-16 text-blue-400 mx-auto mb-4" />
              <h3 className="text-xl font-semibold text-white mb-3">Remote Access Not Enabled</h3>
              <p className="text-gray-400 mb-6 leading-relaxed">
                To access your conversations remotely, please enable <span className="font-semibold text-blue-300">"Full Remote Access"</span> in your Aglit desktop app.
              </p>
              <div className="bg-gray-900/50 rounded-lg p-4 mb-6 text-left">
                <p className="text-sm text-gray-300 font-medium mb-2">How to enable:</p>
                <ol className="text-sm text-gray-400 space-y-2 list-decimal list-inside">
                  <li>Open the Aglit desktop app</li>
                  <li>Click on your profile in the top right</li>
                  <li>Navigate to <span className="text-blue-300">Remote Access</span> settings</li>
                  <li>Toggle <span className="text-blue-300">Full Remote Access</span> to ON</li>
                </ol>
              </div>
              <button
                onClick={loadConversations}
                className="px-6 py-2.5 bg-blue-600 hover:bg-blue-700 rounded-lg text-sm font-medium transition-colors"
              >
                Check Again
              </button>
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
          ) : conversations.length === 0 ? (
            <div className="text-center py-16">
              <MessageSquare className="w-16 h-16 text-gray-600 mx-auto mb-4" />
              <h3 className="text-xl font-semibold text-gray-400 mb-2">No Conversations Found</h3>
              <p className="text-gray-500">Start chatting with agents to see conversations here.</p>
            </div>
          ) : (
            <div className="space-y-3">
              {conversations.map((conversation) => (
                <button
                  key={conversation.id}
                  onClick={() => handleConversationClick(conversation)}
                  className="w-full text-left p-4 rounded-lg border bg-gray-800/50 border-blue-400/20 hover:border-blue-400/50 hover:bg-gray-800 transition-all"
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
              ))}
            </div>
          )}
        </div>
      </div>
    </>
  );
}
