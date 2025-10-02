import api from '@/hooks/api';
import { useGetAgent } from '@/hooks/useAgents';
import { useBackgroundToolMonitoring, useToolExecution } from '@/hooks/useToolExecution';
import { useVariableSubstitution } from '@/hooks/useVariableSubstitution';
import { AgentConfigHelpers } from '@/shared/types/agent-types';
import { ExtendedJSONSchema } from '@/shared/types/api';
import { useChatStateStore } from '@/stores/chatStateStore';
import { useMessageStore } from '@/stores/messageStore';
import { getFriendlyName, getToolIcon } from '@/utils/toolsDisplay';

import React, { useEffect, useState } from 'react';

import jsonic from 'jsonic';
import { AlertCircle, CheckCircle, Clock, Loader2, XCircle } from 'lucide-react';

import BackgroundExecutionNotification from '../background/BackgroundExecutionNotification';
import BackgroundTaskMonitor from '../background/BackgroundTaskMonitor';
import { ToolCard } from '../tools/ui';
import { Message } from '../types';
import { ToolOutput } from './components/ToolOutput';
import { ParametersPreview } from './components/actionPreviews';

type SessionContext = {
  sessionId: string;
  agentId?: string;
  url?: string;
  title?: string;
};

const extractSessionContext = (result: any): SessionContext | null => {
  if (!result || typeof result !== 'object') {
    return null;
  }

  const meta = result._meta || {};
  const metadata = result.metadata || meta.metadata || {};

  const sessionId =
    meta.sessionId ||
    metadata.sessionId ||
    metadata.session?.sessionId ||
    metadata.session?.id ||
    metadata.sessionMetadata?.sessionId;

  if (!sessionId || typeof sessionId !== 'string') {
    return null;
  }

  const agentId = typeof meta.agentId === 'string' ? meta.agentId : metadata.agentId;
  const url =
    typeof meta.url === 'string'
      ? meta.url
      : typeof metadata.url === 'string'
        ? metadata.url
        : metadata.lastUrl || metadata.pageMetadata?.url;
  const title =
    typeof meta.title === 'string'
      ? meta.title
      : typeof metadata.title === 'string'
        ? metadata.title
        : metadata.pageMetadata?.title;

  return {
    sessionId,
    ...(agentId ? { agentId } : {}),
    ...(url ? { url } : {}),
    ...(title ? { title } : {}),
  };
};

interface ToolExecutionProps {
  messageContent?: string;
  message?: Message;
  chatId?: string;
  agentId?: string;
  onComplete?: () => void;
  messageIndex?: number;
}

