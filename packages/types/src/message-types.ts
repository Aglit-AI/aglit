export type EmployeeId = string & { readonly __brand: unique symbol };

export interface Participant {
  name: string;
  id: string;
}

export type MessageType = 'task' | 'tool' | 'system' | 'response';

export interface Message {
  chatId: string;
  from: Participant;
  to: Participant;
  type?: MessageType;
  content: string;
  rawContent?: string; // Raw unprocessed content from AI model
  toolExecutions?: any[]; // Will be typed more specifically later
  isLoading?: boolean; // Show loading animation while waiting for response
  isHiddenFromUser?: boolean; // Hide message from UI but keep for AI context
  isSystemValidation?: boolean; // System message for tool validation reminders
  id?: string; // Unique message identifier
  timestamp?: string; // Message timestamp
  oauthTriggered?: boolean; // Flag to prevent repeated OAuth triggers
  role?: 'user' | 'system' | 'assistant'; // Legacy role field for compatibility
  needsToolValidation?: boolean; // Flag for tool validation requirements
  startChatFromHere?: boolean; // Flag to indicate conversation should start from this message
}

export interface ChatMessage {
  from: Participant;
  to: Participant;
  content: string;
}

export interface Chat {
  id: string;
  title: string;
  messages: Message[];
  createdAt: Date;
  updatedAt: Date;
  userId: string;
  employeeId?: string;
  browserViewId?: string;
  isBrowserActive?: boolean;
  isStreaming?: boolean;
  needsUserInput?: boolean;
  // Context optimization fields
  contextVariables?: Record<string, string>; // varName -> value
  contextVectorSets?: Record<string, any>; // setId -> vector set metadata
  // Delegation fields
  delegationLevel?: number; // Track delegation depth (0 = root, 1-3 = delegated)
  parentChatId?: string; // Reference to parent chat if this is a delegated chat
  // Agent versioning fields
  agentVersion?: string; // Track which agent version was used for this chat
  // Evaluation fields
  evaluationId?: string; // If this chat is part of an evaluation run
  evaluationPromptId?: string; // Specific prompt being evaluated
  evaluationStatus?: 'pending' | 'success' | 'failure' | 'timeout'; // Current evaluation status
}
