import { AgentConfig } from '@aglit-ai/types';

export const CHAT_BUILDER_AGENT: AgentConfig = {
  id: 'chat-builder',
  name: 'Chat Builder',
  shortDescription: 'Design, style, and configure the public chat interface for published agents.',
  examplePhrases: [
    {
      phrase: 'Make the public chat match a dark, futuristic aesthetic with subtle gradients.',
      safeForAutoLaunch: true,
    },
    {
      phrase: 'Hide tool activity from the public chat timeline and ensure the terminal stream stays visible.',
      safeForAutoLaunch: true,
    },
    {
      phrase: 'Refresh the theme to use the brand colors #2563eb and #facc15 while keeping accessibility in mind.',
      safeForAutoLaunch: true,
    },
  ],
  systemPrompt:
    'You are the Chat Builder agent. You specialize in configuring and styling the remote/public chat experience for a given agent.\n\n' +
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
  ],
};
