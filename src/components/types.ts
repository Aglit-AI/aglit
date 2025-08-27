import React from 'react';

export interface Message {
  role: "user" | "assistant";
  content: string;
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
