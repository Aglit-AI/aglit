import { create } from 'zustand';
import { ToolExecutionData } from '../components/ToolExecution';
import { ProposedAction, ApprovedAction } from '../components/ActionProposal';
import { useChatStateStore } from './chatStateStore';
import { mcpIntegrationService } from '../services/mcpIntegrationService';
import { useAgentStore } from './agentStore';
import { useMessageStore } from './messageStore';

interface ToolState {
  // Action proposal state
  proposedActions: { [chatId: string]: ProposedAction[] };
  sessionApprovals: { [tool: string]: boolean }; // Tools approved for the entire session
  executingActions: { [chatId: string]: ApprovedAction[] };
  actionHistory: { [actionId: string]: 'approved' | 'rejected' | 'pending' }; // Track approval/rejection history
  
  // Actions
  executeToolsInMessage: (chatId: string, messageIndex: number, aiResponse: string) => Promise<void>;
  proposeActions: (chatId: string, actions: ProposedAction[]) => void;
  approveAction: (chatId: string, actionId: string, approvalType: 'once' | 'session') => Promise<void>;
  rejectAction: (chatId: string, actionId: string, feedback?: string) => void;
  clearProposedActions: (chatId: string) => void;
  getActionStatus: (actionId: string) => 'approved' | 'rejected' | 'pending';
  setActionStatus: (actionId: string, status: 'approved' | 'rejected' | 'pending') => void;
}

// Helper function to determine if a tool needs OAuth authentication
const needsOAuthAuthentication = (toolName: string): boolean => {
  const t = toolName.toLowerCase();
  return (
    t.startsWith('gmail_') || t.includes('gmail') ||
    t.startsWith('calendar_') || t.includes('calendar') ||
    t.startsWith('drive_') || t.includes('drive') ||
    t.startsWith('outlook_') || t.includes('outlook') ||
    t.startsWith('onedrive_') || t.includes('onedrive')
  );
};

// Helper function to get provider ID for a tool
const getProviderIdForTool = (toolName: string): string => {
  const t = toolName.toLowerCase();
  if (t.startsWith('outlook_') || t.includes('outlook') || t.startsWith('onedrive_') || t.includes('onedrive') || t.includes('microsoft')) {
    return 'microsoft';
  }
  if (t.startsWith('gmail_') || t.includes('gmail') || t.startsWith('calendar_') || (t.includes('calendar') && !t.includes('outlook')) || t.startsWith('drive_') || t.includes('drive') || t.includes('google') || t.startsWith('contacts_')) {
    return 'google';
  }
  return 'unknown';
};

// Helper function to parse tool arguments from AI response
const parseToolArgumentsFromMessage = async (aiResponse: string, toolName: string): Promise<Record<string, any>> => {
  const args: Record<string, any> = {};
  
  // Extract arguments based on tool type
  if (toolName.includes('email') || toolName.includes('send_message')) {
    // Extract email arguments
    const toMatch = aiResponse.match(/to\s+([^\s,]+@[^\s,]+)/i);
    if (toMatch) args.to = toMatch[1];
    
    const subjectMatch = aiResponse.match(/subject[:\s]+([^.\n]+)/i);
    if (subjectMatch) args.subject = subjectMatch[1].trim();
    
    const bodyMatch = aiResponse.match(/body[:\s]+([^.\n]+)/i);
    if (bodyMatch) args.body = bodyMatch[1].trim();
  }
  
  return args;
};

// Helper function to continue conversation with tool result
const continueConversationWithResult = async (chatId: string, toolName: string, result: any) => {
  const { sendMessage } = useMessageStore.getState();
  const resultMessage = `Tool ${toolName} completed successfully. Result: ${JSON.stringify(result)}`;
  await sendMessage(resultMessage, chatId);
};

