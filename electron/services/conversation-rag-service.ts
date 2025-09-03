import * as fs from 'fs';
import * as path from 'path';
import { Message, Chat } from './chat-service.js';

export interface ConversationEntry {
  id: string;
  chatId: string;
  messageId: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  rawContent?: string;
  timestamp: Date;
  turnNumber: number;
  tokens?: number;
}

export interface ActiveContext {
  chatId: string;
  notes: string;
  goal?: string;
  preferences?: string;
  decisions?: string;
  taskProgress?: string;
  completionStatus?: 'in_progress' | 'partial' | 'completed';
  lastUpdated: Date;
  version: number;
}

export interface SearchResult {
  entry: ConversationEntry;
  relevanceScore: number;
  matchedText: string;
  context: {
    before?: ConversationEntry;
    after?: ConversationEntry;
  };
}

export interface ContextWindow {
  activeNotes: string;
  recentMessages: ConversationEntry[];
  searchResults?: SearchResult[];
  totalTokens: number;
}

export class ConversationRAGService {
  private dataDir: string;
  private indexFile: string;
  private contextFile: string;
  private conversationIndex: Map<string, ConversationEntry[]> = new Map(); // chatId -> entries
  private activeContexts: Map<string, ActiveContext> = new Map(); // chatId -> context
  
  // Configuration
  private readonly MAX_CONTEXT_NOTES_LENGTH = 300; // Reduced from 500
  private readonly MAX_MESSAGE_LENGTH = 300; // Reduced from 500
  private readonly RECENT_MESSAGES_COUNT = 3; // Reduced from 5
  private readonly MAX_CONTEXT_TOKENS = 32000; // Increased to use more of Qwen's 128K context window
  private readonly MAX_GOAL_LENGTH = 150; // New limit for goal field
  private readonly MAX_PREFERENCES_LENGTH = 200; // New limit for preferences
  private readonly MAX_DECISIONS_LENGTH = 200; // New limit for decisions

  constructor() {
    // Create RAG data directory
    const userHome = process.env.HOME || process.env.USERPROFILE || '.';
    this.dataDir = path.join(userHome, '.enterprise-desktop', 'conversation-rag');
    this.indexFile = path.join(this.dataDir, 'conversation-index.json');
    this.contextFile = path.join(this.dataDir, 'active-contexts.json');

    // Ensure directory exists
    if (!fs.existsSync(this.dataDir)) {
      fs.mkdirSync(this.dataDir, { recursive: true });
    }

    // Load existing data
    this.loadIndex();
    this.loadActiveContexts();
  }

  /**
   * Add a new message to the conversation index
   */
  async indexMessage(chatId: string, message: Message, turnNumber: number): Promise<void> {
    const entry: ConversationEntry = {
      id: `${chatId}_${turnNumber}_${message.role}`,
      chatId,
      messageId: `msg_${Date.now()}`,
      role: message.role,
      content: message.content,
      rawContent: message.rawContent,
      timestamp: message.createdAt || new Date(),
      turnNumber,
      tokens: this.estimateTokens(message.content)
    };

    // Add to index
    if (!this.conversationIndex.has(chatId)) {
      this.conversationIndex.set(chatId, []);
    }
    this.conversationIndex.get(chatId)!.push(entry);

    // Persist index
    await this.saveIndex();
  }

  /**
   * Search through conversation history
   */
  async searchConversation(
    chatId: string, 
    query: string, 
    type: 'regex' | 'keyword' | 'grep' = 'keyword',
    limit: number = 10
  ): Promise<SearchResult[]> {
    const entries = this.conversationIndex.get(chatId) || [];
    const results: SearchResult[] = [];

    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i];
      let matches = false;
      let matchedText = '';

