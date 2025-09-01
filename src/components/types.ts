import React from 'react';
import { ToolExecutionData } from './chat/ToolExecution';
import { ProposedAction } from './chat/ActionProposal';

export interface Message {
  role: "user" | "assistant";
  content: string;
  rawContent?: string; // Raw unprocessed content from AI model
  toolExecutions?: ToolExecutionData[];
  proposedActions?: ProposedAction[];
  confidence?: number; // Confidence level for automatic execution (0-1)
  isLoading?: boolean; // Show loading animation while waiting for response
  isHiddenFromUser?: boolean; // Hide message from UI but keep for AI context
}

export interface ChatMessage {
  role: "user" | "assistant" | "system";
  content: string;
}

export type Provider = "openai" | "anthropic" | "ollama";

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
}
