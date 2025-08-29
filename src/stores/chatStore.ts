import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { Message, Chat, Provider } from '../components/types';
import { mcpToolService } from '../services/mcpToolService';
import { mcpIntegrationService } from '../services/mcpIntegrationService';
import { ToolExecutionData } from '../components/ToolExecution';
import { ProposedAction, ApprovedAction } from '../components/ActionProposal';

export type View = 'home' | 'chat-list' | 'chat' | 'tools' | 'tasks' | 'settings';

interface ChatState {
  // State
  chats: Chat[];
  currentChatId: string | null;
  currentView: View;
  provider: Provider;
  selectedModel: string;
  activeStreamId: string | null;
  
  // Action proposal state
  proposedActions: { [chatId: string]: ProposedAction[] };
  sessionApprovals: { [tool: string]: boolean }; // Tools approved for the entire session
  executingActions: { [chatId: string]: ApprovedAction[] };
  
  // Actions
  createChat: (initialMessage?: string) => string;
  sendMessage: (content: string, chatId?: string) => Promise<void>;
  updateMessageContent: (chatId: string, messageIndex: number, content: string) => void;
  setCurrentChat: (chatId: string | null) => void;
  setCurrentView: (view: View) => void;
  setProvider: (provider: Provider) => void;
  setSelectedModel: (model: string) => void;
  selectChat: (chatId: string) => void;
  deleteChat: (chatId: string) => void;
  clearChats: () => void;
  initializeExampleChats: () => void;
  testToolDetection: (testResponse: string) => void;
  executeToolsInMessage: (chatId: string, messageIndex: number, aiResponse: string) => Promise<void>;
  cancelActiveStream: () => void;
  
  // Action approval methods
  proposeActions: (chatId: string, actions: ProposedAction[]) => void;
  approveAction: (chatId: string, actionId: string, approvalType: 'once' | 'session') => Promise<void>;
  rejectAction: (chatId: string, actionId: string, feedback?: string) => void;
  clearProposedActions: (chatId: string) => void;
}

// Helper function to generate chat title
const generateChatTitle = (firstMessage: string) => {
  const words = firstMessage.split(' ').slice(0, 5);
  return words.join(' ') + (firstMessage.split(' ').length > 5 ? '...' : '');
};

// Helper function to determine if a tool needs OAuth authentication
const needsOAuthAuthentication = (toolName: string): boolean => {
  return (
    toolName.startsWith('gmail_') ||
    toolName.startsWith('calendar_') ||
    toolName.startsWith('drive_') ||
    toolName.startsWith('outlook_') ||
    toolName.startsWith('onedrive_')
  );
};

// Helper function to get provider ID for a tool
const getProviderIdForTool = (toolName: string): string => {
  if (toolName.startsWith('gmail_') || toolName.startsWith('calendar_') || toolName.startsWith('drive_')) {
    return 'google';
  } else if (toolName.startsWith('outlook_') || toolName.startsWith('onedrive_')) {
    return 'microsoft';
  }
  return 'unknown';
};

// Helper function to calculate confidence for tool execution based on context
const calculateToolConfidence = (aiResponse: string, toolName: string, args: Record<string, any>): number => {
  let confidence = 0.0;
  
  // Base confidence if tool arguments are well-formed
  const hasRequiredArgs = Object.keys(args).length > 0;
  if (hasRequiredArgs) confidence += 0.3;
  
  // Higher confidence for tools with specific patterns
  if (toolName.includes('send_message') || toolName.includes('email')) {
    // Email needs recipient and content
    if (args.to && args.body) confidence += 0.4;
    if (args.subject) confidence += 0.2;
    
    // Look for explicit email language
    if (aiResponse.toLowerCase().includes('send an email') || 
        aiResponse.toLowerCase().includes('email them') ||
        aiResponse.toLowerCase().includes('compose email')) {
      confidence += 0.3;
    }
  } else if (toolName.includes('calendar') || toolName.includes('event')) {
    // Calendar needs event details
    if (args.summary || args.title) confidence += 0.3;
    if (args.start_date || args.start_time) confidence += 0.3;
    
    // Look for explicit calendar language
    if (aiResponse.toLowerCase().includes('create event') || 
        aiResponse.toLowerCase().includes('schedule') ||
        aiResponse.toLowerCase().includes('add to calendar')) {
      confidence += 0.4;
    }
  }
  
  // Lower confidence if there are uncertainty markers
  const uncertaintyMarkers = ['might', 'maybe', 'perhaps', 'could', 'should i', 'would you like'];
  for (const marker of uncertaintyMarkers) {
    if (aiResponse.toLowerCase().includes(marker)) {
      confidence -= 0.2;
      break;
    }
  }
  
  // Higher confidence for imperative language
  const imperativeMarkers = ['send this', 'create this', 'do this', 'execute', 'run'];
  for (const marker of imperativeMarkers) {
    if (aiResponse.toLowerCase().includes(marker)) {
      confidence += 0.2;
      break;
    }
  }
  
  return Math.max(0, Math.min(1, confidence)); // Clamp between 0 and 1
};