export const ToolExecution: React.FC<ToolExecutionProps> = ({
  messageContent,
  message,
  chatId,
  agentId,
  onComplete,
  messageIndex,
}) => {
  const [toolCall, setToolCall] = useState<any>(null);
  const [status, setStatus] = useState<
    'parsing' | 'pending' | 'executing' | 'completed' | 'error' | 'background'
  >('parsing');
  const [result, setResult] = useState<any>(null);
  const [error, setError] = useState<string | null>(null);
  const [backgroundExecutionId, setBackgroundExecutionId] = useState<string | null>(null);
  const [showBackgroundNotification, setShowBackgroundNotification] = useState(false);
  const [backgroundSwitchReason, setBackgroundSwitchReason] = useState<
    'timeout' | 'default' | 'user_requested'
  >('default');
  const [isExpanded, setIsExpanded] = useState(false);

  // Extract values from either interface
  const currentChatId = chatId || message?.chatId;
  const content = messageContent || message?.content || '';

  // Get agent ID from chat state if not provided directly
  const { chats } = useChatStateStore();
  const chat = currentChatId ? chats.find(c => c.id === currentChatId) : null;
  const currentAgentId = agentId || chat?.agentId || 'executive-assistant-default';

  const { executeTool, executeToolStreaming } = useToolExecution();
  const { monitorBackgroundExecution } = useBackgroundToolMonitoring();
  const { data: agent } = useGetAgent(currentAgentId);
  const { substituteVariables, hasVariables } = useVariableSubstitution(chat || undefined);
  const isStreamingFn = useMessageStore(state => state.isStreaming);
  const isCurrentlyStreaming = useMessageStore(state => state.isStreaming(currentChatId || ''));

  // Parse tool call when complete tool block is available
  useEffect(() => {
    // Don't parse if no content/chatId
    if (!content || !currentChatId) {
      return;
    }

    try {
      const toolCallMatch = content.match(/```tool_call\s*\n?([\s\S]*?)```/);
      if (toolCallMatch) {
        // We have a complete tool call block - parse it regardless of streaming status
        // This allows tool execution to start as soon as the tool call is complete
        const sanitizeToolCall = (text: string): string => {
          let t = text.trim();
          // Fix duplicated quotes around simple values, e.g. "fileId":""abc"" -> "fileId":"abc"
          t = t.replace(/:\s*""([^"\\]+)""/g, ': "$1"');
          // If the key name is empty, map it to name, e.g. {"":"tool_name", ...} -> {"name":"tool_name", ...}
          t = t.replace(/\{\s*""\s*:\s*"([^"]+)"\s*,/g, '{"name":"$1",');
          // Ensure arguments block remains JSON-like: remove stray backticks/newlines
          t = t.replace(/```/g, '').replace(/\r/g, '');
          return t;
        };

        const rawBlock = toolCallMatch[1].trim();
        const cleaned = sanitizeToolCall(rawBlock);
        let parsed: any;
        try {
          parsed = jsonic(cleaned);
        } catch (jsonicErr) {
          // Last resort: try JSON.parse after minimal fixes
          try {
            parsed = JSON.parse(cleaned);
          } catch {
            throw jsonicErr; // rethrow original for logging below
          }
        }
        setToolCall(parsed);
        setStatus('pending');
        console.log(
          `🔧 [TOOL-EXECUTION] Parsed tool call: ${parsed.name} for chat ${currentChatId}`
        );

        // Check if this tool likely already executed (e.g., after refresh)
        try {
          const chatState = useChatStateStore.getState();
          const c = chatState.getChat(currentChatId);
          if (c) {
            // Compute effective args with substitution for matching
            const deepSubstitute = (data: any): any => {
              if (typeof data === 'string') {
                return hasVariables(data) ? substituteVariables(data) : data;
              }
              if (Array.isArray(data)) return data.map(deepSubstitute);
              if (data && typeof data === 'object') {
                const out: any = {};
                for (const [k, v] of Object.entries(data)) out[k] = deepSubstitute(v);
                return out;
              }
              return data;
            };
            const normalizeArgs = (args: any): any => {
              if (!args || typeof args !== 'object') return args;
              const out: any = { ...args };
              if (out.fileId && !out.fileIds) {
                out.fileIds = Array.isArray(out.fileId) ? out.fileId : [out.fileId];
                delete out.fileId;
              }
              if (out.fileIds && Array.isArray(out.fileIds)) {
                out.fileIds = [...out.fileIds].map(String).sort();
              }
              return out;
            };
            const effectiveArgs = normalizeArgs(deepSubstitute(parsed.arguments || {}));

            const existingHiddenTool = c.messages.find(m => {
              if (m.type !== 'tool' || !(m.isHiddenFromUser ?? true)) return false;
              try {
                const p = JSON.parse(m.content);
                return (
                  p &&
                  p.toolName === parsed.name &&
                  JSON.stringify(p.arguments || {}) === JSON.stringify(effectiveArgs || {})
                );
              } catch {
                return false;
              }
            });
            if (existingHiddenTool) {
              try {
                const parsedHidden = JSON.parse(existingHiddenTool.content);
                setResult(parsedHidden.result);
              } catch {}
              setStatus('completed');
              console.log(
                '🔁 [TOOL-EXECUTION] Cached result found, skipping execution and auto-continuing'
              );
              useMessageStore
                .getState()
                .triggerAssistantContinue(currentChatId)
                .catch(e =>
                  console.warn('Failed to trigger assistant continue after cached result:', e)
                );
              return;
            }
          }
        } catch (e) {
          console.warn('ToolExecution prior-result check failed:', e);
        }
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
        console.error(
          `❌ [TOOL-EXECUTION] Failed to parse tool call in chat ${currentChatId}:`,
          err
        );
      }
    }
  }, [content, currentChatId]);

  // Auto-execute if configured, otherwise show approve/reject buttons
  useEffect(() => {
    if (toolCall && status === 'pending') {
      const isAutoExecute = agent
        ? AgentConfigHelpers.getAutoExecute(agent, toolCall.name as string)
        : false;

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
      // Prepare arguments with variable substitution
      const deepSubstitute = (data: any): any => {
        if (typeof data === 'string') {
          return hasVariables(data) ? substituteVariables(data) : data;
        }
        if (Array.isArray(data)) {
          return data.map(deepSubstitute);
        }
        if (data && typeof data === 'object') {
          const out: any = {};
          for (const [k, v] of Object.entries(data)) out[k] = deepSubstitute(v);
          return out;
        }
        return data;
      };
      const effectiveArgs = deepSubstitute(toolCall.arguments || {});

      // First, check if an identical tool result already exists in chat (prevents re-execution on refresh)
      try {
        const chatState = useChatStateStore.getState();
        const existingChat = chatState.getChat(currentChatId);
        if (existingChat) {
          const found = existingChat.messages.find(m => {
            if (m.type !== 'tool' || !m.isHiddenFromUser) return false;
            try {
              const parsed = JSON.parse(m.content);
              return (
                parsed &&
                parsed.toolName === toolCall.name &&
                JSON.stringify(parsed.arguments || {}) === JSON.stringify(effectiveArgs || {})
              );
            } catch {
              return false;
            }
          });
          if (found) {
            try {
              const parsed = JSON.parse(found.content);
              setResult(parsed.result);
              setStatus('completed');
              console.log('🔁 [TOOL-EXECUTION] Using cached result');
              try {
                const parsed = JSON.parse(found.content);
                if (parsed?.toolName !== 'delegate') {
                  await useMessageStore.getState().triggerAssistantContinue(currentChatId);
                } else {
                  console.log('⏸️ Skipping auto-continue for delegate tool');
                }
              } catch (e) {
                console.warn('Cached reuse continuation check failed:', e);
              }
              return; // Skip executing; continuation triggered
            } catch {
              // fallthrough
            }
          }
        }
      } catch (e) {
        console.warn('Cached tool result check failed:', e);
      }

      const effectiveToolName = toolCall.name;
      const effectiveToolArgs: any = effectiveArgs;

      // De-duplication guard for concurrent headless/UI execution
      const toolKey = `${toolCall.name}:${JSON.stringify(effectiveArgs || {})}`;
      if (useMessageStore.getState().hasInFlightTool(currentChatId, toolKey)) {
        console.log('⏭️ Skipping tool execution; already in-flight:', toolKey);
        setStatus('completed');
        return;
      }
      useMessageStore.getState().addInFlightTool(currentChatId, toolKey);

      const response = await executeToolStreaming(
        effectiveToolName,
        effectiveToolArgs,
        currentAgentId,
        currentChatId,
        (type: string, data: any) => {
          // Handle streaming updates for background execution
          console.log(`🔄 [STREAMING] ${type}:`, data);
        }
      );

      // Check if the tool result indicates an error
      console.log('🔍 [TOOL-DEBUG] Response received:', response);
      if (response?.result?.is_error) {
        const errorMessage = response.result.content?.[0]?.text || 'Tool execution failed';
        console.log('🔍 [TOOL-DEBUG] Tool result has error, throwing:', errorMessage);
        throw new Error(errorMessage);
      }

      // Check if this is a background execution response
      const resultData = response?.result || response;
      const sessionContext = extractSessionContext(resultData);
      if (resultData?.isBackgroundExecution) {
        setBackgroundExecutionId(resultData.backgroundExecutionId);
        setStatus('background');
        setResult(response);

        // Determine the reason for background execution
        if (resultData.wasTimeoutSwitch) {
          setBackgroundSwitchReason('timeout');
        } else {
          setBackgroundSwitchReason('default');
        }

        // Show notification
        setShowBackgroundNotification(true);

        // Start monitoring the background execution
        if (resultData.backgroundExecutionId) {
          monitorBackgroundExecution(
            resultData.backgroundExecutionId,
            currentAgentId,
            execution => {
              if (execution.status === 'completed') {
                setResult(execution.result);
                setStatus('completed');
              } else if (['failed', 'cancelled', 'timeout'].includes(execution.status)) {
                setError(execution.error || `Execution ${execution.status}`);
                setStatus('error');
              }
            }
          );
        }
      } else {
        setResult(response);
        setStatus('completed');
      }

      // Send tool result using replaceWithVariableValue (matching working pattern from e84576a)
      const messageStore = useMessageStore.getState();
      if (!messageStore.stoppedChats.has(currentChatId)) {
        console.log(
          `🔄 Tool ${toolCall.name} completed, sending optimized result for chat ${currentChatId}`
        );

        try {
          // Get tool's output schema for optimization
          let outputSchema: ExtendedJSONSchema | undefined;
          if (toolCall.name) {
            try {
              const toolsResponse = await api.call({ method: 'GET', path: '/user/tools' });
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

          // Variableize ids/urls per schema
          const optimizedStructuredContent = replaceWithVariableValue(
            processedContent,
            currentChatId,
            outputSchema
          );

          const metaToPersist = (() => {
            if (!resultData?._meta || typeof resultData._meta !== 'object') {
              return undefined;
            }
            const { sessionId, agentId, url, title, action } = resultData._meta as Record<string, unknown>;
            const filtered = Object.entries({ sessionId, agentId, url, title, action }).filter(
              ([, value]) => typeof value === 'string'
            );
            if (filtered.length === 0) {
              return undefined;
            }
            return Object.fromEntries(filtered);
          })();

          const hiddenEnvelope = JSON.stringify(
            {
              toolName: effectiveToolName,
              arguments: effectiveToolArgs || {},
              result: {
                structuredContent: optimizedStructuredContent,
                ...(sessionContext ? { sessionContext } : {}),
                ...(metaToPersist ? { toolMeta: metaToPersist } : {}),
              },
            },
            null,
            2
          );

          // Send the optimized tool result as a hidden message first (with robust de-duplication)
          try {
            const chatState = useChatStateStore.getState();
            const existingChat = chatState.getChat(currentChatId);
            const duplicateExists = existingChat?.messages.some(m => {
              if (m.type !== 'tool' || !m.isHiddenFromUser) return false;
              try {
                const parsed = JSON.parse(m.content);
                return (
                  parsed &&
                  parsed.toolName === effectiveToolName &&
                  JSON.stringify(parsed.arguments || {}) === JSON.stringify(effectiveToolArgs || {})
                );
              } catch {
                return false;
              }
            });
            if (!duplicateExists) {
              await messageStore.sendMessage({
                chatId: currentChatId,
                from: { name: 'System', id: 'system' },
                to: { name: 'Assistant', id: 'assistant' },
                content: hiddenEnvelope,
                type: 'tool',
                isHiddenFromUser: true,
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

          // For delegate, do not auto-continue the parent chat; let delegated chat run
          if (effectiveToolName !== 'delegate') {
            try {
              await messageStore.triggerAssistantContinue(currentChatId);
            } catch (err) {
              console.error('Failed to trigger assistant continue:', err);
            }
          } else {
            console.log('⏸️ Skipping auto-continue for delegate tool');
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
    } finally {
      try {
        const toolKey = `${toolCall.name}:${JSON.stringify(effectiveArgs || {})}`;
        useMessageStore.getState().removeInFlightTool(currentChatId!, toolKey);
      } catch {}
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

  const isAutoExecute = agent
    ? AgentConfigHelpers.getAutoExecute(agent, toolCall.name as string)
    : false;
  const toolIcon = getToolIcon(toolCall.name);
  const toolDisplayName = getFriendlyName(toolCall.name);

  // Extract result preview for collapsed view
  const getResultPreview = () => {
    if (!result) return 'No result';

    try {
      // Result is an array: [{ type: 'text', text: '...' }]
      if (Array.isArray(result)) {
        const text = result
          .filter((block: any) => block.type === 'text')
          .map((block: any) => block.text)
          .join('\n');

        return text.length > 200 ? text.substring(0, 200) + '...' : text;
      }

      // Fallback: stringify whatever we got
      const str = JSON.stringify(result, null, 2);
      return str.length > 200 ? str.substring(0, 200) + '...' : str;
    } catch (e) {
      return 'Error extracting preview';
    }
  };

  return (
    <ToolCard className="space-y-3 p-4">
      {/* Tool Header - Clickable when completed */}
      <div
        className={`flex items-center gap-2 ${status === 'completed' ? 'cursor-pointer hover:opacity-80' : ''}`}
        onClick={() => status === 'completed' && setIsExpanded(!isExpanded)}
      >
        {React.createElement(toolIcon, { size: 16, className: 'text-gray-600 dark:text-gray-400' })}
        <span className="font-medium text-gray-900 dark:text-gray-100">{toolDisplayName}</span>
        <StatusIcon status={status} />
        {status === 'completed' && (
          <button
            className="ml-auto text-xs text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-200"
            onClick={(e) => {
              e.stopPropagation();
              setIsExpanded(!isExpanded);
            }}
          >
            {isExpanded ? 'Collapse' : 'Expand'}
          </button>
        )}
      </div>

      {/* Tool Arguments - Always visible */}
      <ParametersPreview arguments={toolCall.arguments || {}} chat={chat || undefined} />

      {/* Result Preview - Collapsed mode */}
      {status === 'completed' && !isExpanded && (
        <div className="text-xs text-gray-600 dark:text-gray-400 bg-gray-50 dark:bg-dark-surface-200 p-2 rounded border border-gray-200 dark:border-dark-surface-300">
          <div className="font-semibold mb-1">Result:</div>
          <div className="whitespace-pre-wrap font-mono">{getResultPreview()}</div>
        </div>
      )}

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

      {/* Background Execution Notification */}
      {showBackgroundNotification && backgroundExecutionId && (
        <BackgroundExecutionNotification
          toolName={toolDisplayName}
          reason={backgroundSwitchReason}
          executionId={backgroundExecutionId}
          onDismiss={() => setShowBackgroundNotification(false)}
        />
      )}

      {/* Background Execution State */}
      {status === 'background' && backgroundExecutionId && (
        <BackgroundTaskMonitor
          executionId={backgroundExecutionId}
          agentId={currentAgentId}
          showInline={true}
          onComplete={result => {
            setResult(result);
            setStatus('completed');
          }}
          onError={error => {
            setError(error);
            setStatus('error');
          }}
        />
      )}

      {/* Full Tool Result - Expanded mode */}
      {status === 'completed' && result && isExpanded && <ToolOutput result={result} toolName={toolCall.name} />}
    </ToolCard>
  );
};

const StatusIcon: React.FC<{ status: string }> = ({ status }) => {
  switch (status) {
    case 'pending':
      return <Clock className="h-4 w-4 text-yellow-600" />;
    case 'executing':
      return <Loader2 className="h-4 w-4 animate-spin text-blue-600" />;
    case 'background':
      return <Clock className="h-4 w-4 text-purple-600 animate-pulse" />;
    case 'completed':
      return <CheckCircle className="h-4 w-4 text-green-600" />;
    case 'error':
      return <XCircle className="h-4 w-4 text-red-600" />;
    default:
      return <AlertCircle className="h-4 w-4 text-gray-600" />;
  }
};

export default ToolExecution;
