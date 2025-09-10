import React, { useEffect, useState } from 'react';

import jsonic from 'jsonic';
import { AlertCircle, CheckCircle, Clock, Loader2, XCircle } from 'lucide-react';

import { useGetAgent } from '../../hooks/useAgents';
import { useToolExecution } from '../../hooks/useTools';
import { useChatStateStore } from '../../stores/chatStateStore';
import { useMessageStore } from '../../stores/messageStore';
import { getFriendlyName, getToolIcon } from '../../utils/toolsDisplay';
import { ToolCard } from '../tools/ui';
import { Message } from '../types';
import { ToolOutput } from './components/ToolOutput';
import { ParametersPreview } from './components/actionPreviews';
import { ExtendedJSONSchema } from '../../../shared/types/api';
import api from '../../services/api';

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
  onComplete,
}) => {
  const [toolCall, setToolCall] = useState<any>(null);
  const [status, setStatus] = useState<'parsing' | 'pending' | 'executing' | 'completed' | 'error'>(
    'parsing'
  );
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

  // Parse tool call when complete tool block is available
  useEffect(() => {
    // Don't parse if no content/chatId
    if (!content || !currentChatId) {
      return;
    }

    try {
      const toolCallMatch = content.match(/```tool_call\s*\n([\s\S]*?)\n```/);
      if (toolCallMatch) {
        // We have a complete tool call block - parse it regardless of streaming status
        // This allows tool execution to start as soon as the tool call is complete
        const parsed = jsonic(toolCallMatch[1].trim());
        setToolCall(parsed);
        setStatus('pending');
        console.log(`🔧 [TOOL-EXECUTION] Parsed tool call: ${parsed.name} for chat ${currentChatId}`);
      } else if (content.includes('```tool_call')) {
        // Partial tool call block - wait for completion
        return;
      }
      // No tool call found - this is normal for non-tool messages
    } catch (err) {
      // Only show error if we have what looks like a complete tool call block
      if (content.includes('```tool_call') && content.includes('```')) {
        setError('Failed to parse tool call');
        setStatus('error');
        console.error(`❌ [TOOL-EXECUTION] Failed to parse tool call in chat ${currentChatId}:`, err);
      }
    }
  }, [content, currentChatId]);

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

      // Send tool result using replaceWithVariableValue (matching working pattern from e84576a)
      const messageStore = useMessageStore.getState();
      if (!messageStore.stoppedChats.has(currentChatId)) {
        console.log(`🔄 Tool ${toolCall.name} completed, sending optimized result for chat ${currentChatId}`);

        try {
          // Get tool's output schema for optimization
          let outputSchema: ExtendedJSONSchema | undefined;
          if (toolCall.name) {
            try {
              const toolsResponse = await api.getUserTools();
              const tool = toolsResponse.tools?.find((t: any) => t.id === toolCall.name);
              outputSchema = tool?.outputSchema;
            } catch (error) {
              console.warn('Failed to get tool schema:', error);
            }
          }

          // Process structured content and convert to variables based on schema
          const { replaceWithVariableValue } = useMessageStore.getState();
          let processedContent = response;

          // If response has structured content, extract it (MCP format)
          if (response && typeof response === 'object' && 'result' in response && response.result) {
            const result = response.result;
            if (result.structuredContent) {
              processedContent = result.structuredContent as any;
            } else if (result.content && Array.isArray(result.content)) {
              // Extract text content if no structured content
              const textContent = result.content
                .filter(c => c.type === 'text')
                .map(c => c.text)
                .join('\n');
              processedContent = textContent as any;
            }
          }

          const optimizedStructuredContent = replaceWithVariableValue(
            processedContent,
            currentChatId,
            outputSchema
          );
          const toolResultContent = JSON.stringify(optimizedStructuredContent, null, 2);

          // Send the optimized tool result as a hidden message first (with simple de-duplication)
          try {
            const chatState = useChatStateStore.getState();
            const existingChat = chatState.getChat(currentChatId);
            const lastMsg = existingChat?.messages[existingChat.messages.length - 1];
            const isDuplicate = lastMsg && lastMsg.type === 'tool' && lastMsg.isHiddenFromUser && lastMsg.content === toolResultContent;
            if (!isDuplicate) {
              await messageStore.sendMessage({
                chatId: currentChatId,
                from: { name: 'System', id: 'system' },
                to: { name: 'Assistant', id: 'assistant' },
                content: toolResultContent,
                type: 'tool',
                isHiddenFromUser: true
              });
            } else {
              console.log('🔁 Skipping duplicate hidden tool result message');
            }
          } catch (e) {
            console.warn('Hidden tool result send/dedupe encountered an issue:', e);
          }
          console.log(
            `🔧 Context optimization: Processed structured content for chat ${currentChatId} with schema:`,
            !!outputSchema
          );

          // Now auto-continue the assistant regardless of last message role
          try {
            await messageStore.triggerAssistantContinue(currentChatId);
          } catch (err) {
            console.error('Failed to trigger assistant continue:', err);
          }
        } catch (error) {
          console.error('Failed to send optimized tool result:', error);
        }
      } else {
        console.log(`🛑 Tool completed but chat ${currentChatId} is stopped - not sending result`);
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
        {React.createElement(toolIcon, { size: 16, className: 'text-gray-600' })}
        <span className="font-medium text-gray-900">{toolDisplayName}</span>
        <StatusIcon status={status} />
      </div>

      {/* Tool Arguments (legacy style) */}
      <ParametersPreview arguments={toolCall.arguments || {}} chat={chat || undefined} />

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
      {status === 'completed' && result && <ToolOutput result={result} toolName={toolCall.name} />}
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
