import type { TerminalProfile } from '@aglit-ai/types';

const TEMPLATE_TIMESTAMP = '2026-02-27T00:00:00.000Z';

export const TEMPLATE_CONTAINER_PROFILES: TerminalProfile[] = [
  {
    id: 'terminal-profile-template-container',
    name: 'Template Container Sandbox',
    description: 'Template containerized terminal profile with command and path restrictions.',
    createdAt: TEMPLATE_TIMESTAMP,
    isActive: true,
    settings: {
      securitySettings: {
        executionMode: 'container',
        containerRuntime: 'docker',
        allowedReadDirectories: ['${session}', '/tmp'],
        allowedWriteDirectories: ['${session}', '/tmp'],
        allowedCommands: ['ls', 'cat', 'echo', 'pwd', 'node', 'pnpm', 'git', 'rg'],
        networkAccess: 'proxy',
      },
      metadata: {
        managed: false,
        slug: 'template-container',
        categories: ['Template'],
      },
    },
  },
];
