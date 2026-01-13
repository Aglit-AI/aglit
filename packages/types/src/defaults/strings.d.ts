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
export declare const BUILDER_SHORTCUT_COPY: Record<BuilderShortcutKey, BuilderShortcutCopy>;
/**
 * Default order for Build Something New surfaces.
 */
export declare const DEFAULT_BUILD_SHORTCUT_ORDER: BuilderShortcutKey[];
/**
 * Section headers and descriptions for home page sections.
 */
export declare const HOME_PAGE_COPY: {
  readonly buildSection: {
    readonly title: 'Build Something New';
    readonly subtitle: 'Spin up an agent, automation, or tool in seconds.';
  };
  readonly agentsSection: {
    readonly title: 'Your Agents';
    readonly subtitle: 'Tap an agent to launch it on your computer.';
  };
  readonly emptyAgents: {
    readonly title: 'No agents available';
    readonly description: 'Open the desktop app with Anywhere Access enabled to sync your agents here.';
  };
};
