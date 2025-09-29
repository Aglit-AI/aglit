import { ProposedAction, ToolExecution } from './legacy/tool-types';

// Chat-related types
export interface ChatMessage {
  id?: string;
  content: string;
  role: 'user' | 'assistant' | 'system';
  timestamp: Date;
  proposedActions?: ProposedAction[];
  toolExecutions?: ToolExecution[];
}

export interface StreamData {
  text: string;
  done: boolean;
  toolCalls?: Array<{ name: string; arguments: Record<string, unknown> }>;
  confidence?: number;
  error?: string;
  message?: string;
}
