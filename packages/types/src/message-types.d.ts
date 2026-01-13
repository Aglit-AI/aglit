export type AgentId = string & {
  readonly __brand: unique symbol;
};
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
  rawContent?: string;
  toolExecutions?: any[];
  isLoading?: boolean;
  isHiddenFromUser?: boolean;
  isSystemValidation?: boolean;
  id?: string;
  timestamp?: string;
  oauthTriggered?: boolean;
  role?: 'user' | 'system' | 'assistant';
  needsToolValidation?: boolean;
  startChatFromHere?: boolean;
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
  agentId?: string;
  browserViewId?: string;
  isBrowserActive?: boolean;
  isStreaming?: boolean;
  needsUserInput?: boolean;
  contextVariables?: Record<string, string>;
  contextVectorSets?: Record<string, any>;
  delegationLevel?: number;
  parentChatId?: string;
  agentVersion?: string;
  evaluationId?: string;
  evaluationPromptId?: string;
  evaluationStatus?: 'pending' | 'success' | 'failure' | 'timeout';
}
