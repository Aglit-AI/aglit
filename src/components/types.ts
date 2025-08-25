export interface Message {
  role: "user" | "assistant";
  content: string;
}

export interface ChatMessage extends Message {
  role: "user" | "assistant" | "system";
}

export type Provider = "openai" | "anthropic";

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
