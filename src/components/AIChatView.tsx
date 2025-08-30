import React, { useState, useEffect } from 'react';
import { useAIChatStore, ChatMessage } from '../stores/aiChatStore';
import { ToolCall } from '../services/aiAgentService';
import { ChatInput } from './ChatInput';
import { AIChatMessage } from './AIChatMessage';
import { ToolExecution } from './ToolExecution';

interface AIChatViewProps {
  chatId: string;
}

export const AIChatView: React.FC<AIChatViewProps> = ({ chatId }) => {
  const { 
    getChat, 
    sendMessage, 
    executeToolCall, 
    isLoading, 
    error 
  } = useAIChatStore();
  
  const chat = getChat(chatId);
  const [pendingToolCalls, setPendingToolCalls] = useState<ToolCall[]>([]);

  useEffect(() => {
    if (chat) {
      // Extract pending tool calls from the latest assistant message
      const lastMessage = chat.messages[chat.messages.length - 1];
      if (lastMessage?.role === 'assistant' && lastMessage.toolCalls) {
        const executedTools = lastMessage.toolResults?.map(tr => tr.toolName) || [];
        const pending = lastMessage.toolCalls.filter(tc => !executedTools.includes(tc.name));
        setPendingToolCalls(pending);
      } else {
        setPendingToolCalls([]);
      }
    }
  }, [chat]);

  const handleSendMessage = async (message: string) => {
    try {
      await sendMessage(message, chatId);
    } catch (error) {
      console.error('Failed to send message:', error);
    }
  };

  const handleExecuteTool = async (toolCall: ToolCall) => {
    try {
      await executeToolCall(chatId, toolCall);
      setPendingToolCalls(prev => prev.filter(tc => tc.name !== toolCall.name));
    } catch (error) {
      console.error('Failed to execute tool:', error);
    }
  };

  if (!chat) {
    return (
      <div className="flex-1 flex items-center justify-center">
        <div className="text-gray-500">Chat not found</div>
      </div>
    );
  }

  return (
    <div className="flex-1 flex flex-col h-full">
      {/* Chat Messages */}
      <div className="flex-1 overflow-y-auto p-4 space-y-4">
        {chat.messages.length === 0 ? (
          <div className="flex items-center justify-center h-full">
            <div className="text-center text-gray-500">
              <h3 className="text-lg font-medium mb-2">Start a conversation</h3>
              <p className="text-sm">Ask me anything or use tools to help with your tasks.</p>
            </div>
          </div>
        ) : (
          chat.messages.map((message) => (
            <AIChatMessage
              key={message.id}
              message={message}
              onExecuteTool={handleExecuteTool}
            />
          ))
        )}
        
        {isLoading && (
          <div className="flex items-center space-x-2 text-gray-500">
            <div className="animate-spin rounded-full h-4 w-4 border-b-2 border-blue-500"></div>
            <span>Thinking...</span>
          </div>
        )}
        
        {error && (
          <div className="bg-red-50 border border-red-200 rounded-lg p-4">
            <div className="text-red-800 text-sm">{error}</div>
          </div>
        )}
      </div>

      {/* Pending Tool Executions */}
      {pendingToolCalls.length > 0 && (
        <div className="border-t border-gray-200 p-4">
          <h3 className="text-sm font-medium text-gray-700 mb-2">
            Pending Actions ({pendingToolCalls.length})
          </h3>
          <div className="space-y-2">
            {pendingToolCalls.map((toolCall) => (
              <ToolExecution
                key={toolCall.name}
                toolCall={toolCall}
                onExecute={() => handleExecuteTool(toolCall)}
                status="pending"
              />
            ))}
          </div>
        </div>
      )}

      {/* Chat Input */}
      <div className="border-t border-gray-200 p-4">
        <ChatInput
          onSendMessage={handleSendMessage}
          disabled={isLoading}
          placeholder="Type your message..."
        />
      </div>
    </div>
  );
};