// Helper function to create proposed actions from detected tools
const createProposedActionsFromMessage = (aiResponse: string, fullContext?: string): { actions: ProposedAction[], confidence: number } => {
  const actions: ProposedAction[] = [];
  
  // Extract tool_use blocks
  const toolUsePattern = /<tool_use>([\s\S]*?)<\/tool_use>/gi;
  const matches = [...aiResponse.matchAll(toolUsePattern)];
  
  for (const match of matches) {
    const toolBlock = match[1];
    
    // Extract tool name
    const toolNameMatch = toolBlock.match(/tool_name:\s*(.+)/);
    if (!toolNameMatch) continue;
    
    const toolName = toolNameMatch[1].trim();
    
    // Extract description
    const descMatch = toolBlock.match(/description:\s*(.+)/);
    const description = descMatch ? descMatch[1].trim() : `Execute ${toolName}`;
    
    // Parse arguments from the surrounding context
    const args: Record<string, any> = {};
    
    // Extract parameters from the broader context (including original user message)
    // For email tools, look through the conversation history for email parameters
    if (toolName.includes('send_message') || toolName.includes('email')) {
      // Use full context if available, otherwise just AI response
      const searchText = fullContext || aiResponse;
      
      // Look for email addresses anywhere in the conversation
      const emailMatch = searchText.match(/([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/i);
      if (emailMatch) {
        args.to = emailMatch[1];
      }
      
      // Look for subject/title patterns
      const subjectPatterns = [
        /(?:subject|title)[\s:]+["']?([^"'\n]+)["']?/i,
        /with (?:title|subject)[\s:]+["']?([^"'\n]+)["']?/i,
        /titled[\s:]+["']?([^"'\n]+)["']?/i
      ];
      
      for (const pattern of subjectPatterns) {
        const match = searchText.match(pattern);
        if (match && match[1].trim()) {
          args.subject = match[1].trim();
          break;
        }
      }
      
      // Look for content patterns
      const contentPatterns = [
        /(?:content|body|message)[\s:]+["']?([^"'\n]+)["']?/i,
        /with content[\s:]+["']?([^"'\n]+)["']?/i,
        /saying[\s:]+["']?([^"'\n]+)["']?/i
      ];
      
      for (const pattern of contentPatterns) {
        const match = searchText.match(pattern);
        if (match && match[1].trim()) {
          args.body = match[1].trim();
          break;
        }
      }
      
      // If no specific content found, use a simple default
      if (!args.body && args.subject) {
        args.body = `Hello,\n\nThis is a message with subject: ${args.subject}\n\nBest regards`;
      }
    }
    
    // Look for calendar-related parameters  
    if (toolName.includes('calendar') || toolName.includes('event')) {
      const titleMatch = aiResponse.match(/(?:title|event|meeting|summary).*?["']([^"']+)["']/i);
      if (titleMatch) args.summary = titleMatch[1];
      
      const dateMatch = aiResponse.match(/(\d{4}-\d{2}-\d{2})/);
      if (dateMatch) args.start_date = dateMatch[1];
      
      const timeMatch = aiResponse.match(/(\d{1,2}:\d{2}(?:\s*[AP]M)?)/i);
      if (timeMatch) args.start_time = timeMatch[1];
    }
    
    // If no specific args found, try to extract from structured format
    if (Object.keys(args).length === 0) {
      // Look for parameter patterns in the message
      const paramPattern = /(\w+):\s*([^,\n]+)/g;
      const paramMatches = [...toolBlock.matchAll(paramPattern)];
      
      for (const paramMatch of paramMatches) {
        const key = paramMatch[1].toLowerCase();
        const value = paramMatch[2].trim().replace(/['"]/g, '');
        if (!key.includes('tool') && !key.includes('description') && value.length < 200) {
          args[key] = value;
        }
      }
    }
    
    const actionConfidence = calculateToolConfidence(aiResponse, toolName, args);
    
    actions.push({
      id: `action_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`,
      tool: toolName,
      description,
      arguments: args,
      reasoning: `Based on your request, I need to use ${toolName} to ${description.toLowerCase()}`
    });
  }
  
  // Calculate overall confidence (average of all actions)
  const overallConfidence = actions.length > 0 ? 
    actions.reduce((sum, action) => sum + calculateToolConfidence(aiResponse, action.tool, action.arguments), 0) / actions.length : 0;
  
  return { actions, confidence: overallConfidence };
};

// Helper function to parse tool arguments from AI response
const parseToolArgumentsFromMessage = async (message: string, toolName: string): Promise<Record<string, any>> => {
  const args: Record<string, any> = {};
  
  // First try to extract from structured tool_use format
  const toolUsePattern = /<tool_use>[\s\S]*?<\/tool_use>/gi;
  const toolUseMatch = toolUsePattern.exec(message);
  
  let sourceText = message;
  if (toolUseMatch) {
    // If we have a tool_use block, also look at the surrounding context
    sourceText = message;
  }
  
  // Try to extract common email patterns
  if (toolName.includes('gmail') || toolName.includes('email')) {
    // Extract email addresses
    const emailPattern = /(?:to|recipient|send to)\s*:?\s*([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/gi;
    const emailMatch = emailPattern.exec(message);
    if (emailMatch) {
      args.to = emailMatch[1];
    }
    
    // Extract subject
    const subjectPattern = /(?:subject|title)\s*:?\s*["']([^"']+)["']|(?:subject|title)\s*:?\s*([^\n.]+)/gi;
    const subjectMatch = subjectPattern.exec(message);
    if (subjectMatch) {
      args.subject = subjectMatch[1] || subjectMatch[2]?.trim();
    }
    
    // Extract body content
    const bodyPattern = /(?:body|message|content)\s*:?\s*["']([^"']+)["']|(?:says?|message)\s*:?\s*["']([^"']+)["']/gi;
    const bodyMatch = bodyPattern.exec(message);
    if (bodyMatch) {
      args.body = bodyMatch[1] || bodyMatch[2];
    }
  }
  
  // Try to extract calendar event patterns
  if (toolName.includes('calendar') || toolName.includes('event')) {
    // Extract event title - look for meeting/appointment subjects
    const titlePatterns = [
      /(?:schedule|create)\s+(?:a\s+)?(?:meeting|event|appointment)\s+(?:with\s+)?([^.]+?)(?:\s+at|\s+on|\s+for|$)/gi,
      /(?:meeting|event|appointment)\s*:?\s*["']([^"']+)["']/gi,
      /(?:meeting|event|appointment)\s+(?:called|titled|named)\s+["']([^"']+)["']/gi
    ];
    
    for (const pattern of titlePatterns) {
      const match = pattern.exec(message);
      if (match) {
        args.title = match[1].trim();
        break;
      }
    }
    
    // If no explicit title found, generate from context
    if (!args.title) {
      const withMatch = /(?:meeting|event|appointment)\s+with\s+([^.]+?)(?:\s+at|\s+on|$)/gi.exec(message);
      if (withMatch) {
        args.title = `Meeting with ${withMatch[1].trim()}`;
      } else {
        args.title = 'New Meeting';
      }
    }
    
    // Extract participants
    const participantPattern = /(?:with|invite)\s+([a-zA-Z\s,]+?)(?:\s+at|\s+on|\s+today|\s+tomorrow|$)/gi;
    const participantMatch = participantPattern.exec(message);
    if (participantMatch) {
      args.participants = participantMatch[1].trim();
    }
    
    // Extract date/time patterns
    const timePatterns = [
      /at\s+(\d{1,2}(?::\d{2})?\s*(?:AM|PM))/gi,
      /(\d{1,2}:\d{2}\s*(?:AM|PM))/gi,
      /(\d{1,2}\s*(?:AM|PM))/gi
    ];
    
    for (const pattern of timePatterns) {
      const match = pattern.exec(message);
      if (match) {
        args.time = match[1].trim();
        break;
      }
    }
    
    // Extract date
    const datePatterns = [
      /(today|tomorrow)/gi,
      /(?:on\s+)?(\d{1,2}\/\d{1,2}\/\d{4})/gi,
      /(?:on\s+)?(\d{4}-\d{2}-\d{2})/gi,
      /(monday|tuesday|wednesday|thursday|friday|saturday|sunday)/gi
    ];
    
    for (const pattern of datePatterns) {
      const match = pattern.exec(message);
      if (match) {
        args.date = match[1].toLowerCase();
        break;
      }
    }
    
    // Default to today if no date specified
    if (!args.date) {
      args.date = 'today';
    }
  }
  
  return args;
};

// Example chats data
const createExampleChats = (): Chat[] => [
  {
    id: 'example-1',
    title: 'Schedule a meeting at 3PM with Brian today',
    messages: [
      { role: 'user', content: 'Schedule a meeting at 3PM with Brian today' },
      { role: 'assistant', content: 'I\'ll help you schedule a meeting with Brian at 3PM today. Let me use the calendar_create_event tool to create this calendar event for you.' }
    ],
    createdAt: new Date(Date.now() - 2 * 60 * 60 * 1000), // 2 hours ago
    updatedAt: new Date(Date.now() - 2 * 60 * 60 * 1000)
  },
  {
    id: 'example-2',
    title: 'Help me generate charts for pager duty alerts in the past week',
    messages: [
      { role: 'user', content: 'Help me generate charts for pager duty alerts in the past week' },
      { role: 'assistant', content: 'I\'ll help you create charts for PagerDuty alerts from the last 7 days. Let me gather the alert data and create visualizations showing incident frequency, response times, and resolution patterns.' }
    ],
    createdAt: new Date(Date.now() - 24 * 60 * 60 * 1000), // 1 day ago
    updatedAt: new Date(Date.now() - 24 * 60 * 60 * 1000)
  },
  {
    id: 'example-3',
    title: 'Analyze the performance impact of the latest deployment',
    messages: [
      { role: 'user', content: 'Analyze the performance impact of the latest deployment' },
      { role: 'assistant', content: 'I\'ll analyze the performance metrics before and after the latest deployment to identify any impact on response times, error rates, and system resources.' }
    ],
    createdAt: new Date(Date.now() - 3 * 24 * 60 * 60 * 1000), // 3 days ago
    updatedAt: new Date(Date.now() - 3 * 24 * 60 * 60 * 1000)
  },
  {
    id: 'example-4',
    title: 'Investigate the spike in 5xx errors from 2 hours ago',
    messages: [
      { role: 'user', content: 'Investigate the spike in 5xx errors from 2 hours ago' },
      { role: 'assistant', content: 'I\'ll investigate the 5xx error spike that occurred 2 hours ago. Let me check the error logs, monitoring dashboards, and system metrics to identify the root cause.' }
    ],
    createdAt: new Date(Date.now() - 4 * 24 * 60 * 60 * 1000), // 4 days ago
    updatedAt: new Date(Date.now() - 4 * 24 * 60 * 60 * 1000)
  }
];

export const useChatStore = create<ChatState>()(
  persist(
    (set, get) => ({
      // Initial state
      chats: createExampleChats(),
      currentChatId: null,
      currentView: 'home',
      provider: 'ollama', // Default to Ollama since no API key is available
      selectedModel: 'gemma3:270m', // Default model for Ollama
      activeStreamId: null,
      
      // Action proposal state
      proposedActions: {},
      sessionApprovals: {},
      executingActions: {},

  // Actions
  createChat: (initialMessage?: string) => {
    const newChat: Chat = {
      id: Date.now().toString(),
      title: initialMessage ? generateChatTitle(initialMessage) : 'New Chat',
      messages: initialMessage ? [{ role: "user", content: initialMessage }] : [],
      createdAt: new Date(),
      updatedAt: new Date()
    };

    set(state => ({
      chats: [newChat, ...state.chats],
      currentChatId: newChat.id,
      currentView: 'chat'
    }));

    // If there's an initial message, send it immediately
    if (initialMessage) {
      // Use setTimeout to ensure state is updated before sending
      setTimeout(() => {
        get().sendMessage(initialMessage, newChat.id);
      }, 0);
    }

    return newChat.id;
  },

  cancelActiveStream: () => {
    const newId = `${Date.now()}_${Math.random().toString(36).slice(2)}`;
    set({ activeStreamId: newId });
    try { window.electronAPI?.removeChatStreamListener?.(); } catch (e) { /* noop */ }
    try { window.electronAPI?.browserAgent?.removeStreamListener?.(); } catch (e) { /* noop */ }
  },

  sendMessage: async (content: string, chatId?: string) => {
    const { currentChatId, chats, provider, selectedModel } = get();
    const targetChatId = chatId || currentChatId;
    
    if (!targetChatId) {
      console.error('No target chat ID provided');
      return;
    }

    const newMessage: Message = { role: "user", content };
    
    // Check if the message is already in the chat
    const currentChat = chats.find(chat => chat.id === targetChatId);
    if (!currentChat) return;
    
    const messageAlreadyExists = currentChat.messages.some(m => m.role === 'user' && m.content === content);
    
    if (!messageAlreadyExists) {
      // Update chat with new message
      set(state => ({
        chats: state.chats.map(chat => {
          if (chat.id === targetChatId) {
            const updatedMessages = [...chat.messages, newMessage];
            return {
              ...chat,
              title: chat.messages.length === 0 ? generateChatTitle(content) : chat.title,
              messages: updatedMessages,
              updatedAt: new Date()
            };
          }
          return chat;
        })
      }));
    }

    // Cancel any in-flight stream before starting a new one
    get().cancelActiveStream();

    // Add empty assistant message for streaming
    const assistantMessage: Message = { role: "assistant", content: "" };
    set(state => ({
      chats: state.chats.map(chat => {
        if (chat.id === targetChatId) {
          return {
            ...chat,
            messages: [...chat.messages, assistantMessage],
            updatedAt: new Date()
          };
        }
        return chat;
      })
    }));

    try {
      const updatedChats = get().chats;
      const currentChat = updatedChats.find(chat => chat.id === targetChatId);
      if (!currentChat) return;

      // Get all messages including the new one (if it wasn't already added)
      const allMessages = messageAlreadyExists ? currentChat.messages : [...currentChat.messages, newMessage];
      
      // Create a new stream session id and store it
      const myStreamId = `${Date.now()}_${Math.random().toString(36).slice(2)}`;
      set({ activeStreamId: myStreamId });

      // Remove any existing listeners first
      window.electronAPI.removeChatStreamListener();
      
      // Set up streaming listener
      const streamHandler = (data: { text: string, done: boolean }) => {
        // Ignore updates from stale streams
        if (get().activeStreamId !== myStreamId) return;
        // Update the last assistant message with streaming content
        set(state => ({
          chats: state.chats.map(chat => {
            if (chat.id === targetChatId) {
              const updatedMessages = [...chat.messages];
              const lastMessage = updatedMessages[updatedMessages.length - 1];
              if (lastMessage && lastMessage.role === 'assistant') {
                updatedMessages[updatedMessages.length - 1] = {
                  ...lastMessage,
                  content: lastMessage.content + data.text
                };
              }
              return {
                ...chat,
                messages: updatedMessages,
                updatedAt: new Date()
              };
            }
            return chat;
          })
        }));

        // When streaming is done, check for tool calls in AI response
        if (data.done) {
          if (get().activeStreamId !== myStreamId) return;
          window.electronAPI.removeChatStreamListener();
          
          // Get the AI response and check for proper tool calls
          const currentChats = get().chats;
          const currentChat = currentChats.find(chat => chat.id === targetChatId);
          if (currentChat) {
            const lastMessage = currentChat.messages[currentChat.messages.length - 1];
            if (lastMessage && lastMessage.role === 'assistant' && lastMessage.content.trim()) {
              console.log('🔍 AI response completed, checking for tools in:', lastMessage.content);
              
              // Clean tool_use tags from the displayed message content
              const cleanContent = lastMessage.content.replace(/<tool_use>[\s\S]*?<\/tool_use>/gi, '').trim();
              
              // Update the message with cleaned content
              set(state => ({
                chats: state.chats.map(chat => {
                  if (chat.id === targetChatId) {
                    const updatedMessages = [...chat.messages];
                    const messageIndex = updatedMessages.length - 1;
                    if (updatedMessages[messageIndex]) {
                      updatedMessages[messageIndex] = {
                        ...updatedMessages[messageIndex],
                        content: cleanContent
                      };
                    }
                    return {
                      ...chat,
                      messages: updatedMessages,
                      updatedAt: new Date()
                    };
                  }
                  return chat;
                })
              }));
              
              // Propose actions instead of executing immediately
              setTimeout(() => {
                // Get the full conversation context for better parameter extraction
                const currentChats = get().chats;
                const chat = currentChats.find(c => c.id === targetChatId);
                const fullContext = chat ? chat.messages.map(m => m.content).join('\n') : lastMessage.content;
                
                const { actions: proposedActions, confidence } = createProposedActionsFromMessage(lastMessage.content, fullContext);
                if (proposedActions.length > 0) {
                  console.log(`🎯 Proposing actions (confidence: ${confidence.toFixed(2)}):`, proposedActions);
                  
                  // Store actions in the message itself for inline display
                  set(state => ({
                    chats: state.chats.map(chat => {
                      if (chat.id === targetChatId) {
                        const updatedMessages = [...chat.messages];
                        const messageIndex = updatedMessages.length - 1;
                        if (updatedMessages[messageIndex]) {
                          updatedMessages[messageIndex] = {
                            ...updatedMessages[messageIndex],
                            proposedActions: proposedActions,
                            confidence: confidence
                          };
                        }
                        return {
                          ...chat,
                          messages: updatedMessages,
                          updatedAt: new Date()
                        };
                      }
                      return chat;
                    })
                  }));
                  
                  // Auto-execute if confidence is high (>= 0.8) or tool is session-approved
                  const { sessionApprovals } = get();
                  const CONFIDENCE_THRESHOLD = 0.8;
                  
                  for (const action of proposedActions) {
                    if (sessionApprovals[action.tool]) {
                      console.log(`⚡ Auto-executing session-approved tool: ${action.tool}`);
                      get().approveAction(targetChatId, action.id, 'session');
                    } else if (confidence >= CONFIDENCE_THRESHOLD) {
                      console.log(`🚀 Auto-executing high-confidence tool (${confidence.toFixed(2)}): ${action.tool}`);
                      // Auto-approve with a slight delay to show the proposal briefly
                      setTimeout(() => {
                        get().approveAction(targetChatId, action.id, 'once');
                      }, 1500);
                    }
                  }
                }
              }, 100);
            }
          }
          return;
        }
      };
      
      window.electronAPI.onChatStream(streamHandler);

      // Check if this is a web-related request
      const webKeywords = [
        'browser', 'web', 'click', 'navigate', 'website', 'page', 'site',
        'search', 'find', 'look up', 'go to', 'visit', 'open', 'load',
        'stocks', 'finance', 'market', 'price', 'trading', 'yahoo', 'google',
        'news', 'article', 'blog', 'forum', 'social', 'twitter', 'facebook',
        'linkedin', 'reddit', 'youtube', 'video', 'stream', 'live',
        'automate', 'scrape', 'extract', 'data', 'information'
      ];
      
      const isWebRequest = webKeywords.some(keyword => 
        content.toLowerCase().includes(keyword.toLowerCase())
      );
      
      console.log('🔍 Web request detection:', { content, isWebRequest, hasBrowserAgent: !!window.electronAPI?.browserAgent });
      
      if (isWebRequest && window.electronAPI?.browserAgent) {
        // Use browser agent for web automation tasks
        console.log('🌐 Using browser agent for web request:', content);
        
        window.electronAPI.browserAgent.removeStreamListener();
        
        const streamHandler = (data: any) => {
          if (get().activeStreamId !== myStreamId) return;
          console.log('🤖 Browser agent stream data received:', data);
          
          // Update the last assistant message with browser agent progress
          set(state => {
            return {
              chats: state.chats.map(chat => {
                if (chat.id === targetChatId) {
                  const updatedMessages = [...chat.messages];
                  const lastMessage = updatedMessages[updatedMessages.length - 1];
                  if (lastMessage && lastMessage.role === 'assistant') {
                    // Handle different data formats from browser agent
                    let newContent = '';
                    if (typeof data === 'string') {
                      newContent = data;
                    } else if (data.thought) {
                      newContent = data.thought;
                    } else if (data.text) {
                      newContent = data.text;
                    } else if (data.content) {
                      newContent = data.content;
                    } else if (data.result) {
                      newContent = data.result;
                    }
                    
                    // Only append if we have new content
                    if (newContent && newContent.trim()) {
                      const updatedContent = lastMessage.content + '\n' + newContent;
                      updatedMessages[updatedMessages.length - 1] = {
                        ...lastMessage,
                        content: updatedContent
                      };
                    }
                  }
                  return {
                    ...chat,
                    messages: updatedMessages,
                    updatedAt: new Date()
                  };
                }
                return chat;
              })
            };
          });
        };
        
        window.electronAPI.browserAgent.onStream(streamHandler);
        
        const result = await window.electronAPI.browserAgent.execute({
          userRequest: content,
          conversationHistory: allMessages.map(m => ({ role: m.role, content: m.content }))
        });
        
        console.log('🤖 Browser agent execution completed:', result);
      } else {
        // Get available MCP tools to provide to the AI
        let toolsContext = '';
        try {
          const availableTools = await mcpIntegrationService.getAllTools();
          if (availableTools.length > 0) {
            toolsContext = `You are Claude Code with MCP (Model Context Protocol) tools. You MUST use tools to complete user requests. Never tell users to use external applications.

Available Tools:
${availableTools.map(tool => 
  `- ${tool.name}: ${tool.description}`
).join('\n')}

CRITICAL: For ANY request that matches a tool, respond with:

<tool_use>
tool_name: [exact_tool_name]  
description: [brief description]
</tool_use>

EXAMPLES:
- "Schedule meeting" → <tool_use>tool_name: calendar_create_event
description: Creating calendar event</tool_use>
- "Send email" → <tool_use>tool_name: gmail_send_message  
description: Sending email</tool_use>
- "List files" → <tool_use>tool_name: drive_list_files
description: Listing Drive files</tool_use>

NEVER say "you'll need to use your calendar application" or similar. Use tools directly.`;
          }
        } catch (error) {
          console.log('Could not load MCP tools:', error);
        }
        
        // For Gemma, embed tool context in the user's message rather than system message
        const messagesWithTools = [...allMessages];
        if (toolsContext && messagesWithTools.length > 0) {
          const lastMessage = messagesWithTools[messagesWithTools.length - 1];
          if (lastMessage.role === 'user') {
            // Prefix the user's message with tool context
            messagesWithTools[messagesWithTools.length - 1] = {
              ...lastMessage,
              content: `${toolsContext}\n\nUser Request: ${lastMessage.content}\n\nRemember: You MUST use the exact <tool_use> format shown above for any request that matches a tool.`
            };
          }
        }
        
        // Use regular LLM for normal chat
        await window.electronAPI.chat({
          provider,
          model: selectedModel,
          messages: messagesWithTools.map(m => ({ role: m.role, content: m.content })),
        });
      }
    } catch (err: unknown) {
      window.electronAPI.removeChatStreamListener();
      const errorMessage: Message = { 
        role: "assistant", 
        content: "⚠️ " + (err instanceof Error ? err.message : "Request failed") 
      };
      
      set(state => ({
        chats: state.chats.map(chat => {
          if (chat.id === targetChatId) {
            const messages = chat.messages.filter(m => m.role === 'user' || (m.role === 'assistant' && m.content !== ''));
            return {
              ...chat,
              messages: [...messages, errorMessage],
              updatedAt: new Date()
            };
          }
          return chat;
        })
      }));
    }
  },

  updateMessageContent: (chatId: string, messageIndex: number, content: string) => {
    set(state => ({
      chats: state.chats.map(chat => {
        if (chat.id === chatId) {
          const updatedMessages = [...chat.messages];
          if (updatedMessages[messageIndex]) {
            updatedMessages[messageIndex] = {
              ...updatedMessages[messageIndex],
              content
            };
          }
          return {
            ...chat,
            messages: updatedMessages,
            updatedAt: new Date()
          };
        }
        return chat;
      })
    }));
  },

  setCurrentChat: (chatId: string | null) => {
    set({ currentChatId: chatId });
  },

  setCurrentView: (view: View) => {
    set({ currentView: view });
  },

  setProvider: (provider: Provider) => {
    set({ provider });
  },

  setSelectedModel: (model: string) => {
    set({ selectedModel: model });
  },



  selectChat: (chatId: string) => {
    set({ currentChatId: chatId, currentView: 'chat' });
  },

  deleteChat: (chatId: string) => {
    set(state => ({
      chats: state.chats.filter(chat => chat.id !== chatId),
      currentChatId: state.currentChatId === chatId ? null : state.currentChatId,
      currentView: state.currentChatId === chatId ? 'chat-list' : state.currentView
    }));
  },

  clearChats: () => {
    set({ chats: [], currentChatId: null, currentView: 'home' });
  },

  initializeExampleChats: () => {
    set({ chats: createExampleChats() });
  },

  // Test function to verify tool detection
  testToolDetection: (testResponse: string) => {
    console.log('🧪 Testing tool detection with:', testResponse);
    get().executeToolsInMessage('test-chat', 0, testResponse);
  },

  executeToolsInMessage: async (chatId: string, messageIndex: number, aiResponse: string) => {
    const { chats } = get();
    const chat = chats.find(c => c.id === chatId);
    if (!chat) return;

    console.log('🔍 Checking for tool calls in AI response:', aiResponse);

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
        const toolName = match[1] || match[2]; // Different capture groups for different patterns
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
      const availableTools = await mcpIntegrationService.getAllTools();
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
        set(state => ({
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
            set(state => ({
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
            
            // Start OAuth flow directly
            try {
              const authUrl = await mcpIntegrationService.startAuth(providerId, 'default-user');
              
              // Open OAuth popup
              const popup = window.open(
                authUrl, 
                'oauth', 
                'width=600,height=700,scrollbars=yes,resizable=yes'
              );

              // Listen for OAuth completion
              const handleOAuthMessage = (event: any) => {
                if (event.data.type === 'oauth-success' && event.data.provider === providerId) {
                  popup?.close();
                  window.removeEventListener('message', handleOAuthMessage);
                  
                  // Update execution status
                  execution.status = 'pending';
                  execution.error = undefined;
                  
                  // Retry the tool execution now that auth is complete
                  setTimeout(() => {
                    get().executeToolsInMessage(chatId, messageIndex, aiResponse);
                  }, 1000);
                  
                } else if (event.data.type === 'oauth-error') {
                  popup?.close();
                  window.removeEventListener('message', handleOAuthMessage);
                  
                  execution.status = 'failed';
                  execution.error = `Authentication failed: ${event.data.error}`;
                  
                  set(state => ({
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
              };

              window.addEventListener('message', handleOAuthMessage);

              // Handle popup closed manually
              const checkClosed = window.setInterval(() => {
                if (popup?.closed) {
                  window.clearInterval(checkClosed);
                  window.removeEventListener('message', handleOAuthMessage);
                  
                  // If auth wasn't completed, mark as failed
                  if (execution.status === 'requires_auth') {
                    execution.status = 'failed';
                    execution.error = 'Authentication was cancelled or failed';
                    
                    set(state => ({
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
                }
              }, 1000);
              
            } catch (error) {
              execution.status = 'failed';
              execution.error = `Failed to start authentication: ${error}`;
              
              set(state => ({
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
          set(state => ({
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
          const result = await mcpIntegrationService.executeTool(toolName, args, 'default-user');
          console.log(`✅ Tool execution completed:`, result);
          
          execution.status = 'completed';
          execution.result = result;
          
        } catch (error) {
          execution.status = 'failed';
          execution.error = error instanceof Error ? error.message : 'Tool execution failed';
        }

        // Update final status
        set(state => ({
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

  // Action proposal methods
  proposeActions: (chatId: string, actions: ProposedAction[]) => {
    set(state => ({
      ...state,
      proposedActions: {
        ...state.proposedActions,
        [chatId]: actions
      }
    }));
  },

  approveAction: async (chatId: string, actionId: string, approvalType: 'once' | 'session') => {
    const { proposedActions, sessionApprovals, executingActions } = get();
    const actions = proposedActions[chatId] || [];
    const action = actions.find(a => a.id === actionId);
    
    if (!action) return;

    // Check if tool needs OAuth authentication
    const needsAuth = needsOAuthAuthentication(action.tool);
    const providerId = needsAuth ? getProviderIdForTool(action.tool) : null;

    if (needsAuth && providerId) {
      // Check if user is already authenticated
      try {
        const connections = await mcpIntegrationService.getUserConnections('default-user');
        const hasConnection = connections.some(conn => conn.providerId === providerId);
        
        if (!hasConnection) {
          console.log(`🔐 Authentication required for ${action.tool}, opening OAuth in default browser...`);
          
          // Start OAuth flow in system default browser
          const authUrl = await mcpIntegrationService.startAuth(providerId, 'default-user');
          
          // Use Electron's shell.openExternal to open in default browser
          if (window.electronAPI && window.electronAPI.openExternal) {
            await window.electronAPI.openExternal(authUrl);
          } else {
            // Fallback for non-Electron environments
            window.open(authUrl, '_blank');
          }

          // Wait for OAuth completion via polling
          return new Promise<void>((resolve, reject) => {
            const startTime = Date.now();
            const timeout = 5 * 60 * 1000; // 5 minutes timeout
            
            const pollForAuth = async () => {
              try {
                // Check if user is now authenticated
                const connections = await mcpIntegrationService.getUserConnections('default-user');
                const hasNewConnection = connections.some(conn => conn.providerId === providerId);
                
                if (hasNewConnection) {
                  console.log(`✅ OAuth completed for ${providerId}, retrying action execution...`);
                  
                  // Remove the authentication instruction message
                  set(state => ({
                    chats: state.chats.map(chat => {
                      if (chat.id === chatId) {
                        const messages = [...chat.messages];
                        // Remove the last message if it's our instruction message
                        if (messages.length > 0 && messages[messages.length - 1].content.includes('**Authentication Required**')) {
                          messages.pop();
                        }
                        return {
                          ...chat,
                          messages,
                          updatedAt: new Date()
                        };
                      }
                      return chat;
                    })
                  }));
                  
                  // Retry the action execution
                  setTimeout(() => {
                    get().approveAction(chatId, actionId, approvalType).then(resolve).catch(reject);
                  }, 1000);
                  return;
                }
                
                // Check for timeout
                if (Date.now() - startTime > timeout) {
                  reject(new Error('Authentication timed out. Please try again.'));
                  return;
                }
                
                // Continue polling
                setTimeout(pollForAuth, 2000); // Poll every 2 seconds
                
              } catch (error) {
                console.error('Error polling for authentication:', error);
                setTimeout(pollForAuth, 2000); // Continue polling even on error
              }
            };
            
            // Show user instruction
            const instructionMessage = `Please complete the OAuth authentication in your browser and then return to this app. The system will automatically detect when you've completed authentication.`;
            
            // Add a temporary message to the chat to inform the user
            set(state => ({
              chats: state.chats.map(chat => {
                if (chat.id === chatId) {
                  return {
                    ...chat,
                    messages: [...chat.messages, {
                      role: 'assistant',
                      content: `🔐 **Authentication Required**\n\n${instructionMessage}\n\n*Waiting for authentication to complete...*`
                    }],
                    updatedAt: new Date()
                  };
                }
                return chat;
              })
            }));
            
            // Start polling
            pollForAuth();
          });
        }
      } catch (error) {
        console.error('Failed to check authentication status:', error);
        // Continue with execution - let the server handle auth errors
      }
    }

    // If approving for session, save to session approvals
    if (approvalType === 'session') {
      set(state => ({
        ...state,
        sessionApprovals: {
          ...state.sessionApprovals,
          [action.tool]: true
        }
      }));
    }

    // Move to executing actions
    const executingAction: ApprovedAction = {
      ...action,
      status: 'executing',
      startTime: new Date()
    };

    set(state => ({
      ...state,
      executingActions: {
        ...state.executingActions,
        [chatId]: [...(state.executingActions[chatId] || []), executingAction]
      },
      proposedActions: {
        ...state.proposedActions,
        [chatId]: state.proposedActions[chatId]?.filter(a => a.id !== actionId) || []
      }
    }));

    // Execute the action
    try {
      console.log(`🚀 Executing approved action: ${action.tool} with args:`, action.arguments);
      const result = await mcpIntegrationService.executeTool(action.tool, action.arguments, 'default-user');
      console.log(`✅ Action execution completed:`, result);
      
      // Update to completed
      set(state => ({
        ...state,
        executingActions: {
          ...state.executingActions,
          [chatId]: state.executingActions[chatId]?.map(a => 
            a.id === actionId ? { ...a, status: 'completed', result, endTime: new Date() } : a
          ) || []
        }
      }));
      
    } catch (error) {
      console.error('Action execution failed:', error);
      
      // Update to failed
      set(state => ({
        ...state,
        executingActions: {
          ...state.executingActions,
          [chatId]: state.executingActions[chatId]?.map(a => 
            a.id === actionId ? { 
              ...a, 
              status: 'failed', 
              error: error instanceof Error ? error.message : 'Action execution failed',
              endTime: new Date() 
            } : a
          ) || []
        }
      }));
    }
  },

  rejectAction: (chatId: string, actionId: string, feedback?: string) => {
    console.log(`❌ Action rejected: ${actionId}${feedback ? ` - Feedback: ${feedback}` : ''}`);
    
    // Remove from proposed actions
    set(state => ({
      ...state,
      proposedActions: {
        ...state.proposedActions,
        [chatId]: state.proposedActions[chatId]?.filter(a => a.id !== actionId) || []
      }
    }));

    // If feedback provided, could send back to AI for refinement
    if (feedback) {
      // In the future, could re-engage AI with feedback
      console.log('Feedback for AI:', feedback);
    }
  },

  clearProposedActions: (chatId: string) => {
    set(state => ({
      ...state,
      proposedActions: {
        ...state.proposedActions,
        [chatId]: []
      }
    }));
  }
    }),
    {
      name: 'chat-store',
      partialize: (state) => ({
        provider: state.provider,
        selectedModel: state.selectedModel
      })
    }
  )
);
