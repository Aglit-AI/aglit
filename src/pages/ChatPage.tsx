import React, { useState, useEffect } from 'react';
import { ChatInput } from '../components/chat/ChatInput';
import { ChatView } from '../components/chat/ChatView';
import { useSendChatMessage, useExecuteTool, ChatMessage } from '../hooks/useChat';
import { useAgentStore } from '../stores/agentStore';

interface ChatPageProps {
  chatId: string;
  onBack?: () => void;
}

export function ChatPage({ chatId, onBack }: ChatPageProps) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const { currentAgentId } = useAgentStore();
  
  const sendChatMessage = useSendChatMessage();
  const executeTool = useExecuteTool();

  // Load chat messages from localStorage or other storage
  useEffect(() => {
    const savedMessages = localStorage.getItem(`chat_${chatId}`);
    if (savedMessages) {
      try {
        setMessages(JSON.parse(savedMessages));
      } catch (error) {
        console.error('Failed to parse saved messages:', error);
      }
    }
  }, [chatId]);

  // Save messages to localStorage whenever they change
  useEffect(() => {
    localStorage.setItem(`chat_${chatId}`, JSON.stringify(messages));
  }, [chatId, messages]);

  const handleSendMessage = async (content: string) => {
    if (!content.trim()) return;

    const userMessage: ChatMessage = {
      role: 'user',
      content: content.trim()
    };

    // Add user message immediately
    setMessages(prev => [...prev, userMessage]);
    setIsLoading(true);

    try {
      // Send message to AI
      const response = await sendChatMessage.mutateAsync({
        messages: [...messages, userMessage],
        agentId: currentAgentId || undefined
      });

      if (response.success && response.content) {
        const assistantMessage: ChatMessage = {
          role: 'assistant',
          content: response.content
        };

        // Add assistant message
        setMessages(prev => [...prev, assistantMessage]);

        // Handle tool calls if any
        if (response.toolCalls && response.toolCalls.length > 0) {
          for (const toolCall of response.toolCalls) {
            try {
              const toolResult = await executeTool.mutateAsync({
                toolName: toolCall.name,
                arguments: toolCall.arguments,
                agentId: currentAgentId || undefined
              });

              // Add tool execution result as a system message
              const toolMessage: ChatMessage = {
                role: 'system',
                content: `Tool ${toolCall.name} executed: ${JSON.stringify(toolResult)}`
              };
              setMessages(prev => [...prev, toolMessage]);
            } catch (error) {
              console.error('Tool execution failed:', error);
              const errorMessage: ChatMessage = {
                role: 'system',
                content: `Tool ${toolCall.name} failed: ${error instanceof Error ? error.message : 'Unknown error'}`
              };
              setMessages(prev => [...prev, errorMessage]);
            }
          }
        }
      } else {
        // Handle error response
        const errorMessage: ChatMessage = {
          role: 'system',
          content: `Error: ${response.error || 'Failed to get response'}`
        };
        setMessages(prev => [...prev, errorMessage]);
      }
    } catch (error) {
      console.error('Failed to send message:', error);
      const errorMessage: ChatMessage = {
        role: 'system',
        content: `Error: ${error instanceof Error ? error.message : 'Unknown error'}`
      };
      setMessages(prev => [...prev, errorMessage]);
    } finally {
      setIsLoading(false);
    }
  };

  const handleClearChat = () => {
    setMessages([]);
    localStorage.removeItem(`chat_${chatId}`);
  };

  return (
    <div className="h-full flex flex-col">
      {/* Header */}
      <div className="flex items-center justify-between p-4 border-b border-warm-200 dark:border-dark-surface-400">
        <div className="flex items-center gap-3">
          {onBack && (
            <button
              onClick={onBack}
              className="p-2 hover:bg-warm-100 dark:hover:bg-dark-surface-300 rounded-md transition"
            >
              ← Back
            </button>
          )}
          <h1 className="text-lg font-semibold text-warm-900 dark:text-dark-bg-800">
            Chat {chatId}
          </h1>
        </div>
        <button
          onClick={handleClearChat}
          className="px-3 py-1 text-sm text-warm-600 hover:text-warm-800 dark:text-dark-surface-600 dark:hover:text-dark-surface-400 transition"
        >
          Clear Chat
        </button>
      </div>

      {/* Chat Messages */}
      <div className="flex-1 overflow-hidden">
        <ChatView 
          chatId={chatId}
          title={`Chat ${chatId}`}
          messages={messages.filter(msg => msg.role !== 'system').map(msg => ({
            role: msg.role as 'user' | 'assistant',
            content: msg.content
          }))}
          onBack={onBack}
        />
      </div>

      {/* Chat Input */}
      <div className="border-t border-warm-200 dark:border-dark-surface-400 p-4">
        <div className="flex gap-2">
          <input
            type="text"
            placeholder="Type your message..."
            className="flex-1 px-3 py-2 border border-warm-300 dark:border-dark-surface-500 rounded-md bg-white dark:bg-dark-surface-600 text-warm-900 dark:text-dark-bg-800 placeholder-warm-500 dark:placeholder-dark-surface-400 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent"
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                const target = e.target as HTMLInputElement;
                if (target.value.trim()) {
                  handleSendMessage(target.value.trim());
                  target.value = '';
                }
              }
            }}
            disabled={isLoading}
          />
          <button
            onClick={() => {
              const input = document.querySelector('input') as HTMLInputElement;
              if (input && input.value.trim()) {
                handleSendMessage(input.value.trim());
                input.value = '';
              }
            }}
            disabled={isLoading}
            className="px-4 py-2 bg-blue-600 text-white rounded-md hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed transition"
          >
            Send
          </button>
        </div>
      </div>
    </div>
  );
}
