import React from 'react';

import {
  AgentId,
  Participant,
  MessageType,
  Message,
  ChatMessage,
  Chat as BaseChat
} from '../../shared/types/message-types';

// Extend the shared Chat type with frontend-specific fields
export interface Chat extends BaseChat {
  messages: Message[]; // Use the extended Message type instead of BaseMessage
  hasNewMessages?: boolean; // Frontend-specific field to track unread messages
}

// Re-export shared types for convenience
export type { AgentId, Participant, MessageType, ChatMessage, Message };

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

