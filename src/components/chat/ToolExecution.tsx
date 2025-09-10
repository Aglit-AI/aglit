import React, { useEffect, useState } from 'react';
import { CheckCircle, Clock, Loader2, XCircle, AlertCircle } from 'lucide-react';
import jsonic from 'jsonic';

import { useGetAgent } from '../../hooks/useAgents';
import { useToolExecution } from '../../hooks/useTools';
import { useChatStateStore } from '../../stores/chatStateStore';
import { useMessageStore } from '../../stores/messageStore';
import { getFriendlyName, getToolIcon } from '../../utils/toolsDisplay';
import { ToolCard } from '../tools/ui';
import { Message } from '../types';
import { ToolParams } from './components/ToolParams';
import { ToolOutput } from './components/ToolOutput';

interface ToolExecutionProps {
  messageContent?: string;
  message?: Message;
  chatId?: string;
  agentId?: string;
  onComplete?: () => void;
}

export const ToolExecution: React.FC<ToolExecutionProps> = ({
  messageContent,
  message,
  chatId,
  agentId,
  onComplete
}) => {
  const [toolCall, setToolCall] = useState<any>(null);
  const [status, setStatus] = useState<'parsing' | 'pending' | 'executing' | 'completed' | 'error'>('parsing');
  const [result, setResult] = useState<any>(null);
  const [error, setError] = useState<string | null>(null);

  // Extract values from either interface
  const currentChatId = chatId || message?.chatId;
  const content = messageContent || message?.content || '';
  
  // Get agent ID from chat state if not provided directly
  const { chats } = useChatStateStore();
  const chat = currentChatId ? chats.find(c => c.id === currentChatId) : null;
  const currentAgentId = agentId || chat?.agentId || 'executive-assistant-default';

  const { executeTool } = useToolExecution();
  const { data: agent } = useGetAgent(currentAgentId);
  const isStreamingFn = useMessageStore(state => state.isStreaming);
  const isCurrentlyStreaming = useMessageStore(state => state.isStreaming(currentChatId || ''));

  // Only parse tool call when streaming is complete
  useEffect(() => {
    // Don't parse if currently streaming or no content/chatId
    if (!content || !currentChatId || isCurrentlyStreaming) {
      return;
    }

    try {
      const toolCallMatch = content.match(/```tool_call\s*\n([\s\S]*?)\n```/);
      if (toolCallMatch) {
        const parsed = jsonic(toolCallMatch[1].trim());
        setToolCall(parsed);
        setStatus('pending');
      } else {
        // Only show error if message contains partial tool call block
        if (content.includes('```tool_call')) {
          return; // Still streaming, don't show error yet
        }
        // No tool call found and not streaming - this is normal, don't render anything
        return;
      }
    } catch (err) {
      // Only show error if not streaming and has complete tool call block
      if (content.includes('```tool_call') && content.includes('```\n')) {
        setError('Failed to parse tool call');
        setStatus('error');
      }
    }
  }, [content, currentChatId, isCurrentlyStreaming]);

  // Auto-execute if configured, otherwise show approve/reject buttons
  useEffect(() => {
    if (toolCall && status === 'pending') {
      const isAutoExecute = agent?.autoExecuteTools?.[toolCall.name] === true;
      
      if (isAutoExecute) {
        handleExecute();
      }
    }
  }, [toolCall, status, agent]);

  const handleExecute = async () => {
    if (!toolCall || !currentAgentId || !currentChatId) return;

    setStatus('executing');
    setError(null);

    try {
      const response = await executeTool(
        toolCall.name,
        toolCall.arguments || {},
        currentAgentId,
        currentChatId
      );

      setResult(response);
      setStatus('completed');
      
      // Only continue AI response if the chat hasn't been stopped by user
      const messageStore = useMessageStore.getState();
      const chatStateStore = useChatStateStore.getState();
      
      if (!messageStore.stoppedChats.has(currentChatId)) {
        // Send invisible message with tool execution response first
        const toolResultMessage = {
          id: `tool-result-${Date.now()}`,
          chatId: currentChatId,
          content: JSON.stringify({
            tool_name: toolCall.name,
            tool_result: response
          }),
          participant: { name: 'System', id: 'system' },
          type: 'text' as MessageType,
          timestamp: new Date(),
          isHiddenFromUser: true // Make it invisible to user
        };
        
        await messageStore.sendMessage(toolResultMessage);
        
        // Then trigger AI response
        const { triggerAIResponse } = messageStore;
        await triggerAIResponse(currentChatId, 'Please continue with your response based on the tool results.');
      } else {
        console.log(`🛑 Tool completed but chat ${currentChatId} is stopped - not continuing AI response`);
      }
      
      onComplete?.();
    } catch (err: any) {
      setError(err.message || 'Tool execution failed');
      setStatus('error');
    }
  };

  const handleReject = () => {
    setStatus('error');
    setError('Tool execution rejected by user');
  };

  // Don't render anything if no tool call and not streaming
  if (!toolCall && !content.includes('```tool_call')) {
    return null;
  }

  if (status === 'parsing') {
    return (
      <div className="bg-blue-50 border border-blue-200 rounded-lg p-4">
        <div className="flex items-center gap-2">
          <Loader2 className="h-4 w-4 animate-spin text-blue-600" />
          <span className="text-blue-700">Parsing tool call...</span>
        </div>
      </div>
    );
  }

  if (status === 'error') {
    return (
      <div className="bg-red-50 border border-red-200 rounded-lg p-4">
        <div className="flex items-center gap-2">
          <XCircle className="h-4 w-4 text-red-600" />
          <span className="text-red-700">{error}</span>
        </div>
      </div>
    );
  }

  if (!toolCall) return null;

  const isAutoExecute = agent?.autoExecuteTools?.[toolCall.name] === true;
  const toolIcon = getToolIcon(toolCall.name);
  const toolDisplayName = getFriendlyName(toolCall.name);

  return (
    <ToolCard className="space-y-3 p-4">
      {/* Tool Header */}
      <div className="flex items-center gap-2">
        {React.createElement(toolIcon, { size: 16, className: "text-gray-600" })}
        <span className="font-medium text-gray-900">{toolDisplayName}</span>
        <StatusIcon status={status} />
      </div>

      {/* Tool Arguments */}
      <ToolParams arguments={toolCall.arguments || {}} />

      {/* Manual Approval Buttons */}
      {status === 'pending' && !isAutoExecute && (
        <div className="flex gap-2">
          <button
            onClick={handleExecute}
            className="bg-blue-600 text-white px-3 py-1 rounded text-sm hover:bg-blue-700"
          >
            Execute
          </button>
          <button
            onClick={handleReject}
            className="bg-gray-600 text-white px-3 py-1 rounded text-sm hover:bg-gray-700"
          >
            Reject
          </button>
        </div>
      )}

      {/* Executing State */}
      {status === 'executing' && (
        <div className="flex items-center gap-2 text-blue-600">
          <Loader2 className="h-4 w-4 animate-spin" />
          <span>Executing tool...</span>
        </div>
      )}

      {/* Tool Result */}
      {status === 'completed' && result && (
        <ToolOutput result={result} toolName={toolCall.name} />
      )}
    </ToolCard>
  );
};

const StatusIcon: React.FC<{ status: string }> = ({ status }) => {
  switch (status) {
    case 'pending':
      return <Clock className="h-4 w-4 text-yellow-600" />;
    case 'executing':
      return <Loader2 className="h-4 w-4 animate-spin text-blue-600" />;
    case 'completed':
      return <CheckCircle className="h-4 w-4 text-green-600" />;
    case 'error':
      return <XCircle className="h-4 w-4 text-red-600" />;
    default:
      return <AlertCircle className="h-4 w-4 text-gray-600" />;
  }
};

export default ToolExecution;