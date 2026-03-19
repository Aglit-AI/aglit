import type { TerminalProfile } from '@aglit-ai/types';
import { TEMPLATE_PROFILE_IDS } from './profile-ids.js';

const TIMESTAMP = '2026-02-27T00:00:00.000Z';

export const CONTAINER_PROFILES: TerminalProfile[] = [
  {
    id: TEMPLATE_PROFILE_IDS.terminalSandbox,
    name: 'Template Container Sandbox',
    description: 'Template containerized terminal profile with command and path restrictions.',
    createdAt: TIMESTAMP,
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
        slug: 'template-container-sandbox',
        categories: ['Template', 'Security'],
      },
    },
  },
];

export const TEMPLATE_CONTAINER_PROFILES = CONTAINER_PROFILES;
