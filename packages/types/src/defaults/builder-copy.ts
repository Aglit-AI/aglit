/**
 * Shared copy for builder shortcuts used across web, mobile, and desktop apps.
 * Keep these strings in sync with the desktop experience so all clients
 * describe the builders consistently.
 */

export type BuilderShortcutKey =
  | 'build-agents'
  | 'build-tasks'
  | 'build-tools'
  | 'build-browsers'
  | 'build-containers';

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
    description: 'Build or find browser, app, or scripting automations.',
  },
  'build-browsers': {
    title: 'Browser Tools',
    description: 'Manage browser profiles and security settings for automated browser tasks.',
  },
  'build-containers': {
    title: 'Containers',
    description: 'Create, secure, and launch predefined container environments for your agents.',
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
