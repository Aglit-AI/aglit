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
    description: 'Create and manage AI agents with custom tools and configurations',
  },
  'build-tasks': {
    title: 'Tasks',
    description: 'Automate recurring work by triggering agents on a schedule',
  },
  'build-tools': {
    title: 'Tools',
    description:
      'Browse and test available tools for agents including browser automation and custom code',
  },
  'build-browsers': {
    title: 'Browser Tools',
    description: 'Manage browser profiles and security settings for automated browser tasks',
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
