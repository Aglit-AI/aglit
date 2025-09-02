import React from 'react';

import { ActionExecutionData } from './chat/ActionExecution';

export interface Message {
  role: 'user' | 'assistant' | 'system';
  content: string;
  rawContent?: string; // Raw unprocessed content from AI model
  toolExecutions?: ActionExecutionData[];
  proposedActions?: ActionExecutionData[];
  confidence?: number; // Confidence level for automatic execution (0-1)
  isLoading?: boolean; // Show loading animation while waiting for response
  isHiddenFromUser?: boolean; // Hide message from UI but keep for AI context
  isSystemValidation?: boolean; // System message for tool validation reminders
  needsToolValidation?: boolean; // Flag indicating this message needs tool validation
  id?: string; // Unique message identifier
  timestamp?: string; // Message timestamp
  oauthTriggered?: boolean; // Flag to prevent repeated OAuth triggers
}

export interface ChatMessage {
  role: 'user' | 'assistant' | 'system';
  content: string;
}

export type Provider = 'openai' | 'anthropic' | 'ollama';

export interface IntegrationCard {
  key: string;
  title: string;
  desc: string;
  Logo: React.ComponentType<{ className?: string }>;
}

export interface Assistant {
  name: string;
  isActive?: boolean;
}

export interface RecentItem {
  title: string;
}

export interface Chat {
  id: string;
  title: string;
  messages: Message[];
  createdAt: Date;
  updatedAt: Date;
  browserViewId?: string;
  isBrowserActive?: boolean;
  isStreaming?: boolean;
  hasNewMessages?: boolean;
  needsUserInput?: boolean;
}
