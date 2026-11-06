import type { OnDeviceComputerToolResult } from '@aglit-ai/types/generated/runtime-api-types';
import { resolveWorkspacePath } from './workspace';

/** Read only this native computer’s existing filesystem capability. Never an OS path or remote device. */
export async function browseNativeProjectDirectory(computer: {
  desktopState(): unknown;
  executeTool(input: { action: 'files_list'; path: string }): Promise<OnDeviceComputerToolResult>;
}, input?: string) {
  const desktop = computer.desktopState() as { terminal_cwd?: string };
  const directory = resolveWorkspacePath(input ?? desktop.terminal_cwd ?? '/home/mobile');
  const result = await computer.executeTool({ action: 'files_list', path: directory });
  const folders = (result.entries ?? []).filter(entry => entry.kind === 'directory' && !entry.name.startsWith('.'));
  const parent = directory === '/' ? '/' : directory.slice(0, directory.lastIndexOf('/')) || '/';
  return { action: 'browse' as const, path: directory, parent,
    directories: folders.slice(0, 200).map(({ name, path }) => ({ name, path })), truncated: folders.length > 200 };
}
