import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { Message, Chat, Provider } from '../components/types';
import { mcpToolService } from '../services/mcpToolService';
import { useAgentStore } from './agentStore';
import { mcpIntegrationService } from '../services/mcpIntegrationService';
import { ToolExecutionData } from '../components/ToolExecution';
import { ProposedAction, ApprovedAction } from '../components/ActionProposal';

export type View = 'home' | 'agents' | 'settings' | 'chat' | 'debug' | 'tools';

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
  if (t.startsWith('gmail_') || t.includes('gmail') || t.startsWith('calendar_') || (t.includes('calendar') && !t.includes('outlook')) || t.startsWith('drive_') || t.includes('drive') || t.includes('google')) {
    return 'google';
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
      
      // CC / BCC lines (collect multiple emails)
      const ccLine = /\bcc\b\s*:?\s*([^\n]+)/i.exec(searchText);
      if (ccLine && ccLine[1]) {
        const emails = Array.from(ccLine[1].matchAll(/([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/g)).map(m => m[1]);
        if (emails.length) args.cc = emails.join(', ');
      }
      const bccLine = /\bbcc\b\s*:?\s*([^\n]+)/i.exec(searchText);
      if (bccLine && bccLine[1]) {
        const emails = Array.from(bccLine[1].matchAll(/([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/g)).map(m => m[1]);
        if (emails.length) args.bcc = emails.join(', ');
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

      // Attachments: parse lists or quoted filenames
      const attachments: string[] = [];
      const attachmentsLine = /attachments?\s*:?\s*([^\n]+)/i.exec(searchText);
      if (attachmentsLine && attachmentsLine[1]) {
        attachments.push(
          ...attachmentsLine[1]
            .split(/[,;]|\band\b/gi)
            .map(s => s.trim().replace(/^["']|["']$/g, ''))
            .filter(Boolean)
        );
      }
      for (const m of searchText.matchAll(/attach(?:ed)?\s+(?:the\s+)?(?:file\s+)?["']([^"']+)["']/gi)) {
        if (m[1]) attachments.push(m[1]);
      }
      if (attachments.length) {
        args.attachments = Array.from(new Set(attachments));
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
  
  // If the intent is to send an email, offer multiple provider options (Gmail and Outlook)
  const emailIntent = actions.some(a => /send_message|email/i.test(a.tool) || /send an email|compose email/i.test(aiResponse));
  if (emailIntent) {
    // Use the first email-like action as the template for arguments
    const base = actions.find(a => /send_message|email|gmail|outlook/i.test(a.tool));
    if (base) {
      const existingTools = new Set(actions.map(a => a.tool));
      const addVariant = (tool: string, label: string) => {
        if (!existingTools.has(tool)) {
          actions.push({
            id: `action_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`,
            tool,
            description: `Send email via ${label}`,
            arguments: { ...base.arguments },
            reasoning: base.reasoning
          });
        }
      };
      // If no explicit email address was found, propose contact lookup tools first and delay send variants
      const hasEmail = typeof base.arguments.to === 'string' && /@/.test(base.arguments.to);
      if (!hasEmail) {
        const context = (fullContext || aiResponse);
        const nameMatch = context.match(/email to\s+([A-Z][a-zA-Z]+\s+[A-Z][a-zA-Z]+)/i) || context.match(/to\s+([A-Z][a-zA-Z]+\s+[A-Z][a-zA-Z]+)/i);
        const person = nameMatch ? nameMatch[1] : undefined;
        const query = person || base.arguments.to || '';
        if (query && String(query).length >= 3) {
          actions.push({
            id: `action_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`,
            tool: 'contacts_find_person',
            description: 'Find contact via Google',
            arguments: { query: String(query) },
            reasoning: 'Look up the recipient email address from Google contacts'
          });
          actions.push({
            id: `action_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`,
            tool: 'outlook_find_person',
            description: 'Find contact via Outlook',
            arguments: { query: String(query) },
            reasoning: 'Look up the recipient email address from Outlook contacts'
          });
        }
      } else {
        addVariant('gmail_send_message', 'Gmail');
        addVariant('outlook_send_message', 'Outlook');
      }
    }
  }
  
  // Filter out user-hidden tools/providers
  try {
    // Lazy import to avoid SSR issues; zustand store can be read outside React
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { useToolVisibilityStore } = require('../stores/toolVisibilityStore');
    const { hiddenTools, hiddenCompanies } = useToolVisibilityStore.getState();
    const providerIdFor = (tool: string) => getProviderIdForTool(tool);
    for (let i = actions.length - 1; i >= 0; i--) {
      const a = actions[i];
      const providerId = providerIdFor(a.tool);
      if (hiddenTools.has(a.tool) || (providerId && hiddenCompanies.has(providerId))) {
        actions.splice(i, 1);
      }
    }
  } catch (e) {
    void e;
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
    // Extract primary recipient
    const emailPattern = /(?:to|recipient|send to)\s*:?\s*([^\n]+)/i;
    const toMatch = emailPattern.exec(sourceText);
    if (toMatch && toMatch[1]) {
      const emails = Array.from(toMatch[1].matchAll(/([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/g)).map(m => m[1]);
      if (emails.length) args.to = emails.join(', ');
    }

    // Extract cc/bcc lines
    const ccLine = /\bcc\b\s*:?\s*([^\n]+)/i.exec(sourceText);
    if (ccLine && ccLine[1]) {
      const emails = Array.from(ccLine[1].matchAll(/([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/g)).map(m => m[1]);
      if (emails.length) args.cc = emails.join(', ');
    }
    const bccLine = /\bbcc\b\s*:?\s*([^\n]+)/i.exec(sourceText);
    if (bccLine && bccLine[1]) {
      const emails = Array.from(bccLine[1].matchAll(/([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/g)).map(m => m[1]);
      if (emails.length) args.bcc = emails.join(', ');
    }
    
    // Extract subject
    const subjectPattern = /(?:subject|title)\s*:?\s*["']([^"']+)["']|(?:subject|title)\s*:?\s*([^\n.]+)/i;
    const subjectMatch = subjectPattern.exec(sourceText);
    if (subjectMatch) {
      args.subject = subjectMatch[1] || subjectMatch[2]?.trim();
    }
    
    // Extract body content
    const bodyPattern = /(?:body|message|content)\s*:?\s*["']([^"']+)["']|(?:says?|message)\s*:?\s*["']([^"']+)["']/i;
    const bodyMatch = bodyPattern.exec(sourceText);
    if (bodyMatch) {
      args.body = bodyMatch[1] || bodyMatch[2];
    }

    // Extract attachments
    const attachments: string[] = [];
    const attachmentsLine = /attachments?\s*:?\s*([^\n]+)/i.exec(sourceText);
    if (attachmentsLine && attachmentsLine[1]) {
      attachments.push(
        ...attachmentsLine[1]
          .split(/[,;]|\band\b/gi)
          .map(s => s.trim().replace(/^["']|["']$/g, ''))
          .filter(Boolean)
      );
    }
    for (const m of sourceText.matchAll(/attach(?:ed)?\s+(?:the\s+)?(?:file\s+)?["']([^"']+)["']/gi)) {
      if (m[1]) attachments.push(m[1]);
    }
    if (attachments.length) {
      args.attachments = Array.from(new Set(attachments));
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
      currentChatId: newChat.id
    }));

    // Don't automatically send the message here - let the caller handle it
    // This avoids race conditions and duplicate sends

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
      // Clear any pending proposed actions when user sends a new message (treat as rejected)
      set(state => ({
        chats: state.chats.map(chat => {
          if (chat.id !== targetChatId) return chat;
          const cleared = chat.messages.map(m => {
            if (m.role === 'assistant' && Array.isArray(m.proposedActions) && m.proposedActions.length) {
              const { proposedActions: _pa, confidence: _cf, ...rest } = m as any;
              return rest as Message;
            }
            return m;
          });
          return { ...chat, messages: cleared };
        }),
        proposedActions: { ...state.proposedActions, [targetChatId]: [] }
      }));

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

    // Add empty assistant message for streaming with loading state
    const assistantMessage: Message = { role: "assistant", content: "", isLoading: true };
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

      // Remove any existing listeners first (guard in case preload isn't available)
      try {
        if (window.electronAPI?.removeChatStreamListener) {
          window.electronAPI.removeChatStreamListener();
        } else if (window.api?.removeChatStreamListener) {
          window.api.removeChatStreamListener();
        }
      } catch (e) {
        console.warn('Failed to remove chat stream listeners:', e);
      }
      
      // Set up streaming listener with small buffer to avoid flicker of short fragments
      let streamBuffer = '';
      let flushTimer: any = null;
      const flush = () => {
        if (!streamBuffer) return;
        const chunk = streamBuffer;
        streamBuffer = '';
        set(state => ({
          chats: state.chats.map(chat => {
            if (chat.id === targetChatId) {
              const updatedMessages = [...chat.messages];
              const lastMessage = updatedMessages[updatedMessages.length - 1];
              if (lastMessage && lastMessage.role === 'assistant') {
                updatedMessages[updatedMessages.length - 1] = {
                  ...lastMessage,
                  content: lastMessage.content + chunk,
                  isLoading: false // Remove loading state when first content arrives
                };
              }
              return { ...chat, messages: updatedMessages, updatedAt: new Date() };
            }
            return chat;
          })
        }));
      };

      const streamHandler = (data: { text: string, done: boolean }) => {
        // Ignore updates from stale streams
        if (get().activeStreamId !== myStreamId) return;
        // Buffer short fragments to reduce flicker
        streamBuffer += data.text || '';
        const shouldFlush = data.done || streamBuffer.length >= 48 || /[.!?\n]/.test(streamBuffer);
        if (shouldFlush) {
          if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; }
          flush();
        } else if (!flushTimer) {
          flushTimer = setTimeout(() => { flush(); flushTimer = null; }, 200);
        }

        // When streaming is done, check for tool calls in AI response
        if (data.done) {
          if (get().activeStreamId !== myStreamId) return;
          try {
            if (window.electronAPI?.removeChatStreamListener) {
              window.electronAPI.removeChatStreamListener();
            } else if (window.api?.removeChatStreamListener) {
              window.api.removeChatStreamListener();
            }
          } catch (e) { /* noop */ }
          
          // Flush any remaining buffer
          try { if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; } flush(); } catch (e) { void e; }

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
                  
                  // Store actions on the message and in store map for retrieval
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
                    }),
                    proposedActions: {
                      ...state.proposedActions,
                      [targetChatId]: proposedActions
                    }
                  }));
                  
                  // If email intent is present but no explicit email address, run a lightweight read-action loop
                  const isEmailIntent = /send an email|compose email|email\b/i.test(lastMessage.content) || proposedActions.some(a => /gmail_send_message|outlook_send_message/i.test(a.tool));
                  const lacksEmail = proposedActions.some(a => (/gmail_send_message|outlook_send_message/i.test(a.tool)) && (!a.arguments || !String(a.arguments.to || '').includes('@')));
                  if (isEmailIntent && lacksEmail) {
                    // Render a planning line before running read tools
                    set(state => ({
                      chats: state.chats.map(chat => {
                        if (chat.id !== targetChatId) return chat;
                        const updatedMessages = [...chat.messages];
                        const idx = updatedMessages.length - 1;
                        if (idx >= 0 && updatedMessages[idx].role === 'assistant') {
                          updatedMessages[idx] = {
                            ...updatedMessages[idx],
                            content: updatedMessages[idx].content + "\n\nActions:\n- Searching contacts…"
                          } as any;
                        }
                        return { ...chat, messages: updatedMessages, updatedAt: new Date() };
                      })
                    }));
                    (async () => {
                      try {
                        const nameMatch = lastMessage.content.match(/email to\s+([A-Z][a-zA-Z]+\s+[A-Z][a-zA-Z]+)/i) || lastMessage.content.match(/to\s+([A-Z][a-zA-Z]+\s+[A-Z][a-zA-Z]+)/i);
                        const queryName = nameMatch ? nameMatch[1] : '';
                        if (!queryName) return;

                        const logs: string[] = [];
                        const candidates: string[] = [];
                        const addCandidate = (email?: string) => { if (email && /@/.test(email)) candidates.push(email); };

                        // Check available connections
                        let connections: Array<{ providerId: string }> = [];
                        try { connections = await mcpIntegrationService.getUserConnections('default-user'); } catch (e) { void e; }
                        const hasGoogle = connections.some(c => c.providerId === 'google');
                        const hasMicrosoft = connections.some(c => c.providerId === 'microsoft');

                        // Try Google contacts
                        if (hasGoogle) {
                          logs.push(`Find contacts at Google: searching for "${queryName}"...`);
                          try {
                            const g = await mcpIntegrationService.executeTool('contacts_find_person', { query: queryName, pageSize: 5 }, 'default-user');
                            const results = (g?.results || []) as Array<{ name?: string; emails?: string[] }>;
                            if (Array.isArray(results) && results.length) {
                              const firstEmail = results[0]?.emails?.[0];
                              addCandidate(firstEmail);
                              logs.push(`• Google contacts: ${results.length} result(s). ${firstEmail ? `Picked ${firstEmail}` : 'No email on first result.'}`);
                            } else {
                              logs.push('• Google contacts: no results.');
                            }
                          } catch {
                            logs.push('• Google contacts: lookup failed.');
                          }
                        }

                        // Try Outlook people
                        if (hasMicrosoft) {
                          logs.push(`Find contacts at Outlook: searching for "${queryName}"...`);
                          try {
                            const o = await mcpIntegrationService.executeTool('outlook_find_person', { query: queryName, top: 5 }, 'default-user');
                            const results = (o?.results || []) as Array<{ name?: string; emails?: string[] }>;
                            if (Array.isArray(results) && results.length) {
                              const firstEmail = results[0]?.emails?.[0];
                              addCandidate(firstEmail);
                              logs.push(`• Outlook people: ${results.length} result(s). ${firstEmail ? `Picked ${firstEmail}` : 'No email on first result.'}`);
                            } else {
                              logs.push('• Outlook people: no results.');
                            }
                          } catch {
                            logs.push('• Outlook people: lookup failed.');
                          }
                        }

                        // Choose a candidate with simple confidence: first unique email
                        let chosen: string | undefined = undefined;
                        if (candidates.length) {
                          const unique = Array.from(new Set(candidates));
                          chosen = unique[0];
                        }

                        // Append logs to the assistant message and update/insert proposed actions with the chosen email (no auto-send)
                        set(state => ({
                          chats: state.chats.map(chat => {
                            if (chat.id !== targetChatId) return chat;
                            const updatedMessages = [...chat.messages];
                            const idx = updatedMessages.length - 1;
                            if (idx >= 0 && updatedMessages[idx].role === 'assistant') {
                              const original = updatedMessages[idx];
                              const logText = logs.length ? `\n\nActions:\n${logs.map(l => `- ${l}`).join('\n')}${chosen ? `\n\nResult: Using ${chosen} for the recipient.` : ''}` : '';
                              let newProps = Array.isArray(original.proposedActions) ? [...(original.proposedActions as any[])] : [];
                              if (chosen) {
                                const hasSend = newProps.some(a => /gmail_send_message|outlook_send_message/i.test(a.tool));
                                if (hasSend) {
                                  newProps = newProps.map(a => (/gmail_send_message|outlook_send_message/i.test(a.tool) && (!a.arguments || !String(a.arguments.to || '').includes('@')))
                                    ? { ...a, arguments: { ...a.arguments, to: chosen } }
                                    : a);
                                } else {
                                  // Insert send variants now that we have the email
                                  const templateArgs = { subject: '', body: '', to: chosen } as any;
                                  newProps.push({ id: `action_${Date.now()}_${Math.random().toString(36).slice(2)}`, tool: 'gmail_send_message', description: 'Send email via Gmail', arguments: { ...templateArgs }, reasoning: 'Send the email via Gmail' });
                                  newProps.push({ id: `action_${Date.now()}_${Math.random().toString(36).slice(2)}`, tool: 'outlook_send_message', description: 'Send email via Outlook', arguments: { ...templateArgs }, reasoning: 'Send the email via Outlook' });
                                }
                              }
                              updatedMessages[idx] = { ...original, content: original.content + logText, proposedActions: newProps } as any;
                            }
                            return { ...chat, messages: updatedMessages, updatedAt: new Date() };
                          }),
                          proposedActions: {
                            ...state.proposedActions,
                            [targetChatId]: (() => {
                              const current = state.proposedActions[targetChatId] || [];
                              if (!chosen) return current;
                              const hasSend = current.some(a => /gmail_send_message|outlook_send_message/i.test(a.tool));
                              if (hasSend) {
                                return current.map(a => (/gmail_send_message|outlook_send_message/i.test(a.tool) && (!a.arguments || !String(a.arguments.to || '').includes('@')))
                                  ? { ...a, arguments: { ...a.arguments, to: chosen } }
                                  : a);
                              } else {
                                const templateArgs = { subject: '', body: '', to: chosen } as any;
                                return [
                                  ...current,
                                  { id: `action_${Date.now()}_${Math.random().toString(36).slice(2)}`, tool: 'gmail_send_message', description: 'Send email via Gmail', arguments: { ...templateArgs }, reasoning: 'Send the email via Gmail' },
                                  { id: `action_${Date.now()}_${Math.random().toString(36).slice(2)}`, tool: 'outlook_send_message', description: 'Send email via Outlook', arguments: { ...templateArgs }, reasoning: 'Send the email via Outlook' },
                                ];
                              }
                            })()
                          }
                        }));
                        
                        // Kick the model to continue planning using the tool results
                        try {
                          const updated = get().chats.find(c => c.id === targetChatId);
                          const convo = updated ? updated.messages.map(m => ({ role: m.role, content: m.content })) : [];
                          const followup = `Tool results available. Continue planning per TUP. Actions run so far:\n${logs.map(l => `- ${l}`).join('\n')}${chosen ? `\nChosen recipient: ${chosen}` : ''}`;
                          const bridge2 = window.electronAPI?.chat ? window.electronAPI : window.api;
                          if (bridge2?.chat) {
                            await bridge2.chat({
                              provider: get().provider,
                              model: get().selectedModel,
                              messages: [...convo, { role: 'user', content: followup }]
                            });
                          }
                        } catch (e) { /* swallow follow-up errors */ }
                      } catch {
                        // ignore
                      }
                    })();
                  }
                  // Do not auto-execute; require explicit user approval
                }
              }, 100);
            }
          }
          return;
        }
      };
      
      // Register stream handler (guarded to avoid runtime errors)
      try {
        if (window.electronAPI?.onChatStream) {
          window.electronAPI.onChatStream(streamHandler);
        } else if (window.api?.onChatStream) {
          window.api.onChatStream(streamHandler);
        }
      } catch (e) {
        console.warn('Failed to register chat stream listener:', e);
      }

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
        
        try { window.electronAPI.browserAgent.removeStreamListener(); } catch (e) { /* noop */ }
        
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
        const fallbackTools = [
          { name: 'mail_send_message', description: 'Send email messages via your connected provider' },
          { name: 'calendar_create_event', description: 'Create calendar events and manage meetings' },
          { name: 'files_list', description: 'List and retrieve files from your connected drive' }
        ];

        const buildToolsContext = (tools: { name: string; description: string }[]) => `You are an autonomous assistant with MCP (Model Context Protocol) tools. Prefer tools over guesses. Do not instruct the user to use external apps. Use the tools below to actually perform actions when appropriate. Do NOT add disclaimers like 'I cannot actually do X' — if a tool supports it, plan and call it.

Tool Use Protocol (TUP):
- Plan first: decide the next read/compute/write steps to accomplish the goal.
- Emit normal assistant text, then one or more <tool_use> blocks (each on its own line), in the exact format below.
- Chain read tools before write tools. Keep using read tools until you have high-confidence inputs for write actions.
- If a tool returns no results, try alternatives (e.g., Google contacts, then Outlook people) before proposing a send.
- Stop when you have either a confident final answer or a confident next write action.

FORMAT (repeatable):
<tool_use>
tool_name: [exact_tool_name]
description: [what you are doing now]
</tool_use>

Available Tools:
${tools.map(tool => `- ${tool.name}: ${tool.description}`).join('\n')}

Examples (composed):
- "Send an email to the product team summarizing the latest metrics" →
  1) "Finding recipients in contacts…" then possibly:
     <tool_use>tool_name: contacts_find_person\ndescription: Look up product team members</tool_use>
  2) Once recipients are identified with confidence:
     <tool_use>tool_name: mail_send_message\ndescription: Send summary to identified recipients</tool_use>

Notes:
- Use multiple <tool_use> blocks when planning several reads.
- Log what you are doing in plain text before each tool_use.
- Avoid disclaimers; if you need user confirmation, ask concisely and then call the tool.`;

        try {
          const currentAgentId = useAgentStore.getState().currentAgentId || undefined;
          const availableTools = await mcpIntegrationService.getAllTools(currentAgentId);
          if (availableTools.length > 0) {
            toolsContext = buildToolsContext(availableTools.map(t => ({ name: t.name, description: t.description })));
          } else {
            toolsContext = buildToolsContext(fallbackTools);
          }
        } catch (error) {
          console.log('Could not load MCP tools:', error);
          // Fallback to a minimal, built-in tools context so the model still emits <tool_use>
          toolsContext = buildToolsContext(fallbackTools);
        }
        
        // For Gemma, embed tool context in the user's message rather than system message
        const messagesWithTools = [...allMessages];
        if (toolsContext && messagesWithTools.length > 0) {
          const lastMessage = messagesWithTools[messagesWithTools.length - 1];
          if (lastMessage.role === 'user') {
            // Prefix the user's message with tool context
            messagesWithTools[messagesWithTools.length - 1] = {
              ...lastMessage,
              content: `${toolsContext}\n\nUser Request: ${lastMessage.content}\n\nRemember: Include helpful natural language plus a single <tool_use> block when appropriate, using the exact format shown above.`
            };
          }
        }
        
        // Use regular LLM for normal chat
        // Ensure electron bridge exists before invoking
        const bridge = window.electronAPI?.chat ? window.electronAPI : window.api;
        if (!bridge?.chat) {
          throw new Error('Desktop bridge unavailable (preload not loaded). Please restart the app.');
        }
        await bridge.chat({
          provider,
          model: selectedModel,
          messages: messagesWithTools.map(m => ({ role: m.role, content: m.content })),
        });
      }
    } catch (err: unknown) {
      // Ignore abort cancellations triggered by a new message
      const msg = err instanceof Error ? err.message : String(err);
      if (/abort/i.test(msg)) {
        try {
          if (window.electronAPI?.removeChatStreamListener) {
            window.electronAPI.removeChatStreamListener();
          } else if (window.api?.removeChatStreamListener) {
            window.api.removeChatStreamListener();
          }
        } catch (e) {
          // Ignore cleanup errors but satisfy no-empty
          void e;
        }
        return;
      }
      try {
        if (window.electronAPI?.removeChatStreamListener) {
          window.electronAPI.removeChatStreamListener();
        } else if (window.api?.removeChatStreamListener) {
          window.api.removeChatStreamListener();
        }
      } catch (e) { /* noop */ }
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
    // Constrain to supported views only
    // @ts-ignore allow narrowing
    set({ currentView: view });
  },

  setProvider: (provider: Provider) => {
    set({ provider });
  },

  setSelectedModel: (model: string) => {
    set({ selectedModel: model });
  },



  selectChat: (chatId: string) => {
    // Deprecated navigation (no chat UI): no-op
    set({ currentChatId: chatId });
  },

  deleteChat: (chatId: string) => {
    set(state => ({
      chats: state.chats.filter(chat => chat.id !== chatId),
      currentChatId: state.currentChatId === chatId ? null : state.currentChatId,
      // Deprecated
      currentView: state.currentView
    }));
  },

  clearChats: () => {
    set({ chats: [], currentChatId: null, currentView: 'agents' });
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
      const currentAgentId = useAgentStore.getState().currentAgentId || undefined;
      const availableTools = await mcpIntegrationService.getAllTools(currentAgentId);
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
                  return;
                }
                setTimeout(poll, 1000);
              };
              poll();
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
    const { proposedActions, executingActions, chats } = get();
    let actions = proposedActions[chatId] || [];
    let action = actions.find(a => a.id === actionId);
    
    // Fallback: pull from the last assistant message's proposedActions
    if (!action) {
      const chat = chats.find(c => c.id === chatId);
      const lastAssistant = chat?.messages.slice().reverse().find(m => m.role === 'assistant' && Array.isArray(m.proposedActions) && m.proposedActions.length > 0);
      const inlineActions = lastAssistant?.proposedActions || [];
      if (inlineActions.length) {
        actions = inlineActions;
        action = inlineActions.find(a => a.id === actionId);
      }
      // Sync store map for consistency
      if (actions.length) {
        set(state => ({
          ...state,
          proposedActions: { ...state.proposedActions, [chatId]: actions }
        }));
      }
    }
    
    // Deep fallback: scan all messages for the action id
    if (!action) {
      const chat = get().chats.find(c => c.id === chatId);
      const found = chat?.messages.flatMap(m => Array.isArray(m.proposedActions) ? m.proposedActions : []).find(a => a.id === actionId);
      if (found) {
        action = found;
        actions = [found];
        set(state => ({
          ...state,
          proposedActions: { ...state.proposedActions, [chatId]: actions }
        }));
      }
    }

    if (!action) return;

    // Move to executing actions immediately for UI feedback (avoid duplicates)
    const executingAction: ApprovedAction = {
      ...action,
      status: 'executing',
      startTime: new Date()
    };

    set(state => ({
      ...state,
      executingActions: {
        ...state.executingActions,
        [chatId]: (() => {
          const existing = state.executingActions[chatId] || [];
          return existing.some(a => a.id === executingAction.id) 
            ? existing 
            : [...existing, executingAction];
        })()
      },
      proposedActions: {
        ...state.proposedActions,
        [chatId]: state.proposedActions[chatId]?.filter(a => a.id !== actionId) || []
      }
    }));

    // Also remove from inline message proposals now
    set(state => ({
      ...state,
      chats: state.chats.map(c => {
        if (c.id !== chatId) return c;
        const msgs = [...c.messages];
        for (let i = msgs.length - 1; i >= 0; i--) {
          const m = msgs[i];
          if (m.role === 'assistant' && Array.isArray(m.proposedActions) && m.proposedActions.length) {
            const updated = m.proposedActions.filter(a => a.id !== actionId);
            msgs[i] = { ...m, proposedActions: updated } as any;
            break;
          }
        }
        return { ...c, messages: msgs, updatedAt: new Date() };
      })
    }));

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
          
          // Start OAuth flow in system default browser (demo-friendly)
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
    // Ignore session-wide approvals for now

    // (Executing list already updated above)

    // Execute the action
    try {
      // Normalize arguments for known tools to match server expectations
      const normArgs = (() => {
        const a = { ...(action.arguments || {}) } as Record<string, any>;
        if (action.tool === 'gmail_send_message') {
          // Ensure strings
          if (Array.isArray(a.to)) a.to = a.to.join(', ');
          if (Array.isArray(a.cc)) a.cc = a.cc.join(', ');
          if (Array.isArray(a.bcc)) a.bcc = a.bcc.join(', ');
          return a;
        }
        if (action.tool === 'calendar_create_event') {
          const out: Record<string, any> = {};
          out.summary = a.summary || a.title || 'New Meeting';
          out.description = a.description || a.body || '';
          // attendees can come from participants or to
          out.attendees = a.attendees || a.participants || a.to || '';
          out.location = a.location || '';

          const parseStart = () => {
            if (a.startTime) return new Date(a.startTime);
            // Combine separate date/time fields
            let dateStr = a.start_date || a.date || '';
            let timeStr = a.start_time || a.time || '';
            const now = new Date();
            if (!dateStr) {
              // Handle natural words
              if (typeof a.date === 'string') dateStr = a.date;
              if (/^tomorrow$/i.test(String(dateStr))) {
                const d = new Date(now);
                d.setDate(d.getDate() + 1);
                dateStr = d.toISOString().slice(0, 10);
              } else if (/^today$/i.test(String(dateStr)) || !dateStr) {
                dateStr = now.toISOString().slice(0, 10);
              }
            }
            if (!timeStr) timeStr = '09:00';
            const iso = `${dateStr}T${timeStr}`;
            const dt = new Date(iso);
            if (isNaN(dt.getTime())) return now;
            return dt;
          };

          const start = parseStart();
          const end = new Date(start.getTime() + 60 * 60 * 1000);
          out.startTime = start.toISOString();
          out.endTime = end.toISOString();
          return out;
        }
        if (action.tool === 'outlook_send_message') {
          const out: Record<string, any> = {};
          const to = a.to || '';
          const cc = a.cc || '';
          const bcc = a.bcc || '';
          const strToArr = (v: any) => Array.isArray(v)
            ? v
            : String(v)
                .split(',')
                .map((s: string) => s.trim())
                .filter((s: string) => s.length > 0);
          out.to = strToArr(to);
          if (cc) out.cc = strToArr(cc);
          if (bcc) out.bcc = strToArr(bcc);
          out.subject = a.subject || '';
          out.body = a.body || a.content || '';
          if (a.importance && ['low','normal','high'].includes(String(a.importance).toLowerCase())) {
            out.importance = String(a.importance).toLowerCase();
          }
          return out;
        }
        return a;
      })();

      console.log(`🚀 Executing approved action: ${action.tool} with args:`, normArgs);
      const result = await mcpIntegrationService.executeTool(action.tool, normArgs, 'default-user');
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
      const errMsg = error instanceof Error ? error.message : String(error);
      console.error('Action execution failed:', errMsg);

      // If auth is required, start OAuth and retry automatically
      if (/authentication required/i.test(errMsg) || /oauth/i.test(errMsg)) {
        const providerId = getProviderIdForTool(action.tool);
        try {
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
                // Retry
                setTimeout(() => {
                  get().approveAction(chatId, actionId, approvalType);
                }, 500);
                return;
              }
            } catch (e) { void e; }
            if (Date.now() - start > timeoutMs) {
              // Update to failed
              set(state => ({
                ...state,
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
          // fall through to failed
        }
      }

      // Update to failed (default)
      set(state => ({
        ...state,
        executingActions: {
          ...state.executingActions,
          [chatId]: state.executingActions[chatId]?.map(a => 
            a.id === actionId ? { 
              ...a, 
              status: 'failed', 
              error: errMsg || 'Action execution failed',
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
