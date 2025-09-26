import { AgentConfig } from '../../../../../shared/types/agent-types';

export type LocalProvider = 'anthropic' | 'openai' | 'google' | 'xai';
export type AnthropicProduct = 'claude-desktop' | 'claude-cli';
export type OpenAIProduct = 'codex-cli';
export type GoogleProduct = 'gemini-cli';
export type XAIProduct = 'grok-cli';

export interface LocalTabProps {
  agent: AgentConfig;
  activeProduct: string;
  onProductChange?: (product: string) => void;
  onEnable: () => void;
  onDisable: () => void;
  configStatus: 'idle' | 'configuring' | 'success' | 'error';
  instructions?: string;
  available?: boolean;
  configured?: boolean;
  serverName?: string;
  otherServers?: string[];
}