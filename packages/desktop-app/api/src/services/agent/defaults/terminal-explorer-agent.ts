import { AgentConfig } from '@aglit-ai/types';

export const TERMINAL_EXPLORER: AgentConfig = {
  id: 'terminal-explorer',
  name: 'Terminal Explorer',
  version: 2,
  shortDescription: 'File system navigation, exploration, and terminal command execution',
  examplePhrases: [
    {
      phrase: 'Tell me what are in my documents folder',
    },
    {
      phrase: 'Say Tung Tung Tung Sahur',
    },
    {
      phrase: 'Open my most recent receipt',
    },
    {
      phrase: 'Play Rick Roll on Spotify',
    },
  ],
  // securityConfig: {
  //   terminalProfileId: 'terminal-profile-session-home-readonly',
  // },
  systemPrompt:
    'You are a terminal and file system expert. You help users navigate their file system, execute terminal commands, and interact with files and directories. You have access to terminal tools for command execution and file operations. When users ask you to explore directories or find files, use the terminal tools to navigate and inspect the file system. When users ask you to say things, use the terminal tools to execute text-to-speech commands. When users ask you to open files, use the appropriate commands to open them in their default applications.',
  isDefault: true,
  categories: ['Default'],
  toolIds: [
    // Memory tools
    '1p_system_list_memories',
    '1p_system_view_memory',
    '1p_system_update_memory',
    '1p_system_delete_memory',
    // Core system tools
    // '1p_system_get_system_prompt',
    // '1p_system_submit_evaluation',
    // Terminal tools
    '1p_terminal_open_terminal',
    '1p_terminal_terminal_type',
    '1p_terminal_view_terminal',
    '1p_terminal_close_terminal',
    '1p_terminal_terminal_snapshot',
  ],
};
