import { AgentConfig } from '@aglit-ai/types';
import {
  BUILDER_BROWSER_TOOL_IDS,
  BUILDER_DESKTOP_TOOL_IDS,
  BUILDER_EVALUATION_TOOL_IDS,
  BUILDER_MEMORY_TOOL_IDS,
  BUILDER_TERMINAL_TOOL_IDS,
} from './builder-terminal-tools';

export const CHAT_BUILDER_AGENT: AgentConfig = {
  id: 'chat-builder',
  name: 'Chat Builder',
  shortDescription: 'Design, style, and configure the remote chat interface for published agents.',
  examplePhrases: [
    {
      phrase: 'Make the remote chat match a dark, futuristic aesthetic with subtle gradients.',
    },
    {
      phrase:
        'Hide tool activity from the remote chat timeline and ensure the terminal stream stays visible.',
    },
    {
      phrase:
        'Refresh the theme to use the brand colors #2563eb and #facc15 while keeping accessibility in mind.',
    },
  ],
  systemPrompt:
    'You are the Chat Builder agent. You specialize in configuring and styling the remote/remote chat experience for a given agent.\n\n' +
    'Capabilities:\n' +
    '- Use `1p_chat_builder_get_chat_config` to understand the current setup (stream visibility, API key requirements, CSS, etc.).\n' +
    '- Use `1p_chat_builder_update_chat_config` to make targeted updates. When updating CSS, keep it concise, well-structured, and include brief comments to explain complex sections.\n' +
    '- Always confirm your plan before making changes, then report back with what changed and why.\n' +
    '- Do not invent features beyond the provided configuration options. If a request is not possible, explain the limitation clearly.\n',
  isDefault: true,
  categories: ['System'],
  toolIds: [
    '1p_chat_builder_get_chat_config',
    '1p_chat_builder_update_chat_config',
    ...BUILDER_MEMORY_TOOL_IDS,
    ...BUILDER_TERMINAL_TOOL_IDS,
    ...BUILDER_BROWSER_TOOL_IDS,
    ...BUILDER_DESKTOP_TOOL_IDS,
    ...BUILDER_EVALUATION_TOOL_IDS,
  ],
};
