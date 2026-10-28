import { resolveWorkspacePath, type ComputerWorkspace } from './workspace';

const PREFIX = 'aglit-workspace://preview';
export type WebsitePreview = { root: string; entry: string; files: Record<string, string>; url: string };

/** Publish one explicit project, never the whole home directory or native files. */
export async function workspaceWebsitePreview(workspace: ComputerWorkspace, raw: string): Promise<WebsitePreview | null> {
  if (!raw.startsWith('aglit-workspace:')) return null;
  const url = new URL(raw);
  if (url.protocol !== 'aglit-workspace:' || url.host !== 'preview' || url.username || url.password || url.search || url.hash || raw.length > 2048) {
    throw new Error('Use aglit-workspace://preview/home/mobile/project/index.html');
  }
  const path = decodeURIComponent(url.pathname);
  if (resolveWorkspacePath(path) !== path.replace(/\/$/, '') || /[\\\u0000-\u001f]/.test(path)) throw new Error('Invalid website path');
  const entryPath = path.endsWith('/') ? `${path}index.html` : path;
  if (!/\.html?$/i.test(entryPath)) throw new Error('Open an HTML file or a directory ending in /');
  const root = entryPath.slice(0, entryPath.lastIndexOf('/'));
  if (!/^\/(home\/mobile|tmp)\/.+/.test(root)) throw new Error('Place the website in a project folder inside /home/mobile or /tmp');
  await workspace.read(entryPath);
  const files: Record<string, string> = Object.create(null);
  let count = 0, size = 0;
  const visit = async (directory: string) => {
    for (const node of await workspace.list(directory)) {
      if (++count > 500) throw new Error('Website has too many files');
      if (node.kind === 'directory') await visit(node.path);
      else {
        const content = await workspace.read(node.path);
        size += content.length;
        if (content.length > 262144 || size > 2 * 1024 * 1024) throw new Error('Website preview exceeds the workspace limit');
        files[node.path.slice(root.length + 1)] = content;
      }
    }
  };
  await visit(root);
  return { root, entry: entryPath.slice(root.length + 1), files, url: PREFIX + entryPath.split('/').map(encodeURIComponent).join('/') };
}
