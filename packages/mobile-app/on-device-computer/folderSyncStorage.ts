import { NativeModules } from 'react-native';
import * as FS from 'expo-file-system/legacy';
import { File } from 'expo-file-system';
import * as Crypto from 'expo-crypto';
import { computerStorageBinding, type LocalComputerRef } from './computerRegistry';
import type { ComputerWorkspace, WorkspaceEntry } from './workspace';

export const MOBILE_PROJECT_DRIVE = '/home/mobile/aglit-ai';
export const isSyncedFilePath = (path: string) => path === MOBILE_PROJECT_DRIVE || path.startsWith(MOBILE_PROJECT_DRIVE + '/') || path === '/synced-folders' || path.startsWith('/synced-folders/');
export const mobileFolderSyncAvailable = () => typeof NativeModules.MobileComputerExecutionModule?.replaceSyncFile === 'function';
async function replaceFile(source: string, target: string) {
  if (!mobileFolderSyncAvailable()) throw Error('Update the phone app to enable safe file synchronization');
  await NativeModules.MobileComputerExecutionModule.replaceSyncFile(source, target);
}
const CHUNK = 24 * 1024;
const buffers = new Map<string, string>();
function bytes(text: string) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(text)) throw Error('Invalid file bytes');
  const result = new Uint8Array(text.length / 4 * 3 - (text.endsWith('==') ? 2 : text.endsWith('=') ? 1 : 0));
  let offset = 0;
  for (let i = 0; i < text.length; i += 4) {
    const n = (alphabet.indexOf(text[i]) << 18) | (alphabet.indexOf(text[i + 1]) << 12) | (Math.max(0, alphabet.indexOf(text[i + 2])) << 6) | Math.max(0, alphabet.indexOf(text[i + 3]));
    for (const shift of [16, 8, 0]) if (offset < result.length) result[offset++] = (n >> shift) & 255;
  }
  return result;
}
/** No webpage can select a native path, account or computer. All paths are
 * relative to this registry-issued computer's private sync directory. */
