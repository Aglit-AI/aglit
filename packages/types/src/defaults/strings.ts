/**
 * Shared copy for builder shortcuts used across web, mobile, and desktop apps.
 * Keep these strings in sync with the desktop experience so all clients
 * describe the builders consistently.
 */

export type BuilderShortcutKey =
  | 'build-agents'
  | 'build-tasks'
  | 'build-tools'
  | 'build-tools-builtin'
  | 'build-tools-custom'
  | 'build-tools-mcp'
  | 'build-browsers'
  | 'build-containers'
  | 'build-vms'
  | 'build-security-sessions';

export interface BuilderShortcutCopy {
  title: string;
  description: string;
}

export const BUILDER_SHORTCUT_COPY: Record<BuilderShortcutKey, BuilderShortcutCopy> = {
  'build-agents': {
    title: 'Agents',
    description: 'Create agents with custom access, tools, and prompts.',
  },
  'build-tasks': {
    title: 'Tasks',
    description: 'Automate recurring work by triggering agents on a schedule.',
  },
  'build-tools': {
    title: 'Tools',
    description: 'Browse built-in tools, create custom automations, and connect MCP integrations.',
  },
  'build-tools-builtin': {
    title: 'Built In',
    description: 'Pre-built browser, app, and terminal tools ready to use.',
  },
  'build-tools-custom': {
    title: 'Custom',
    description: 'Script-based tools you create that can invoke any other tool.',
  },
  'build-tools-mcp': {
    title: 'MCP',
    description: 'Third-party integrations via the Model Context Protocol.',
  },
  'build-browsers': {
    title: 'Browser Profiles',
    description: 'Manage browser profiles and security settings for automated browser tasks.',
  },
  'build-containers': {
    title: 'Containers',
    description: 'Create, secure, and launch predefined container environments for your agents.',
  },
  'build-vms': {
    title: 'Virtual Machines',
    description: 'Manage virtual machine configurations and execution targets.',
  },
  'build-security-sessions': {
    title: 'Security Sessions',
    description: 'Monitor and manage active security sessions and access controls.',
  },
};

/**
 * Default order for Build Something New surfaces.
 */
export const DEFAULT_BUILD_SHORTCUT_ORDER: BuilderShortcutKey[] = [
  'build-agents',
  'build-tasks',
  'build-tools',
  'build-browsers',
  'build-containers',
];

/**
 * Section headers and descriptions for home page sections.
 */
export const HOME_PAGE_COPY = {
  buildSection: {
    title: 'Build Something New',
    subtitle: 'Spin up an agent, automation, or tool in seconds.',
  },
  agentsSection: {
    title: 'Your Agents',
    subtitle: 'Tap an agent to launch it on your computer.',
  },
  emptyAgents: {
    title: 'No agents created yet',
    description:
      'Create an agent from your desktop app, enable anywhere access, and it will appear here automatically.',
  },
} as const;