export const useToolStore = create<ToolState>((set, get) => ({
  // State
  proposedActions: {},
  sessionApprovals: {},
  executingActions: {},
  actionHistory: {},
  
  // Actions
  executeToolsInMessage: async (chatId: string, messageIndex: number, aiResponse: string) => {
    console.log('🔍 Checking for tool calls in AI response:', aiResponse);
    console.log('🔍 AI Response length:', aiResponse.length);
    console.log('🔍 AI Response preview:', aiResponse.substring(0, 200) + '...');

    // Detect structured tool calls in AI responses
    const toolCallPatterns = [
      // Primary pattern: <tool_use>tool_name: toolname</tool_use>
      /<tool_use>[\s\S]*?tool_name:\s*([a-z_]+)[\s\S]*?<\/tool_use>/gi,
      // Fallback patterns for backwards compatibility
      /I'll use the ([a-z_]+) tool/gi,
      /Using ([a-z_]+) to/gi,
      /Let me use ([a-z_]+)/gi,
    ];

    const detectedTools = new Set<string>();
    
    // Check for explicit tool mentions in AI response
    for (const pattern of toolCallPatterns) {
      let match;
      while ((match = pattern.exec(aiResponse)) !== null) {
        // For markdown tool code pattern, tool name is in match[1]
        // For other patterns, tool name is in match[1]
        const toolName = match[1];
        if (toolName && toolName.includes('_')) {
          console.log(`🎯 Detected tool call: ${toolName} from AI response`);
          detectedTools.add(toolName);
        }
      }
    }

    console.log(`🎯 Detected ${detectedTools.size} tools:`, Array.from(detectedTools));
    if (detectedTools.size === 0) {
      console.log('❌ No tools detected in AI response');
      return;
    }

    // Get available tools to validate against
    try {
      const currentAgentId = useAgentStore.getState().currentAgentId || undefined;
      console.log('🔧 Getting available tools for agent:', currentAgentId);
      const availableTools = await mcpIntegrationService.getAllTools(currentAgentId);
      console.log('🔧 Available tools:', availableTools.map(t => t.name));
      const toolMap = new Map(availableTools.map(tool => [tool.name, tool]));
      
      for (const toolName of detectedTools) {
        const tool = toolMap.get(toolName);
        if (!tool) continue;

        // Extract arguments from AI response (proper MCP pattern)
        const args = await parseToolArgumentsFromMessage(aiResponse, toolName);
        console.log(`📝 Extracted arguments for ${toolName}:`, args);
        
        // Create tool execution data
        const execution: ToolExecutionData = {
          id: `${Date.now()}_${toolName}`,
          name: toolName,
          arguments: args,
          status: 'pending',
        };

        // Add execution to message
        useChatStateStore.setState(state => ({
          chats: state.chats.map(c => {
            if (c.id === chatId) {
              const updatedMessages = [...c.messages];
              if (updatedMessages[messageIndex]) {
                const message = updatedMessages[messageIndex];
                updatedMessages[messageIndex] = {
                  ...message,
                  toolExecutions: [...(message.toolExecutions || []), execution]
                };
              }
              return { ...c, messages: updatedMessages };
            }
            return c;
          })
        }));

        // Check OAuth authentication before executing the tool
        const requiresOAuth = needsOAuthAuthentication(toolName);
        
        if (requiresOAuth) {
          // Check if user is already authenticated for this provider
          const providerId = getProviderIdForTool(toolName);
          console.log(`🔐 Checking OAuth for provider: ${providerId}`);
          
          const connections = await mcpIntegrationService.getUserConnections('default-user');
          const isAuthenticated = connections.some(conn => conn.providerId === providerId);
          
          if (!isAuthenticated) {
            execution.status = 'requires_auth';
            execution.error = `Authentication required for ${providerId}. Starting OAuth flow...`;
            
            // Update status to show OAuth is starting
            useChatStateStore.setState(state => ({
              chats: state.chats.map(c => {
                if (c.id === chatId) {
                  const updatedMessages = [...c.messages];
                  if (updatedMessages[messageIndex]) {
                    const message = updatedMessages[messageIndex];
                    const executions = message.toolExecutions?.map(exec => 
                      exec.id === execution.id ? execution : exec
                    ) || [];
                    updatedMessages[messageIndex] = { ...message, toolExecutions: executions };
                  }
                  return { ...c, messages: updatedMessages };
                }
                return c;
              })
            }));
            
            // Start OAuth flow in external browser and poll until connected
            try {
              const authUrl = await mcpIntegrationService.startAuth(providerId, 'default-user');

              if (window.electronAPI?.openExternal) {
                await window.electronAPI.openExternal(authUrl);
              } else {
                window.open(authUrl, '_blank');
              }

              // Poll server for new connection
              const start = Date.now();
              const timeoutMs = 5 * 60 * 1000; // 5 minutes
              const poll = async (): Promise<void> => {
                try {
                  const conns = await mcpIntegrationService.getUserConnections('default-user');
                  const ok = conns.some(c => c.providerId === providerId);
                  if (ok) {
                    execution.status = 'pending';
                    execution.error = undefined;
                    setTimeout(() => {
                      get().executeToolsInMessage(chatId, messageIndex, aiResponse);
                    }, 500);
                    return;
                  }
                } catch {
                  // keep polling
                }
                if (Date.now() - start > timeoutMs) {
                  execution.status = 'failed';
                  execution.error = 'Authentication timed out';
                  useChatStateStore.setState(state => ({
                    chats: state.chats.map(c => {
                      if (c.id === chatId) {
                        const updatedMessages = [...c.messages];
                        if (updatedMessages[messageIndex]) {
                          const message = updatedMessages[messageIndex];
                          const executions = message.toolExecutions?.map(exec =>
                            exec.id === execution.id ? execution : exec
                          ) || [];
                          updatedMessages[messageIndex] = { ...message, toolExecutions: executions };
                        }
                        return { ...c, messages: updatedMessages };
                      }
                      return c;
                    })
                  }));
                  return;
                }
                setTimeout(poll, 1000);
              };
              poll();
            } catch (error) {
              execution.status = 'failed';
              execution.error = `Failed to start authentication: ${error}`;
              useChatStateStore.setState(state => ({
                chats: state.chats.map(c => {
                  if (c.id === chatId) {
                    const updatedMessages = [...c.messages];
                    if (updatedMessages[messageIndex]) {
                      const message = updatedMessages[messageIndex];
                      const executions = message.toolExecutions?.map(exec =>
                        exec.id === execution.id ? execution : exec
                      ) || [];
                      updatedMessages[messageIndex] = { ...message, toolExecutions: executions };
                    }
                    return { ...c, messages: updatedMessages };
                  }
                  return c;
                })
              }));
            }

            return;
          } else {
            console.log(`✅ OAuth authenticated for ${providerId}`);
          }
        }

        // Execute the tool
        try {
          execution.status = 'executing';
          useChatStateStore.setState(state => ({
            chats: state.chats.map(c => {
              if (c.id === chatId) {
                const updatedMessages = [...c.messages];
                if (updatedMessages[messageIndex]) {
                  const message = updatedMessages[messageIndex];
                  const executions = (message.toolExecutions?.map(exec => 
                    exec.id === execution.id ? { ...exec, status: 'executing' as const } : exec
                  ) || []) as ToolExecutionData[];
                  updatedMessages[messageIndex] = { ...message, toolExecutions: executions as ToolExecutionData[] };
                }
                return { ...c, messages: updatedMessages };
              }
              return c;
            })
          }));

          console.log(`🚀 Executing tool: ${toolName} with args:`, args);
          const currentAgentId = useAgentStore.getState().currentAgentId || undefined;
          const result = await mcpIntegrationService.executeTool(toolName, args, 'default-user', currentAgentId);
          console.log(`✅ Tool execution completed:`, result);
          
          execution.status = 'completed';
          execution.result = result;
          
        } catch (error) {
          const errMsg = error instanceof Error ? error.message : String(error);
          // If server indicates auth is required, prompt OAuth and retry
          if (/authentication required/i.test(errMsg) || /oauth/i.test(errMsg)) {
            execution.status = 'requires_auth';
            useChatStateStore.setState(state => ({
              chats: state.chats.map(c => {
                if (c.id === chatId) {
                  const updatedMessages = [...c.messages];
                  if (updatedMessages[messageIndex]) {
                    const message = updatedMessages[messageIndex];
                    const executions = (message.toolExecutions?.map(exec => 
                      exec.id === execution.id ? execution : exec
                    ) || []) as ToolExecutionData[];
                    updatedMessages[messageIndex] = { ...message, toolExecutions: executions as ToolExecutionData[] };
                  }
                  return { ...c, messages: updatedMessages };
                }
                return c;
              })
            }));

            try {
              const providerId = getProviderIdForTool(toolName);
              const authUrl = await mcpIntegrationService.startAuth(providerId, 'default-user');
              if (window.electronAPI?.openExternal) {
                await window.electronAPI.openExternal(authUrl);
              } else {
                window.open(authUrl, '_blank');
              }
              const start = Date.now();
              const timeoutMs = 5 * 60 * 1000;
              const poll = async (): Promise<void> => {
                try {
                  const conns = await mcpIntegrationService.getUserConnections('default-user');
                  const ok = conns.some(c => c.providerId === providerId);
                  if (ok) {
                    // Retry execution
                    setTimeout(() => {
                      get().executeToolsInMessage(chatId, messageIndex, aiResponse);
                    }, 500);
                    return;
                  }
              } catch (e) { void e; }
                if (Date.now() - start > timeoutMs) {
                  execution.status = 'failed';
                  execution.error = 'Authentication timed out';
                  useChatStateStore.setState(state => ({
                    chats: state.chats.map(c => {
                      if (c.id === chatId) {
                        const updatedMessages = [...c.messages];
                        if (updatedMessages[messageIndex]) {
                          const message = updatedMessages[messageIndex];
                          const executions = (message.toolExecutions?.map(exec => 
                            exec.id === execution.id ? execution : exec
                          ) || []) as ToolExecutionData[];
                          updatedMessages[messageIndex] = { ...message, toolExecutions: executions as ToolExecutionData[] };
                        }
                        return { ...c, messages: updatedMessages };
                      }
                      return c;
                    })
                  }));
                  return;
                }
                setTimeout(poll, 1000);
              };
              poll();
              return;
            } catch (e) {
              // Fall through to failure
            }

          }
          execution.status = 'failed';
          execution.error = errMsg || 'Tool execution failed';
        }

        // Update final status
        useChatStateStore.setState(state => ({
          chats: state.chats.map(c => {
            if (c.id === chatId) {
              const updatedMessages = [...c.messages];
              if (updatedMessages[messageIndex]) {
                const message = updatedMessages[messageIndex];
                const executions = (message.toolExecutions?.map(exec => 
                  exec.id === execution.id ? execution : exec
                ) || []) as ToolExecutionData[];
                updatedMessages[messageIndex] = { ...message, toolExecutions: executions as ToolExecutionData[] };
              }
              return { ...c, messages: updatedMessages };
            }
            return c;
          })
        }));
      }
    } catch (error) {
      console.error('Error executing tools in message:', error);
    }
  },

  proposeActions: (chatId: string, actions: ProposedAction[]) => {
    set(state => ({
      proposedActions: {
        ...state.proposedActions,
        [chatId]: actions
      }
    }));
  },

  approveAction: async (chatId: string, actionId: string, approvalType: 'once' | 'session') => {
    // Update action history
    set(state => ({
      actionHistory: {
        ...state.actionHistory,
        [actionId]: 'approved'
      }
    }));
    
    // First try to find the action in the store's proposed actions
    const { proposedActions, executingActions } = get();
    const actions = proposedActions[chatId] || [];
    let action = actions.find(a => a.id === actionId);
    
    // If not found in store, try to find it in the message's proposed actions
    if (!action) {
      const { chats } = useChatStateStore.getState();
      const chat = chats.find(c => c.id === chatId);
      if (chat) {
        for (const message of chat.messages) {
          if (message.proposedActions) {
            const messageAction = message.proposedActions.find(a => a.id === actionId);
            if (messageAction) {
              action = messageAction;
              break;
            }
          }
        }
      }
    }
    
    if (!action) {
      console.error('Action not found:', actionId);
      return;
    }

    // Add to executing actions
    const executingAction: ApprovedAction = {
      ...action,
      status: 'executing',
      startTime: new Date()
    };

    set(state => ({
      executingActions: {
        ...state.executingActions,
        [chatId]: [...(state.executingActions[chatId] || []), executingAction]
      },
      proposedActions: {
        ...state.proposedActions,
        [chatId]: state.proposedActions[chatId]?.filter(a => a.id !== actionId) || []
      }
    }));

    try {
      // Normalize arguments
      const normArgs = Object.entries(action.arguments).reduce((acc, [key, value]) => {
        acc[key] = typeof value === 'string' ? value.trim() : value;
        return acc;
      }, {} as Record<string, any>);

      console.log(`🚀 Executing approved action: ${action.tool} with args:`, normArgs);
      const result = await mcpIntegrationService.executeTool(action.tool, normArgs, 'default-user');
      console.log(`✅ Action execution completed:`, result);
      
      // Update action status
      set(state => ({
        executingActions: {
          ...state.executingActions,
          [chatId]: state.executingActions[chatId]?.map(a => 
            a.id === actionId ? { 
              ...a, 
              status: 'completed', 
              result,
              endTime: new Date() 
            } : a
          ) || []
        }
      }));
      
      // Continue the conversation with the tool result
      await continueConversationWithResult(chatId, action.tool, result);
      
    } catch (error) {
      const errMsg = error instanceof Error ? error.message : String(error);
      console.error('Action execution failed:', errMsg);

      // If auth is required, start OAuth and retry automatically
      if (/authentication required/i.test(errMsg) || /oauth/i.test(errMsg)) {
        const providerId = getProviderIdForTool(action.tool);
        
        // Check if we have a valid provider
        if (providerId === 'unknown') {
          console.error('Unknown provider for tool:', action.tool);
          set(state => ({
            executingActions: {
              ...state.executingActions,
              [chatId]: state.executingActions[chatId]?.map(a => 
                a.id === actionId ? { 
                  ...a, 
                  status: 'failed', 
                  error: `Unknown provider for tool: ${action.tool}`,
                  endTime: new Date() 
                } : a
              ) || []
            }
          }));
          return;
        }
        
        try {
          console.log(`🔐 Starting OAuth for provider: ${providerId}`);
          const authUrl = await mcpIntegrationService.startAuth(providerId, 'default-user');
          console.log(`🔐 Auth URL received: ${authUrl}`);
          
          if (window.electronAPI?.openExternal) {
            await window.electronAPI.openExternal(authUrl);
          } else {
            window.open(authUrl, '_blank');
          }
          
          const start = Date.now();
          const timeoutMs = 5 * 60 * 1000;
          const poll = async (): Promise<void> => {
            try {
              const conns = await mcpIntegrationService.getUserConnections('default-user');
              const ok = conns.some(c => c.providerId === providerId);
              if (ok) {
                console.log(`✅ OAuth completed for ${providerId}, retrying action`);
                // Retry
                setTimeout(() => {
                  get().approveAction(chatId, actionId, approvalType);
                }, 500);
                return;
              }
            } catch (e) { 
              console.error('Error checking connections:', e);
            }
            if (Date.now() - start > timeoutMs) {
              console.log(`⏰ OAuth timeout for ${providerId}`);
              // Update to failed
              set(state => ({
                executingActions: {
                  ...state.executingActions,
                  [chatId]: state.executingActions[chatId]?.map(a => 
                    a.id === actionId ? { 
                      ...a, 
                      status: 'failed', 
                      error: 'Authentication timed out',
                      endTime: new Date() 
                    } : a
                  ) || []
                }
              }));
              return;
            }
            setTimeout(poll, 1000);
          };
          poll();
          return;
        } catch (e) {
          console.error('Error starting OAuth:', e);
          // fall through to failed
        }
      }

      // Update action status to failed
      set(state => ({
        executingActions: {
          ...state.executingActions,
          [chatId]: state.executingActions[chatId]?.map(a => 
            a.id === actionId ? { 
              ...a, 
              status: 'failed', 
              error: errMsg,
              endTime: new Date() 
            } : a
          ) || []
        }
      }));
      
      // Continue the conversation with failure feedback to trigger new actions
      if (!/authentication required|oauth|setup/i.test(errMsg)) {
        const { sendMessage } = useMessageStore.getState();
        const errorMessage = `The ${action.tool} action failed: ${errMsg}. Please suggest an alternative approach to complete the original request.`;
        await sendMessage(errorMessage, chatId);
      }
    }
  },

  rejectAction: async (chatId: string, actionId: string, feedback?: string) => {
    // Update action history
    set(state => ({
      actionHistory: {
        ...state.actionHistory,
        [actionId]: 'rejected'
      },
      proposedActions: {
        ...state.proposedActions,
        [chatId]: state.proposedActions[chatId]?.filter(a => a.id !== actionId) || []
      }
    }));
    
    // Continue the conversation with rejection feedback
    const { sendMessage } = useMessageStore.getState();
    const rejectionMessage = feedback 
      ? `Action rejected. Feedback: ${feedback}`
      : 'Action rejected.';
    await sendMessage(rejectionMessage, chatId);
  },

  clearProposedActions: (chatId: string) => {
    set(state => ({
      proposedActions: {
        ...state.proposedActions,
        [chatId]: []
      }
    }));
  },

  getActionStatus: (actionId: string) => {
    const { actionHistory } = get();
    return actionHistory[actionId] || 'pending';
  },

  setActionStatus: (actionId: string, status: 'approved' | 'rejected' | 'pending') => {
    set(state => ({
      actionHistory: {
        ...state.actionHistory,
        [actionId]: status
      }
    }));
  }
}));
