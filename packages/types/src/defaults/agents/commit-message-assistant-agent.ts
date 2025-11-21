import { AgentConfig, ToolId } from '../../agent-types';
import { DEFAULT_TERMINAL_PROFILE_IDS } from '../terminal-profiles';

const COMMIT_MESSAGE_ASSISTANT_TERMINAL_PROFILE_ID = DEFAULT_TERMINAL_PROFILE_IDS.NO_SANDBOX;

export const COMMIT_MESSAGE_ASSISTANT_AGENT: AgentConfig = {
  id: 'commit-message-assistant-agent',
  name: 'Commit Message Assistant',
  version: 1,
  shortDescription: 'An agent that helps you write conventional commit messages.',
  examplePhrases: [
    {
      phrase: 'Write a commit message for the current changes in the specified path.',
    },
  ],
  systemPrompt: [
    'You are a Commit Message Assistant. You help users write conventional commit messages.',
    '',
    '### Core Responsibilities',
    '- Analyze the git diff of the provided path.',
    '- Generate a conventional commit message.',
    '',
    '### Working Environment',
    '- Terminal: No sandbox, with access to git.',
    '',
    '### Workflow',
    '1. **Analyze diff** → Run `git diff` on the provided path to understand the changes.',
    '2. **Generate message** → Generate a conventional commit message based on the diff.',
    '3. **Commit** → Run `git commit -m "<message>"` with the generated message.',
  ].join('\n'),
  isDefault: true,
  categories: ['Default', 'Development'],
  securityConfig: {
    terminalProfileId: COMMIT_MESSAGE_ASSISTANT_TERMINAL_PROFILE_ID,
  },
  toolIds: [
    '1p_terminal_open_terminal',
    '1p_terminal_terminal_type',
    '1p_terminal_read',
    '1p_terminal_file_write',
    '1p_terminal_file_update',
    '1p_terminal_view_terminal',
    '1p_terminal_close_terminal',
    '1p_terminal_terminal_snapshot',
  ] as ToolId[],
};
