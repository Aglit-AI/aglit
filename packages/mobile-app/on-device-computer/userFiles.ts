import { NativeModules, Platform } from 'react-native';
import type { WorkspaceEntry } from './workspace';

type SelectedFile = { id: string; name: string; kind: 'file'; uri?: string };
type UserFilesBridge = {
  deleteScope(scope: string): Promise<void>;
  list(scope: string): Promise<SelectedFile[]>;
  pickFiles(scope: string): Promise<SelectedFile[]>;
  pickPhotos(scope: string): Promise<SelectedFile[]>;
  read(scope: string, id: string): Promise<string>;
  write(scope: string, id: string, content: string, expectedContent: string | null): Promise<void>;
  savePhoto(scope: string, id: string): Promise<{ assetIdentifier: string }>;
  openLink(url: string): Promise<void>;
};
function bridge(): UserFilesBridge {
  const value = NativeModules.MobileUserFilesModule;
  if (Platform.OS !== 'ios' || !value) throw new Error('Files and Photos access requires the updated iPhone app.');
  return value;
}
const root = '/user-files';
const previews = new Map<string, string>();
function remember(scope: string, path: string, content: string) {
  const key = `${scope}:${fileId(path)}`;
  previews.delete(key); previews.set(key, content);
  while (previews.size > 16) previews.delete(previews.keys().next().value!);
  return content;
}
export const isUserFilePath = (path: string) => path === root || path.startsWith(root + '/');
function fileId(path: string): string {
  const match = /^\/user-files\/([A-Za-z0-9-]+)\/[^/]+$/.exec(path);
  if (!match) throw new Error('Select this document from Files or Photos first.');
  return match[1];
}
const entries = (files: SelectedFile[]): WorkspaceEntry[] => files.map(file => ({
  kind: 'file', name: file.name, path: `${root}/${file.id}/${encodeURIComponent(file.name).slice(0, 350)}`,
}));
export const userFiles = {
  async delete(scope: string) {
    await bridge().deleteScope(scope);
    for (const key of previews.keys()) if (key.startsWith(scope + ':')) previews.delete(key);
  },
  async list(scope: string) { return entries(await bridge().list(scope)); },
  async pick(scope: string, photos = false) { return entries(await (photos ? bridge().pickPhotos(scope) : bridge().pickFiles(scope))); },
  cached(scope: string, path: string) { return previews.get(`${scope}:${fileId(path)}`); },
  async read(scope: string, path: string) { return remember(scope, path, await bridge().read(scope, fileId(path))); },
  async write(scope: string, path: string, content: string, expected?: string) {
    await bridge().write(scope, fileId(path), content, expected ?? null);
    remember(scope, path, content);
  },
  async edit(scope: string, path: string, oldText: string, newText: string) {
    const content = await this.read(scope, path);
    if (!content.includes(oldText) || content.indexOf(oldText) !== content.lastIndexOf(oldText)) throw new Error('Text must match exactly once.');
    await this.write(scope, path, content.replace(oldText, () => newText), content);
  },
  savePhoto(scope: string, path: string) { return bridge().savePhoto(scope, fileId(path)); },
  openLink(url: string) { return bridge().openLink(url); },
};