      switch (type) {
        case 'regex':
          try {
            const regex = new RegExp(query, 'gi');
            const match = entry.content.match(regex);
            if (match) {
              matches = true;
              matchedText = match[0];
            }
          } catch (error) {
            // Invalid regex, skip
            continue;
          }
          break;

        case 'grep':
          // Simple grep-like search with line matching
          const lines = entry.content.split('\n');
          for (const line of lines) {
            if (line.toLowerCase().includes(query.toLowerCase())) {
              matches = true;
              matchedText = line.trim();
              break;
            }
          }
          break;

        case 'keyword':
        default:
          if (entry.content.toLowerCase().includes(query.toLowerCase())) {
            matches = true;
            // Find the context around the match
            const index = entry.content.toLowerCase().indexOf(query.toLowerCase());
            const start = Math.max(0, index - 50);
            const end = Math.min(entry.content.length, index + query.length + 50);
            matchedText = entry.content.substring(start, end);
          }
          break;
      }

      if (matches) {
        // Calculate relevance score (simple implementation)
        let relevanceScore = 1.0;
        if (type === 'keyword') {
          const queryWords = query.toLowerCase().split(' ');
          const contentWords = entry.content.toLowerCase().split(' ');
          const matchCount = queryWords.filter(word => 
            contentWords.some(contentWord => contentWord.includes(word))
          ).length;
          relevanceScore = matchCount / queryWords.length;
        }

        // Add contextual messages (before/after)
        const context = {
          before: i > 0 ? entries[i - 1] : undefined,
          after: i < entries.length - 1 ? entries[i + 1] : undefined
        };

        results.push({
          entry,
          relevanceScore,
          matchedText,
          context
        });
      }
    }

    // Sort by relevance and recency
    results.sort((a, b) => {
      const relevanceDiff = b.relevanceScore - a.relevanceScore;
      if (Math.abs(relevanceDiff) > 0.1) return relevanceDiff;
      return b.entry.timestamp.getTime() - a.entry.timestamp.getTime();
    });

    return results.slice(0, limit);
  }

  /**
   * Update active context notes for a chat
   */
  async updateActiveContext(
    chatId: string, 
    notes: string, 
    action: 'append' | 'replace' | 'clear' = 'replace'
  ): Promise<ActiveContext> {
    let context = this.activeContexts.get(chatId);
    
    if (!context) {
      context = {
        chatId,
        notes: '',
        goal: '',
        preferences: '',
        decisions: '',
        taskProgress: '',
        completionStatus: 'in_progress',
        lastUpdated: new Date(),
        version: 1
      };
    }

    switch (action) {
      case 'clear':
        context.notes = '';
        break;
      case 'append':
        const newNotes = context.notes + '\n' + notes;
        context.notes = this.truncateText(newNotes, this.MAX_CONTEXT_NOTES_LENGTH);
        break;
      case 'replace':
      default:
        context.notes = this.truncateText(notes, this.MAX_CONTEXT_NOTES_LENGTH);
        break;
    }

    context.lastUpdated = new Date();
    context.version += 1;

    this.activeContexts.set(chatId, context);
    await this.saveActiveContexts();

    return context;
  }

  /**
   * Get the context window for a chat (recent messages + active notes)
   */
  async getContextWindow(
    chatId: string, 
    includeSearchResults?: { query: string; type: 'regex' | 'keyword' | 'grep' }
  ): Promise<ContextWindow> {
    const entries = this.conversationIndex.get(chatId) || [];
    const activeContext = this.activeContexts.get(chatId);
    
    // Get recent messages (last N turns, truncated)
    const recentMessages = entries
      .slice(-this.RECENT_MESSAGES_COUNT * 2) // Get more to account for user/assistant pairs
      .map(entry => ({
        ...entry,
        content: this.truncateText(entry.content, this.MAX_MESSAGE_LENGTH)
      }));

    // Get search results if requested
    let searchResults: SearchResult[] | undefined;
    if (includeSearchResults) {
      searchResults = await this.searchConversation(
        chatId,
        includeSearchResults.query,
        includeSearchResults.type,
        3 // Limit search results in context
      );
    }

    // Estimate total tokens
    const totalTokens = this.estimateContextTokens({
      activeNotes: activeContext?.notes || '',
      recentMessages,
      searchResults
    });

    return {
      activeNotes: activeContext?.notes || '',
      recentMessages,
      searchResults,
      totalTokens
    };
  }

  /**
   * Generate a context prompt for the model
   */
  generateContextPrompt(contextWindow: ContextWindow): string {
    let prompt = '';

    // Active notes
    if (contextWindow.activeNotes.trim()) {
      prompt += `## Active Context Notes\n${contextWindow.activeNotes}\n\n`;
    }

    // Recent conversation
    if (contextWindow.recentMessages.length > 0) {
      prompt += `## Recent Conversation (Last ${this.RECENT_MESSAGES_COUNT} turns)\n`;
      contextWindow.recentMessages.forEach(msg => {
        const role = msg.role === 'user' ? 'User' : msg.role === 'assistant' ? 'Assistant' : 'System';
        prompt += `**${role}:** ${msg.content}\n\n`;
      });
    }

    // Search results if available
    if (contextWindow.searchResults && contextWindow.searchResults.length > 0) {
      prompt += `## Relevant Previous Context\n`;
      contextWindow.searchResults.forEach((result, i) => {
        prompt += `${i + 1}. **${result.entry.role}** (${result.entry.timestamp.toLocaleString()}): ${result.matchedText}\n`;
      });
      prompt += '\n';
    }

    prompt += `---\n*Context tokens: ~${contextWindow.totalTokens}*\n\n`;

    return prompt;
  }

  // Private helper methods

  private truncateText(text: string, maxLength: number): string {
    if (text.length <= maxLength) return text;
    return text.substring(0, maxLength - 3) + '...';
  }

  private estimateTokens(text: string): number {
    // Rough estimation: ~4 characters per token
    return Math.ceil(text.length / 4);
  }

  private estimateContextTokens(context: {
    activeNotes: string;
    recentMessages: ConversationEntry[];
    searchResults?: SearchResult[];
  }): number {
    let tokens = 0;
    
    tokens += this.estimateTokens(context.activeNotes);
    
    context.recentMessages.forEach(msg => {
      tokens += this.estimateTokens(msg.content);
    });

    if (context.searchResults) {
      context.searchResults.forEach(result => {
        tokens += this.estimateTokens(result.matchedText);
      });
    }

    return tokens;
  }

  private async loadIndex(): Promise<void> {
    try {
      if (fs.existsSync(this.indexFile)) {
        const data = JSON.parse(fs.readFileSync(this.indexFile, 'utf8'));
        this.conversationIndex = new Map(
          Object.entries(data).map(([chatId, entries]: [string, any]) => [
            chatId,
            entries.map((e: any) => ({ ...e, timestamp: new Date(e.timestamp) }))
          ])
        );
      }
    } catch (error) {
      console.error('Failed to load conversation index:', error);
    }
  }

  private async saveIndex(): Promise<void> {
    try {
      const data: Record<string, ConversationEntry[]> = {};
      this.conversationIndex.forEach((entries, chatId) => {
        data[chatId] = entries;
      });
      fs.writeFileSync(this.indexFile, JSON.stringify(data, null, 2));
    } catch (error) {
      console.error('Failed to save conversation index:', error);
    }
  }

  private async loadActiveContexts(): Promise<void> {
    try {
      if (fs.existsSync(this.contextFile)) {
        const data = JSON.parse(fs.readFileSync(this.contextFile, 'utf8'));
        this.activeContexts = new Map(
          Object.entries(data).map(([chatId, context]: [string, any]) => [
            chatId,
            { ...context, lastUpdated: new Date(context.lastUpdated) }
          ])
        );
      }
    } catch (error) {
      console.error('Failed to load active contexts:', error);
    }
  }

  private async saveActiveContexts(): Promise<void> {
    try {
      const data: Record<string, ActiveContext> = {};
      this.activeContexts.forEach((context, chatId) => {
        data[chatId] = context;
      });
      fs.writeFileSync(this.contextFile, JSON.stringify(data, null, 2));
    } catch (error) {
      console.error('Failed to save active contexts:', error);
    }
  }

  /**
   * Extract context notes automatically from a model's response
   */
  async extractAndUpdateContextFromResponse(
    chatId: string,
    assistantResponse: string,
    userMessage?: string
  ): Promise<{ extracted: boolean; context?: ActiveContext }> {
    try {
      let context = this.activeContexts.get(chatId);
      if (!context) {
        context = {
          chatId,
          notes: '',
          goal: '',
          preferences: '',
          decisions: '',
          lastUpdated: new Date(),
          version: 1
        };
      }

      let updated = false;

      // Extract goal from user message (highest priority - original request)
      if (userMessage && !context.goal) {
        const goal = this.extractGoal(userMessage);
        if (goal) {
          context.goal = goal;
          updated = true;
        }
      }

      // Extract preferences from user message
      if (userMessage) {
        const preferences = this.extractUserPreferences(userMessage);
        if (preferences && !context.preferences?.includes(preferences)) {
          context.preferences = context.preferences 
            ? `${context.preferences}; ${preferences}` 
            : preferences;
          updated = true;
        }
      }

      // Extract decisions and task info from assistant response
      const decisions = this.extractDecisions(assistantResponse);
      if (decisions && !context.decisions?.includes(decisions)) {
        context.decisions = context.decisions 
          ? `${context.decisions}; ${decisions}` 
          : decisions;
        updated = true;
      }

      // Extract and track task progress
      const taskInfo = this.extractTaskInformation(assistantResponse);
      if (taskInfo) {
        const newNote = `Task: ${taskInfo}`;
        if (!context.notes.includes(newNote)) {
          context.notes = context.notes 
            ? `${context.notes}; ${newNote}` 
            : newNote;
          updated = true;
        }
      }

      // Track task progress and completion status
      const progressInfo = this.extractTaskProgress(assistantResponse);
      if (progressInfo) {
        context.taskProgress = progressInfo;
        updated = true;
      }

      // Update completion status based on response content
      const completionStatus = this.assessCompletionStatus(assistantResponse, context.goal || '');
      if (completionStatus !== context.completionStatus) {
        context.completionStatus = completionStatus;
        updated = true;
      }

      if (updated) {
        // Ensure fields don't exceed limits
        context.goal = context.goal?.substring(0, this.MAX_GOAL_LENGTH) || '';
        context.preferences = context.preferences?.substring(0, this.MAX_PREFERENCES_LENGTH) || '';
        context.decisions = context.decisions?.substring(0, this.MAX_DECISIONS_LENGTH) || '';
        context.notes = context.notes?.substring(0, this.MAX_CONTEXT_NOTES_LENGTH) || '';
        
        context.lastUpdated = new Date();
        context.version += 1;

        this.activeContexts.set(chatId, context);
        await this.saveActiveContexts();

        return { extracted: true, context };
      }
      
      return { extracted: false };
    } catch (error) {
      console.error('Failed to extract context from response:', error);
      return { extracted: false };
    }
  }

  /**
   * Extract key information from assistant responses using pattern matching
   */
  private extractKeyInformation(assistantResponse: string, userMessage?: string): string {
    const extractedInfo: string[] = [];

    // Extract user preferences and requirements
    if (userMessage) {
      const preferences = this.extractUserPreferences(userMessage);
      if (preferences) extractedInfo.push(`User: ${preferences}`);
    }

    // Extract task status and objectives from assistant response
    const taskInfo = this.extractTaskInformation(assistantResponse);
    if (taskInfo) extractedInfo.push(`Task: ${taskInfo}`);

    // Extract important decisions or outcomes
    const decisions = this.extractDecisions(assistantResponse);
    if (decisions) extractedInfo.push(`Decision: ${decisions}`);

    // Extract technical specifications or configurations
    const techSpecs = this.extractTechnicalSpecs(assistantResponse);
    if (techSpecs) extractedInfo.push(`Tech: ${techSpecs}`);

    return extractedInfo.join('; ').substring(0, this.MAX_CONTEXT_NOTES_LENGTH - 50);
  }

  private extractGoal(userMessage: string): string | null {
    const goalPatterns = [
      /I (?:want|need) (?:to|you to) ([^.!?]+)/i,
      /(?:Can you|Could you|Please) ([^.!?]+)/i,
      /I would like (?:to|you to) ([^.!?]+)/i,
      /(?:Help me|Assist me (?:with|to)) ([^.!?]+)/i,
      /My (?:goal|objective|task) is to ([^.!?]+)/i,
      /I'm (?:trying to|looking to|planning to) ([^.!?]+)/i,
      // More imperative/direct goal patterns
      /^([^.!?]*(?:find|parse|create|make|build|analyze|extract|process|generate|rank|compare)[^.!?]*)/i,
      /^([^.!?]*(?:all|every|each|multiple|several)[^.!?]*)/i,
      // Task with quantities
      /([^.!?]*(?:\d+|\ball\b|\bevery\b|\beach\b|\bmultiple\b)[^.!?]*)/i
    ];

    for (const pattern of goalPatterns) {
      const match = userMessage.match(pattern);
      if (match) {
        const goal = match[1].trim();
        // Ensure we capture the full context for complex tasks
        if (goal.length < 50 && userMessage.length > goal.length + 10) {
          // If the extracted goal seems incomplete, take more context
          return userMessage.substring(0, 180).trim();
        }
        return goal.substring(0, 180);
      }
    }
    
    // Fallback: if no pattern matches but it looks like a task, capture the whole message
    if (userMessage.match(/(?:find|parse|create|make|build|analyze|extract|process|generate|rank|compare|all|every|each)/i)) {
      return userMessage.substring(0, 180).trim();
    }
    
    return null;
  }

  private extractUserPreferences(userMessage: string): string | null {
    const preferencePatterns = [
      /Please (?:make sure|ensure|remember) ([^.!?]+)/i,
      /It (?:should|must|needs to) ([^.!?]+)/i,
      /I (?:prefer|would prefer) ([^.!?]+)/i,
      /Don't (?:forget|ignore) ([^.!?]+)/i,
      /(?:Important|Key|Critical): ([^.!?]+)/i
    ];

    for (const pattern of preferencePatterns) {
      const match = userMessage.match(pattern);
      if (match) {
        return match[1].trim().substring(0, 100);
      }
    }
    return null;
  }

  private extractTaskInformation(response: string): string | null {
    const taskPatterns = [
      /(?:I'm|I'll|I will) (?:implementing|creating|building|working on|processing|parsing|analyzing) ([^.]+)/i,
      /(?:The task|Objective|Goal) is to ([^.]+)/i,
      /(?:Completed|Finished) ([^.]+)/i,
      /(?:Need to|Must) ([^.]+)/i,
      /(?:Working on|Processing) ([^.]+)/i,
      // Multi-step task patterns
      /(?:systematic approach|comprehensive|step by step) (?:to|for) ([^.]+)/i,
      /(?:process (?:each|all|every)) ([^.]+)/i,
      /(?:extract|parse|analyze) (?:all|each|every|\d+) ([^.]+)/i,
      // Quantitative task tracking
      /(?:all|each|\d+) ([^.]*(?:resumes|files|documents|items|entries)[^.]*)/i
    ];

    for (const pattern of taskPatterns) {
      const match = response.match(pattern);
      if (match) {
        const task = match[1].trim();
        // For complex multi-step tasks, capture more context
        if (task.includes('all') || task.includes('each') || task.match(/\d+/)) {
          return task.substring(0, 120); // Longer limit for complex tasks
        }
        return task.substring(0, 100);
      }
    }
    return null;
  }

  private extractDecisions(response: string): string | null {
    const decisionPatterns = [
      /(?:I've decided to|We'll use|I'll implement) ([^.]+)/i,
      /(?:The approach is|Strategy:) ([^.]+)/i,
      /(?:Selected|Chosen|Using) ([^.]+) (?:because|since|for)/i
    ];

    for (const pattern of decisionPatterns) {
      const match = response.match(pattern);
      if (match) {
        return match[1].trim().substring(0, 80);
      }
    }
    return null;
  }

  private extractTechnicalSpecs(response: string): string | null {
    const techPatterns = [
      /(?:Configuration|Config|Settings): ([^.]+)/i,
      /(?:File path|Path): ([^.]+)/i,
      /(?:Port|URL|Endpoint): ([^.]+)/i,
      /(?:Database|DB): ([^.]+)/i,
      /(?:API key|Token|Auth): (\w+)/i
    ];

    for (const pattern of techPatterns) {
      const match = response.match(pattern);
      if (match) {
        return match[1].trim().substring(0, 80);
      }
    }
    return null;
  }

  /**
   * Extract task progress information from assistant responses
   */
  private extractTaskProgress(response: string): string | null {
    const progressPatterns = [
      // Quantitative progress patterns
      /(?:completed|processed|parsed|analyzed|finished)\s+(\d+)\s+(?:of|out of)\s+(\d+)/i,
      /(?:completed|processed|parsed|analyzed|finished)\s+(\d+)\s+(?:resumes|files|documents|items)/i,
      /(?:\d+\/\d+|\d+ of \d+|\d+ out of \d+)/i,
      
      // Step-based progress patterns
      /(?:step|phase|stage)\s+(\d+)\s+(?:of|out of)\s+(\d+)/i,
      /(?:completed|finished)\s+step\s+(\d+)/i,
      
      // Status-based progress patterns
      /(?:still working on|continuing with|next processing)/i,
      /(?:remaining|left to|still need to)/i,
      
      // Completion indicators
      /(?:all done|completed all|finished all|processing complete)/i,
      /(?:final|last|completed the)/i
    ];

    for (const pattern of progressPatterns) {
      const match = response.match(pattern);
      if (match) {
        return match[0].trim().substring(0, 100);
      }
    }
    
    return null;
  }

  /**
   * Assess completion status based on response content and context
   */
  private assessCompletionStatus(response: string, goal?: string): 'in_progress' | 'partial' | 'completed' {
    const response_lower = response.toLowerCase();
    
    // Check for explicit completion signals
    const completionSignals = [
      'all done', 'completed all', 'finished all', 'processing complete',
      'task complete', 'all processed', 'completely finished'
    ];
    
    const partialSignals = [
      'let me know if', 'would you like', 'need anything else',
      'partial', 'incomplete', 'some of', 'first few'
    ];
    
    const progressSignals = [
      'still working', 'continuing', 'next', 'processing',
      'in progress', 'working on'
    ];

    // Check against goal if available (quantitative tasks)
    if (goal) {
      const goalNumbers = goal.match(/(\d+)/g);
      const responseNumbers = response.match(/(?:completed|processed|parsed|analyzed|finished)\s+(\d+)/gi);
      
      if (goalNumbers && responseNumbers) {
        const targetCount = parseInt(goalNumbers[0]);
        const completedMatch = response.match(/(?:completed|processed|parsed|analyzed|finished)\s+(\d+)/i);
        
        if (completedMatch) {
          const completedCount = parseInt(completedMatch[1]);
          if (completedCount >= targetCount) {
            return 'completed';
          } else if (completedCount > 0) {
            return 'partial';
          }
        }
      }
    }

    // Check explicit signals
    if (completionSignals.some(signal => response_lower.includes(signal))) {
      return 'completed';
    }
    
    if (partialSignals.some(signal => response_lower.includes(signal))) {
      return 'partial';
    }
    
    if (progressSignals.some(signal => response_lower.includes(signal))) {
      return 'in_progress';
    }

    // Default assessment based on response length and content
    if (response.length < 200 && (response_lower.includes('help') || response_lower.includes('need'))) {
      return 'partial';
    }

    return 'in_progress';
  }

  /**
   * Format search results for display in tool responses
   */
  private formatSearchResults(results: SearchResult[], query: string): string {
    if (results.length === 0) {
      return `No results found for "${query}".`;
    }

    let formatted = `## 🔍 Search Results for "${query}"\n\n`;
    formatted += `Found ${results.length} relevant message${results.length > 1 ? 's' : ''}:\n\n`;

    results.forEach((result, i) => {
      const timestamp = result.entry.timestamp.toLocaleString();
      const role = result.entry.role === 'user' ? '👤 User' : '🤖 Assistant';
      
      formatted += `### ${i + 1}. ${role} (${timestamp})\n`;
      formatted += `**Relevance:** ${Math.round(result.relevanceScore * 100)}%\n`;
      formatted += `**Content:** "${result.matchedText}"\n`;
      
      if (result.context.before) {
        formatted += `**Context Before:** "${result.context.before.content.substring(0, 100)}..."\n`;
      }
      if (result.context.after) {
        formatted += `**Context After:** "${result.context.after.content.substring(0, 100)}..."\n`;
      }
      
      formatted += '\n---\n\n';
    });

    return formatted;
  }

  /**
   * Generate automatic context for injection into model prompts
   */
  async generateAutoContext(chatId: string, recentMessageCount: number = 2): Promise<string> {
    try {
      const activeContext = this.activeContexts.get(chatId);
      const contextWindow = await this.getContextWindow(chatId);
      
      if (!activeContext && contextWindow.recentMessages.length === 0) {
        return '';
      }

      let autoContext = '## 🎯 Context\n\n';
      let currentTokenCount = 0;

      // Add goal (highest priority)
      if (activeContext?.goal?.trim()) {
        const goalSection = `**Goal:** ${activeContext.goal}\n\n`;
        const goalTokens = this.estimateTokens(goalSection);
        if (currentTokenCount + goalTokens < this.MAX_CONTEXT_TOKENS) {
          autoContext += goalSection;
          currentTokenCount += goalTokens;
        }
      }

      // Add requirements (if space allows)
      if (activeContext?.preferences?.trim() && currentTokenCount < this.MAX_CONTEXT_TOKENS * 0.7) {
        const prefSection = `**Requirements:** ${activeContext.preferences}\n\n`;
        const prefTokens = this.estimateTokens(prefSection);
        if (currentTokenCount + prefTokens < this.MAX_CONTEXT_TOKENS) {
          autoContext += prefSection;
          currentTokenCount += prefTokens;
        }
      }

      // Add decisions (if space allows)
      if (activeContext?.decisions?.trim() && currentTokenCount < this.MAX_CONTEXT_TOKENS * 0.8) {
        const decisionSection = `**Decisions:** ${activeContext.decisions}\n\n`;
        const decisionTokens = this.estimateTokens(decisionSection);
        if (currentTokenCount + decisionTokens < this.MAX_CONTEXT_TOKENS) {
          autoContext += decisionSection;
          currentTokenCount += decisionTokens;
        }
      }

      // Add task progress (critical for multi-step tasks)
      if (activeContext?.taskProgress?.trim() && currentTokenCount < this.MAX_CONTEXT_TOKENS * 0.9) {
        const progressSection = `**Progress:** ${activeContext.taskProgress}\n\n`;
        const progressTokens = this.estimateTokens(progressSection);
        if (currentTokenCount + progressTokens < this.MAX_CONTEXT_TOKENS) {
          autoContext += progressSection;
          currentTokenCount += progressTokens;
        }
      }

      // Add completion status (critical for task awareness)
      if (activeContext?.completionStatus && currentTokenCount < this.MAX_CONTEXT_TOKENS * 0.95) {
        const statusSection = `**Status:** ${activeContext.completionStatus}\n\n`;
        const statusTokens = this.estimateTokens(statusSection);
        if (currentTokenCount + statusTokens < this.MAX_CONTEXT_TOKENS) {
          autoContext += statusSection;
          currentTokenCount += statusTokens;
        }
      }

      // Add recent exchange only if there's space and it's truly needed
      if (contextWindow.recentMessages.length > 0 && currentTokenCount < this.MAX_CONTEXT_TOKENS * 0.6) {
        const recentContext = contextWindow.recentMessages
          .slice(-Math.min(recentMessageCount, 2)) // Limit to max 2 recent messages
          .map(msg => {
            const role = msg.role === 'user' ? '👤' : '🤖';
            return `${role} ${msg.content.substring(0, 80)}${msg.content.length > 80 ? '...' : ''}`;
          })
          .join('\n');

        if (recentContext) {
          const recentSection = `**Recent:**\n${recentContext}\n\n`;
          const recentTokens = this.estimateTokens(recentSection);
          if (currentTokenCount + recentTokens < this.MAX_CONTEXT_TOKENS) {
            autoContext += recentSection;
            currentTokenCount += recentTokens;
          }
        }
      }

      // Only add token count if there's actual context
      if (autoContext.length > 20) {
        autoContext += `---\n*${currentTokenCount} est. tokens*\n`;
        return autoContext;
      }
      
      return '';
    } catch (error) {
      console.error('Failed to generate auto context:', error);
      return '';
    }
  }
}