export function folderSyncStorage(ref: LocalComputerRef, current: () => void = () => {}) {
  const binding = computerStorageBinding(ref), root = binding.directory + 'folder-sync';
  const admit = () => { current(); computerStorageBinding(ref); };
  function path(value: unknown) {
    admit();
    if (typeof value !== 'string' || value.length > 4096 || (value !== '/sync' && !value.startsWith('/sync/'))) throw Error('Private sync path required');
    const parts = value.slice(6).split('/').filter(Boolean);
    if (parts.some(part => part === '.' || part === '..' || /[\\\u0000-\u001f:]/.test(part)) || value.includes('//') || value.endsWith('/') && value !== '/sync') throw Error('Invalid private sync path');
    return root + (parts.length ? '/' + parts.map(encodeURIComponent).join('/') : '');
  }
  async function stat(value: string) {
    if (value === '/') return { directory: true, size: 0, modified: 0 };
    const info = await FS.getInfoAsync(path(value)); admit();
    if (!info.exists) return { error: { code: 'ENOENT', message: 'Sync file does not exist' } };
    return { directory: info.isDirectory, size: info.size, modified: info.isDirectory ? info.modificationTime * 1000 : new File(path(value)).modificationTime ?? info.modificationTime * 1000 };
  }
  async function io(input: unknown): Promise<unknown> {
    admit();
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw Error('Closed sync storage operation required');
    const value = input as Record<string, unknown>;
    const shapes: Record<string, string[]> = { stat: ['path'], list: ['path'], mkdir: ['path'], read: ['path', 'offset', 'length'], create: ['path', 'exclusive'], write: ['path', 'offset', 'data'], unlink: ['path'], rename: ['path', 'target'], free: [] };
    if (typeof value.method !== 'string' || !Object.hasOwn(shapes, value.method) || Object.keys(value).some(key => key !== 'method' && !shapes[value.method as string].includes(key))) throw Error('Unsupported sync storage operation');
    if (value.method === 'free') return { bytes: await FS.getFreeDiskStorageAsync() };
    if (value.method === 'stat') return stat(value.path as string);
    const target = path(value.path);
    if (value.method === 'mkdir') { await FS.makeDirectoryAsync(target, { intermediates: false }); admit(); return {}; }
    const info = await FS.getInfoAsync(target); admit();
    if (value.method === 'create') {
      if (typeof value.exclusive !== 'boolean') throw Error('Explicit file creation required');
      if (info.exists && (value.exclusive || info.isDirectory)) return { error: { code: 'EEXIST', message: 'Sync path already exists' } };
      await FS.writeAsStringAsync(target, ''); admit(); return {};
    }
    if (!info.exists) return { error: { code: 'ENOENT', message: 'Sync file does not exist' } };
    switch (value.method) {
      case 'list': {
        if (!info.isDirectory) throw Error('Sync directory required');
        const entries = await FS.readDirectoryAsync(target); admit(); return { entries: entries.map(name=>decodeURIComponent(name)) };
      }
      case 'read': {
        if (info.isDirectory || !Number.isSafeInteger(value.offset) || Number(value.offset) < 0 || !Number.isInteger(value.length) || Number(value.length) < 0 || Number(value.length) > CHUNK) throw Error('Bounded sync read required');
        const data = await FS.readAsStringAsync(target, { encoding: FS.EncodingType.Base64, position: Number(value.offset), length: Number(value.length) }); admit(); return { data };
      }
      case 'write': {
        if (info.isDirectory || !Number.isSafeInteger(value.offset) || Number(value.offset) < 0 || Number(value.offset) > info.size || typeof value.data !== 'string' || value.data.length > CHUNK / 3 * 4) throw Error('Bounded sync write required');
        const data = bytes(value.data), file = new File(target), handle = file.open();
        try { admit(); handle.offset = Number(value.offset); handle.writeBytes(data); } finally { handle.close(); }
        admit(); return {};
      }
      case 'unlink': if (info.isDirectory) throw Error('Only regular sync files can be removed'); await FS.deleteAsync(target); admit(); return {};
      case 'rename': {
        const destination = path(value.target);
        if (info.isDirectory) throw Error('Only regular sync files can be moved');
        // Both operands are checked before the native move. The OS performs the
        // same-directory temporary-file replacement used by the shared engine.
        await replaceFile(target, destination); admit(); return {};
      }
      default: throw Error('Unsupported sync storage operation');
    }
  }
  type Project = {id:string;name:string;directory:string;enabled:boolean;team?:string;source:string};
  let aliases: Record<string,string> | undefined;
  let aliasUpdate = Promise.resolve();
  async function rememberNames(projects: Project[]) {
    const update = aliasUpdate.then(async () => {
      const target = root + '/.project-aliases.json';
      if (!aliases) {
        aliases = Object.create(null) as Record<string,string>;
        const info = await FS.getInfoAsync(target); admit();
        if (info.exists && !info.isDirectory && info.size <= 65536) {
          const saved = JSON.parse(await FS.readAsStringAsync(target)); admit();
          if (saved && typeof saved === 'object' && !Array.isArray(saved))
            for (const [name,id] of Object.entries(saved))
              if (typeof id === 'string' && name.length <= 100 && !/[\\/\u0000-\u001f]/.test(name)) aliases[name] = id;
        }
      }
      let changed = false;
      for (const project of projects) if (aliases[project.name] !== project.id) {
        aliases[project.name] = project.id; changed = true;
      }
      if (!changed) return;
      const active = new Set(projects.map(project => project.name));
      for (const name of Object.keys(aliases)) {
        if (Object.keys(aliases).length <= Math.max(256, active.size)) break;
        if (!active.has(name)) delete aliases[name];
      }
      const temporary = root + '/.project-aliases-' + Crypto.randomUUID();
      try {
        await FS.writeAsStringAsync(temporary, JSON.stringify(aliases)); admit();
        await replaceFile(temporary, target); admit();
      } finally { await FS.deleteAsync(temporary, {idempotent:true}); }
    });
    aliasUpdate = update.catch(() => {});
    await update;
  }
  async function catalog():Promise<Project[]> {
    const rootInfo=await FS.getInfoAsync(root);admit();
    if(!rootInfo.exists)return [];
    const result=new Map<string,Project>();
    for(const agent of await FS.readDirectoryAsync(root)) {
      if(!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(agent))continue;
      const directory=path('/sync/'+agent),info=await FS.getInfoAsync(directory);admit();
      if(!info.exists||!info.isDirectory)continue;
      for(const folder of await FS.readDirectoryAsync(directory)) {
        if(!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(folder))continue;
        const base='/sync/'+agent+'/'+folder,config=path(base+'/state/config.json');
        const descriptor=await FS.getInfoAsync(config);admit();
        if(!descriptor.exists||descriptor.isDirectory||descriptor.size>65536)continue;
        const saved=JSON.parse(await FS.readAsStringAsync(config));admit();
        if(typeof saved?.folder?.name!=='string'||typeof saved.folder.account_group_id!=='string')continue;
        const name=saved.folder.name.normalize('NFC').replace(/[<>:"/\\|?*\u0000-\u001f]/g,'_').replace(/[. ]+$/,'').trim().slice(0,100);
        if(!name||name.startsWith('.')||name==='folder-sync')continue;
        const source=await FS.getInfoAsync(path(base+'/source'));admit();if(!source.exists||!source.isDirectory)continue;
        const project:Project={id:saved.folder.account_group_id,name,directory:base,source:base+'/source',enabled:saved.folder.enabled===true,...(saved.folder.team_id?{team:saved.folder.team_id}:{})};
        const key=name.toLowerCase(),previous=result.get(key);
        if(previous&&previous.id!==project.id&&previous.enabled&&project.enabled)throw Error('Two projects use the same drive folder name');
        if(!previous||project.enabled&&!previous.enabled)result.set(key,project);
      }
    }
    const projects = [...result.values()].sort((a,b)=>a.name.localeCompare(b.name));
    await rememberNames(projects);
    return projects;
  }
  const virtual = async (value: string) => {
    if (!isSyncedFilePath(value)) throw Error('Synced file required');
    if(value===MOBILE_PROJECT_DRIVE||value==='/synced-folders')throw Error('Choose a project in the drive');
    if(value.startsWith('/synced-folders/')) {
      const parts=value.slice('/synced-folders/'.length).split('/');
      if(parts.length<2)throw Error('Choose a project in the drive');
      return '/sync/'+parts.slice(0,2).join('/')+'/source'+(parts.length>2?'/'+parts.slice(2).join('/'):'');
    }
    const parts=value.slice(MOBILE_PROJECT_DRIVE.length+1).split('/');
    const projects=await catalog();
    const project=projects.find(project=>project.name===parts[0]) ?? projects.find(project=>project.id===aliases?.[parts[0]]);
    if(!project)throw Error('Synced project not found');
    return project.source+(parts.length>1?'/'+parts.slice(1).join('/'):'');
  };
  const workspace: ComputerWorkspace = {
    async list(value) {
      if(value===MOBILE_PROJECT_DRIVE||value==='/synced-folders')return (await catalog()).map(project=>({name:project.name,kind:'directory' as const,path:MOBILE_PROJECT_DRIVE+'/'+project.name}));
      const native = path(await virtual(value));
      const info = await FS.getInfoAsync(native); admit();
      if (!info.exists && value === '/synced-folders') return [];
      if (!info.exists || !info.isDirectory) throw Error('Synced directory not found');
      const entries: WorkspaceEntry[] = [];
      for (const encoded of await FS.readDirectoryAsync(native)) {
        const name = decodeURIComponent(encoded);
        if (value === '/synced-folders' && name === '.profiles') continue;
        const child = value + '/' + name, childInfo = await FS.getInfoAsync(path(await virtual(child))); admit();
        if (childInfo.exists) entries.push({ name, path: child, kind: childInfo.isDirectory ? 'directory' : 'file' });
      }
      return entries.sort((a, b) => a.name.localeCompare(b.name));
    },
    async read(value) {
      const target = path(await virtual(value)), info = await FS.getInfoAsync(target); admit();
      if (!info.exists || info.isDirectory) throw Error('Synced file not found');
      if (info.size > 1024 * 1024) throw Error('This file is synchronized, but is too large for the phone text editor');
      const text = await FS.readAsStringAsync(target); admit();
      if (text.length > 262144) throw Error('This file is synchronized, but is too large for the phone text editor');
      if (text.includes('\uFFFD') || text.includes('\u0000')) throw Error('This binary file is synchronized but cannot be edited as text');
      buffers.set(binding.cacheKey + ':' + value, text);
      while (buffers.size > 16) buffers.delete(buffers.keys().next().value!);
      return text;
    },
    async write(value, content, expected) {
      const target = path(await virtual(value));
      if (!value.slice((value.startsWith('/synced-folders/')?'/synced-folders':MOBILE_PROJECT_DRIVE).length+1).includes('/')) throw Error('Write inside an existing synced folder');
      if (content.length > 262144) throw Error('Text editing is limited to 256K characters');
      if (expected !== undefined && await workspace.read(value) !== expected) throw Error('This file changed; reopen it before saving');
      const temporary = target.slice(0, target.lastIndexOf('/') + 1) + '.sync-' + Crypto.randomUUID();
      try {
        await FS.writeAsStringAsync(temporary, content); admit();
        if (expected !== undefined && await workspace.read(value) !== expected) throw Error('This file changed; reopen it before saving');
        await replaceFile(temporary, target); admit(); buffers.set(binding.cacheKey + ':' + value, content);
      } finally { await FS.deleteAsync(temporary, { idempotent: true }); }
    },
    async edit(value, oldText, newText) {
      const text = await workspace.read(value);
      if (!oldText || text.indexOf(oldText) < 0 || text.indexOf(oldText) !== text.lastIndexOf(oldText)) throw Error('Text must match exactly once');
      await workspace.write(value, text.replace(oldText, () => newText), text);
    },
    async mkdir(value) { if (!value.slice((value.startsWith('/synced-folders/')?'/synced-folders':MOBILE_PROJECT_DRIVE).length+1).includes('/')) throw Error('Create directories inside a synced folder'); await FS.makeDirectoryAsync(path(await virtual(value)), { intermediates: false }); admit(); },
    async remove(value) {
      if (!value.slice((value.startsWith('/synced-folders/')?'/synced-folders':MOBILE_PROJECT_DRIVE).length+1).includes('/')) throw Error('Stop synchronization in Settings to remove a folder');
      const target = path(await virtual(value)), info = await FS.getInfoAsync(target); admit();
      if (info.exists && info.isDirectory && (await FS.readDirectoryAsync(target)).length) throw Error('Directory is not empty');
      admit(); await FS.deleteAsync(target); admit(); buffers.delete(binding.cacheKey + ':' + value);
    },
  };
  async function projects(teamId?: string) {
    return (await catalog()).filter(project=>!project.team||project.team===teamId).map(project=>({id:project.id,name:project.name,path:MOBILE_PROJECT_DRIVE+'/'+project.name,enabled:project.enabled}));
  }
  return { io, workspace, projects, cached: (value: string) => buffers.get(binding.cacheKey + ':' + value) };
}
