import { mobileStringHash } from '../utils/mobileStringHash';
import { recordNativeProjectCatalog, recordNativeSyncStorage, recordNativeSyncRead } from './nativeComputerDiagnostics';
import { NativeModules } from 'react-native';
import * as FS from 'expo-file-system/legacy';
import { Directory, File, Paths } from 'expo-file-system';
import { remoteSessionBytesToBase64 } from '@aglit-ai/public-api-client/mobile-remote-session-client';
import * as Crypto from 'expo-crypto';
import { computerStorageBinding, type LocalComputerRef } from './computerRegistry';
import type { WorkspaceEntry, WorkspaceSnapshot } from './workspace';
import type { TerminalDriveWorkspace } from './terminalWorkspaceFs';

import { MOBILE_PROJECT_DRIVE } from './mobileProjectDrive';
export { MOBILE_PROJECT_DRIVE } from './mobileProjectDrive';
export const isSyncedFilePath = (path: string) => path === MOBILE_PROJECT_DRIVE || path.startsWith(MOBILE_PROJECT_DRIVE + '/') || path === '/synced-folders' || path.startsWith('/synced-folders/');
export const mobileFolderSyncAvailable = () => typeof NativeModules.MobileComputerExecutionModule?.replaceSyncFile === 'function';
async function replaceFile(source: string, target: string) {
  if (!mobileFolderSyncAvailable()) throw Error('Update the phone app to enable safe file synchronization');
  recordNativeSyncStorage('replace', 'started');
  try {
    await NativeModules.MobileComputerExecutionModule.replaceSyncFile(source, target);
    recordNativeSyncStorage('replace', 'complete');
  } catch (error) { recordNativeSyncStorage('replace', 'failed'); throw error; }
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
export function folderSyncStorage(ref: LocalComputerRef, current: () => void = () => {}, nativeIdentity?: Readonly<{employeeId:string;deviceId:string}>) {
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
    const target = path(value), kind = Paths.info(target); admit();
    if (!kind.exists) return { error: { code: 'ENOENT', message: 'Sync file does not exist' } };
    // This closed engine uses directory stats only for fresh type/existence
    // admission. Both Expo directory-info APIs recursively total descendants.
    // Regular-file metadata below remains exact for all content/hash guards.
    if (kind.isDirectory) return { directory: true, size: 0, modified: 0 };
    const info = new File(target).info(); admit();
    if (!info.exists) return { error: { code: 'ENOENT', message: 'Sync file does not exist' } };
    return { directory: false, size: info.size ?? 0, modified: info.modificationTime ?? 0 };
  }
  async function ioImpl(input: unknown): Promise<unknown> {
    admit();
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw Error('Closed sync storage operation required');
    const value = input as Record<string, unknown>;
    const shapes: Record<string, string[]> = { stat: ['path'], list: ['path'], mkdir: ['path'], read: ['path', 'offset', 'length'], create: ['path', 'exclusive'], write: ['path', 'offset', 'data'], unlink: ['path'], rename: ['path', 'target'], free: [] };
    if (typeof value.method !== 'string' || !Object.hasOwn(shapes, value.method) || Object.keys(value).some(key => key !== 'method' && !shapes[value.method as string].includes(key))) throw Error('Unsupported sync storage operation');
    if (value.method === 'free') return { bytes: await FS.getFreeDiskStorageAsync() };
    if (value.method === 'stat') return stat(value.path as string);
    const target = path(value.path);
    if (value.method === 'mkdir') { await FS.makeDirectoryAsync(target, { intermediates: false }); admit(); return {}; }
    if (value.method === 'read') {
      if (!Number.isSafeInteger(value.offset) || Number(value.offset) < 0 || !Number.isInteger(value.length) || Number(value.length) < 0 || Number(value.length) > CHUNK) throw Error('Bounded sync read required');
      const kind = Paths.info(target); admit();
      if (!kind.exists) return { error: { code: 'ENOENT', message: 'Sync file does not exist' } };
      if (kind.isDirectory) throw Error('Bounded sync read required');
      const file = new File(target), before = file.info(); admit();
      // Expo open() requires write permission. Its readonly whole-file API is
      // bounded here by the existing request limit or the canonical block size.
      const whole = (before.size ?? Infinity) <= CHUNK ||
        /\/blocks\/[a-f0-9]{64}$/.test(value.path as string) && (before.size ?? Infinity) <= 64 * 1024;
      const started=Date.now(),readKind=/\/blocks\/[a-f0-9]{64}$/.test(value.path as string)?'block':
        /\/state\//.test(value.path as string)?'state':/\/source(?:\/|$)/.test(value.path as string)?'source':'other';
      let failed=true;
      try {
      let data: Uint8Array;
      if (whole) {
        const snapshot = file.bytesSync(); admit();
        if (snapshot.length !== before.size) throw Error('Sync file changed during read');
        data = snapshot.slice(Number(value.offset), Number(value.offset) + Number(value.length));
      } else {
        // Large metadata/user files retain the original bounded readonly path.
        const encoded = await FS.readAsStringAsync(target, { encoding: FS.EncodingType.Base64, position: Number(value.offset), length: Number(value.length) }); admit();
        data = bytes(encoded);
      }
      const after = file.info(); admit();
      if (before.size !== after.size || before.modificationTime !== after.modificationTime ||
          data.length !== Math.min(Number(value.length), Math.max(0, (before.size ?? 0) - Number(value.offset)))) throw Error('Sync file changed during read');
      failed=false;return { data: remoteSessionBytesToBase64(data) };
      } finally { recordNativeSyncRead(readKind,whole?'snapshot':'legacy',Date.now()-started,failed); }
    }
    if (value.method === 'create') {
      if (typeof value.exclusive !== 'boolean') throw Error('Explicit file creation required');
      const kind = Paths.info(target); admit();
      if (kind.exists && (value.exclusive || kind.isDirectory)) return { error: { code: 'EEXIST', message: 'Sync path already exists' } };
      new File(target).create({ overwrite: !value.exclusive, intermediates: false }); admit(); return {};
    }
    const info = value.method === 'write' ? (() => {
      const kind = Paths.info(target); admit();
      if (!kind.exists || kind.isDirectory) return { exists: kind.exists, isDirectory: Boolean(kind.isDirectory), size: 0 };
      const size = new File(target).size; admit();
      if (size === null || !Number.isSafeInteger(size) || size < 0) throw Error('Sync file metadata unavailable');
      return { exists: true, isDirectory: false, size };
    })() : value.method === 'list' ? (() => {
      // Listing needs only a fresh kind check; legacy directory getInfo
      // recursively totals the growing cache before enumerating its names.
      const kind = Paths.info(target); admit();
      return { exists: kind.exists, isDirectory: Boolean(kind.isDirectory), size: 0 };
    })() : await FS.getInfoAsync(target); admit();
    if (!info.exists) return { error: { code: 'ENOENT', message: 'Sync file does not exist' } };
    switch (value.method) {
      case 'list': {
        if (!info.isDirectory) throw Error('Sync directory required');
        const entries = await FS.readDirectoryAsync(target); admit(); return { entries: entries };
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
  async function io(input: unknown): Promise<unknown> {
    const method = input && typeof input === 'object' && !Array.isArray(input)
      ? (input as Record<string, unknown>).method : undefined;
    const operation = typeof method === 'string' &&
      ['stat', 'list', 'mkdir', 'read', 'create', 'write', 'unlink', 'rename', 'free'].includes(method)
      ? method as 'stat'|'list'|'mkdir'|'read'|'create'|'write'|'unlink'|'rename'|'free' : undefined;
    if (operation) recordNativeSyncStorage(operation, 'started');
    try {
      const result = await ioImpl(input);
      if (operation) recordNativeSyncStorage(operation, 'complete');
      return result;
    } catch (error) {
      if (operation) recordNativeSyncStorage(operation, 'failed');
      throw error;
    }
  }
  type Project = {id:string;name:string;directory:string;enabled:boolean;team?:string;source:string;local:boolean};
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
    recordNativeProjectCatalog('opened',{deviceLocalOrigin:binding.deviceLocalOrigin === true,providerNamespaceEqualsOwner:(binding.providerNamespace ?? ref.accountNamespace) === ref.accountNamespace});
    const rootInfo=Paths.info(root);admit();
    if(!rootInfo.exists){recordNativeProjectCatalog('root_missing');return [];}
    const profile=mobileStringHash('current-employee-layout-v2\0'+ref.accountNamespace+':'+ref.id);admit();
    const indexPath=path('/sync/.profiles/'+profile+'.json'),indexInfo=await FS.getInfoAsync(indexPath);admit();
    if(!indexInfo.exists){recordNativeProjectCatalog('index_missing');return [];}
    if(indexInfo.isDirectory||indexInfo.size>65536)throw Error('Phone project index needs review');
    const index:unknown=JSON.parse(await FS.readAsStringAsync(indexPath));admit();
    if(!Array.isArray(index)||index.length>256)throw Error('Phone project index needs review');
    recordNativeProjectCatalog('index_loaded',{indexCount:index.length});
    const records=new Map<string,Project>();
    for(const key of index) {
      if(!key||typeof key!=='object'||Array.isArray(key)||Object.keys(key).some(name=>name!=='employeeId'&&name!=='folderId')||
        typeof key.employeeId!=='string'||typeof key.folderId!=='string'||
        !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(key.employeeId)||!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(key.folderId)) throw Error('Phone project index needs review');
      const base='/sync/'+key.employeeId+'/'+key.folderId,config=path(base+'/state/config.json');
      const descriptor=await FS.getInfoAsync(config);admit();
      if(!descriptor.exists||descriptor.isDirectory||descriptor.size>65536)throw Error('Phone project configuration needs review');
      const saved=JSON.parse(await FS.readAsStringAsync(config));admit();
      if(saved?.profile!==profile||saved.employeeId!==key.employeeId||saved.folder?.id!==key.folderId||
        saved.scope?.ownerId!==ref.accountNamespace||saved.scope?.employeeId!==key.employeeId||nativeIdentity&&saved.scope.deviceId!==nativeIdentity.deviceId) throw Error('Phone project ownership changed');
      if(typeof saved.folder.name!=='string'||typeof saved.folder.account_group_id!=='string')continue;
      const name=saved.folder.name.normalize('NFC').replace(/[<>:"/\\|?*\u0000-\u001f]/g,'_').replace(/[. ]+$/,'').trim().slice(0,100);
      if(!name||name.startsWith('.')||name==='folder-sync')continue;
      const source=Paths.info(path(base+'/source'));admit();if(!source.exists||!source.isDirectory)continue;
      const project:Project={id:saved.folder.account_group_id,name,directory:base,source:base+'/source',enabled:saved.folder.enabled===true,local:key.employeeId===nativeIdentity?.employeeId,...(saved.folder.team_id?{team:saved.folder.team_id}:{})};
      const previous=records.get(project.id);
      if(!previous||project.local&&!previous.local||project.local===previous.local&&project.enabled&&!previous.enabled)records.set(project.id,project);
    }
    const result=new Map<string,Project>();
    for(const project of records.values()) {
      const previous=result.get(project.name.toLowerCase());
      if(previous&&previous.id!==project.id&&previous.enabled&&project.enabled)throw Error('Two projects use the same drive folder name');
      if(!previous||project.enabled&&!previous.enabled)result.set(project.name.toLowerCase(),project);
    }
    const projects = [...result.values()].sort((a,b)=>a.name.localeCompare(b.name));
    await rememberNames(projects);
    recordNativeProjectCatalog('complete',{completeCount:projects.length});
    return projects;
  }
  let driveMutation: Promise<unknown> = Promise.resolve();
  function mutate<T>(operation: () => Promise<T>): Promise<T> {
    const next = driveMutation.then(async () => { admit(); return operation(); });
    driveMutation = next.catch(() => {}); return next;
  }
  function portableName(value: string) {
    if (!value || value !== value.normalize('NFC') || value.length > 100 || value !== value.trim() ||
      /[<>:"/\\|?*\u0000-\u001f\u007f]/.test(value) || /[. ]$/.test(value) || value.startsWith('.') ||
      /^(?:folder-sync|con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(value)) throw Error('Choose a portable project folder name');
    return value;
  }
  const pendingBase = '/sync/.pending-projects';
  async function pendingProjects(): Promise<Array<{name: string; path: string}>> {
    const info = await FS.getInfoAsync(path(pendingBase)); admit();
    if (!info.exists) return [];
    if (!info.isDirectory) throw Error('Pending project storage needs review');
    const entries = await FS.readDirectoryAsync(path(pendingBase)); admit();
    if (entries.length > 128) throw Error('Too many pending project folders');
    const result: Array<{name: string; path: string}> = [];
    for (const encoded of entries) {
      const name = portableName(encoded);
      const child = await FS.getInfoAsync(path(pendingBase + '/' + name)); admit();
      if (!child.exists || !child.isDirectory) throw Error('Pending project storage needs review');
      result.push({name, path: MOBILE_PROJECT_DRIVE + '/' + name});
    }
    return result.sort((a,b) => a.name.localeCompare(b.name));
  }
  function driveParts(value: string) {
    if (!value.startsWith(MOBILE_PROJECT_DRIVE + '/')) throw Error('Project drive path required');
    const parts = value.slice(MOBILE_PROJECT_DRIVE.length + 1).split('/');
    portableName(parts[0]);
    // Validate every component through the same private native root resolver.
    path(pendingBase + '/' + parts.join('/'));
    return parts;
  }
  const virtual = async (value: string) => {
    if (!isSyncedFilePath(value)) throw Error('Synced file required');
    if (value === MOBILE_PROJECT_DRIVE || value === '/synced-folders') throw Error('Choose a project in the drive');
    if (value.startsWith('/synced-folders/')) {
      const parts=value.slice('/synced-folders/'.length).split('/');
      if(parts.length<2)throw Error('Choose a project in the drive');
      return '/sync/'+parts.slice(0,2).join('/')+'/source'+(parts.length>2?'/'+parts.slice(2).join('/'):'');
    }
    const parts = driveParts(value);
    const pending = pendingBase + '/' + parts[0];
    const pendingInfo = await FS.getInfoAsync(path(pending)); admit();
    if (pendingInfo.exists) {
      if (!pendingInfo.isDirectory) throw Error('Pending project storage needs review');
      return pending + (parts.length > 1 ? '/' + parts.slice(1).join('/') : '');
    }
    const projects=await catalog();
    const project=projects.find(project=>project.name===parts[0]) ?? projects.find(project=>project.id===aliases?.[parts[0]]);
    if(!project)throw Error('ENOENT: synced project not found');
    return project.source+(parts.length>1?'/'+parts.slice(1).join('/'):'');
  };
  const MAX_SHELL_FILE = 16*1024*1024;
  async function readNativeBytes(target: string) {
    const info = await FS.getInfoAsync(target); admit();
    if (!info.exists || info.isDirectory) throw Error('ENOENT: synced file not found');
    if (info.size > MAX_SHELL_FILE) throw Error('Shell file reads are limited to 16MiB');
    const result = new Uint8Array(info.size), handle = new File(target).open();
    try {
      for (let offset=0; offset<result.length; offset+=CHUNK) {
        admit(); handle.offset=offset;
        const length=Math.min(CHUNK,result.length-offset), part=handle.readBytes(length);
        if (part.length !== length) throw Error('This file changed; retry reading it');
        result.set(part,offset);
      }
    } finally { handle.close(); }
    admit(); return result;
  }
  async function matchesBytes(target: string, expected: Uint8Array) {
    const info = await FS.getInfoAsync(target); admit();
    if (!info.exists || info.isDirectory || info.size !== expected.length) return false;
    const handle = new File(target).open();
    try {
      for (let offset=0; offset<expected.length; offset+=CHUNK) {
        admit(); handle.offset=offset;
        const length=Math.min(CHUNK,expected.length-offset), part=handle.readBytes(length);
        if (part.length !== length) return false;
        for (let index=0; index<length; index++) if (part[index] !== expected[offset+index]) return false;
      }
      admit(); return true;
    } finally { handle.close(); }
  }
  async function equalNativeFiles(source: string, target: string, size: number, check: () => void = admit) {
    const info = await FS.getInfoAsync(target); check();
    if (!info.exists || info.isDirectory || info.size !== size) return false;
    for (let offset=0; offset<size; offset+=CHUNK) {
      const options={encoding:FS.EncodingType.Base64,position:offset,length:Math.min(CHUNK,size-offset)};
      const original=await FS.readAsStringAsync(source,options); check();
      const existing=await FS.readAsStringAsync(target,options); check();
      if (original !== existing) return false;
    }
    return true;
  }
  const workspace: TerminalDriveWorkspace = {
    async readBytes(value) { return readNativeBytes(path(await virtual(value))); },
    writeBytes(value, data, expected) { return mutate(async () => {
      if (!(data instanceof Uint8Array) || data.byteLength > MAX_SHELL_FILE || expected !== undefined && expected !== null && (!(expected instanceof Uint8Array) || expected.byteLength > MAX_SHELL_FILE)) throw Error('Shell file writes are limited to 16MiB');
      if (driveParts(value).length < 2) throw Error('Write inside a project folder');
      const target=path(await virtual(value));
      if (expected instanceof Uint8Array && !await matchesBytes(target,expected)) throw Error('This file changed; retry saving it');
      if (expected === null && (await FS.getInfoAsync(target)).exists) throw Error('EEXIST: destination already exists');
      admit();
      if (await FS.getFreeDiskStorageAsync() < data.byteLength*2+32*1024*1024) throw Error('Not enough free space to save this file safely');
      admit();
      const temporary=target.slice(0,target.lastIndexOf('/')+1)+'.sync-'+Crypto.randomUUID(), file=new File(temporary);
      try {
        admit(); file.create({overwrite:false}); const handle=file.open();
        try { for (let offset=0;offset<data.byteLength;offset+=CHUNK) {admit();handle.offset=offset;handle.writeBytes(data.subarray(offset,Math.min(offset+CHUNK,data.byteLength)));} }
        finally {handle.close();}
        if (expected instanceof Uint8Array && !await matchesBytes(target,expected)) throw Error('This file changed; retry saving it');
        admit();
        if (expected === null) file.copy(new File(target)); else await replaceFile(temporary,target);
        admit(); buffers.delete(binding.cacheKey+':'+value);
      } finally {await FS.deleteAsync(temporary,{idempotent:true});}
    }); },
    async canRemoveProject(value) {
      const parts = driveParts(value);
      if (parts.length !== 1 || (await catalog()).some(project=>project.name===parts[0])) return false;
      return (await pendingProjects()).some(project=>project.name===parts[0]);
    },
    async stat(value) {
      if (value === MOBILE_PROJECT_DRIVE || value === '/synced-folders') return {kind:'directory',size:0,modified:0};
      let native: string;
      try { native = path(await virtual(value)); } catch (error) { if (error instanceof Error && error.message.startsWith('ENOENT:')) return null; throw error; }
      const info = await FS.getInfoAsync(native); admit();
      return info.exists ? {kind:info.isDirectory?'directory':'file',size:info.size,modified:info.modificationTime*1000} : null;
    },
    async list(value) {
      if(value===MOBILE_PROJECT_DRIVE||value==='/synced-folders') {
        const pending = await pendingProjects(), names = new Set(pending.map(project=>project.name));
        return [...pending, ...(await catalog()).filter(project=>!names.has(project.name)).map(project=>({name:project.name,path:MOBILE_PROJECT_DRIVE+'/'+project.name}))]
          .map(project=>({...project,kind:'directory' as const})).sort((a,b)=>a.name.localeCompare(b.name));
      }
      const native = path(await virtual(value));
      const info = await FS.getInfoAsync(native); admit();
      if (!info.exists || !info.isDirectory) throw Error('ENOENT: synced directory not found');
      const names = await FS.readDirectoryAsync(native); admit();
      if (names.length > 1000) throw Error('Directory is too large for the phone file browser');
      const entries: WorkspaceEntry[] = [];
      for (const encoded of names) {
        const name = encoded, child = value + '/' + name;
        const childInfo = await FS.getInfoAsync(path(await virtual(child))); admit();
        if (childInfo.exists) entries.push({ name, path: child, kind: childInfo.isDirectory ? 'directory' : 'file' });
      }
      return entries.sort((a, b) => a.name.localeCompare(b.name));
    },
    async read(value) {
      const target = path(await virtual(value)), info = await FS.getInfoAsync(target); admit();
      if (!info.exists || info.isDirectory) throw Error('ENOENT: synced file not found');
      if (info.size > 1024 * 1024) throw Error('This file is synchronized, but is too large for the phone text editor');
      const text = await FS.readAsStringAsync(target); admit();
      if (text.length > 262144) throw Error('This file is synchronized, but is too large for the phone text editor');
      if (text.includes('\uFFFD') || text.includes('\u0000')) throw Error('This binary file is synchronized but cannot be edited as text');
      buffers.set(binding.cacheKey + ':' + value, text);
      while (buffers.size > 16) buffers.delete(buffers.keys().next().value!);
      return text;
    },
    write(value, content, expected) { return mutate(async () => {
      const target = path(await virtual(value));
      if (!value.slice((value.startsWith('/synced-folders/')?'/synced-folders':MOBILE_PROJECT_DRIVE).length+1).includes('/')) throw Error('Write inside a project folder');
      if (content.length > 262144) throw Error('Text editing is limited to 256K characters');
      if (expected !== undefined && await workspace.read(value) !== expected) throw Error('This file changed; reopen it before saving');
      if (await FS.getFreeDiskStorageAsync() < content.length * 6 + 32 * 1024 * 1024) throw Error('Not enough free space to save this file safely');
      admit();
      const temporary = target.slice(0, target.lastIndexOf('/') + 1) + '.sync-' + Crypto.randomUUID();
      try {
        await FS.writeAsStringAsync(temporary, content); admit();
        if (expected !== undefined && await workspace.read(value) !== expected) throw Error('This file changed; reopen it before saving');
        await replaceFile(temporary, target); admit(); buffers.set(binding.cacheKey + ':' + value, content);
      } finally { await FS.deleteAsync(temporary, { idempotent: true }); }
    }); },
    async edit(value, oldText, newText) {
      const text = await workspace.read(value);
      if (!oldText || text.indexOf(oldText) < 0 || text.indexOf(oldText) !== text.lastIndexOf(oldText)) throw Error('Text must match exactly once');
      await workspace.write(value, text.replace(oldText, () => newText), text);
    },
    rename(source, target) { return mutate(async () => {
      const from = driveParts(source), to = driveParts(target);
      if (from.length === 1 || to.length === 1) {
        if (from.length !== 1 || to.length !== 1 || (await catalog()).some(project=>project.name===from[0])) throw Error('Use rename_project to rename a shared project');
        if ((await catalog()).some(project=>project.name===to[0]) || (await pendingProjects()).some(project=>project.name===to[0])) throw Error('EEXIST: project folder already exists');
        const original = path(pendingBase+'/'+from[0]), info = await FS.getInfoAsync(original); admit();
        if (!info.exists || !info.isDirectory) throw Error('ENOENT: pending project not found');
        new Directory(original).move(new Directory(path(pendingBase+'/'+to[0]))); admit(); return;
      }
      if (from[0] !== to[0]) throw Error('Copy files between shared projects instead of moving them');
      const original = path(await virtual(source)), destination = path(await virtual(target));
      const info = await FS.getInfoAsync(original), existing = await FS.getInfoAsync(destination); admit();
      if (!info.exists) throw Error('ENOENT: source file not found');
      if (existing.exists) throw Error('EEXIST: destination already exists');
      if (info.isDirectory) new Directory(original).move(new Directory(destination));
      else new File(original).move(new File(destination));
      admit(); buffers.delete(binding.cacheKey+':'+source); buffers.delete(binding.cacheKey+':'+target);
    }); },
    mkdir(value) { return mutate(async () => {
      if (value === MOBILE_PROJECT_DRIVE) throw Error('Project drive already exists');
      if (value.startsWith(MOBILE_PROJECT_DRIVE + '/') && driveParts(value).length === 1) {
        const name = driveParts(value)[0];
        if ((await catalog()).some(project=>project.name===name) || (await pendingProjects()).some(project=>project.name===name)) throw Error('EEXIST: project folder already exists');
        await FS.makeDirectoryAsync(path(pendingBase), {intermediates:true}); admit();
        await FS.makeDirectoryAsync(path(pendingBase+'/'+name), {intermediates:false}); admit(); return;
      }
      await FS.makeDirectoryAsync(path(await virtual(value)), {intermediates:false}); admit();
    }); },
    remove(value) { return mutate(async () => {
      if (!value.slice((value.startsWith('/synced-folders/')?'/synced-folders':MOBILE_PROJECT_DRIVE).length+1).includes('/')) {
        const name = driveParts(value)[0], pending = path(pendingBase+'/'+name), info = await FS.getInfoAsync(pending); admit();
        if (!info.exists || !info.isDirectory) throw Error('Stop synchronization in Settings to remove a shared project');
        if ((await FS.readDirectoryAsync(pending)).length) throw Error('Directory is not empty');
        admit(); await FS.deleteAsync(pending); admit(); return;
      }
      const target = path(await virtual(value)), info = await FS.getInfoAsync(target); admit();
      if (info.exists && info.isDirectory && (await FS.readDirectoryAsync(target)).length) throw Error('Directory is not empty');
      admit(); await FS.deleteAsync(target); admit(); buffers.delete(binding.cacheKey + ':' + value);
    }); },
  };
  async function promotePendingProject(value: string, groupId: string, assertCurrent: () => void = () => {}) {
    const check = () => {admit(); assertCurrent();};
    return mutate(async () => {
      check();
      const parts = driveParts(value);
      if (parts.length !== 1 || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(groupId)) throw Error('Registered project required');
      const project = (await catalog()).find(project=>project.id===groupId && project.name===parts[0] && project.enabled);
      if (!project) throw Error('Wait for this registered project to finish connecting');
      const pending = pendingBase+'/'+parts[0], pendingNative = path(pending), source = await FS.getInfoAsync(pendingNative); check();
      if (!source.exists) return;
      if (!source.isDirectory) throw Error('Pending project storage needs review');
      const requireSeedReady = async () => {
        check();
        const active = (await catalog()).find(value => value.id === groupId && value.name === parts[0] && value.enabled);
        check();
        if (!active || active.directory !== project.directory || !nativeIdentity) throw Error('Wait for this registered project to finish connecting');
        const config = path(project.directory+'/state/config.json'), configInfo = await FS.getInfoAsync(config); check();
        if (!configInfo.exists || configInfo.isDirectory || configInfo.size > 65536) throw Error('Phone project configuration needs review');
        const saved = JSON.parse(await FS.readAsStringAsync(config)); check();
        const profile = mobileStringHash('current-employee-layout-v2\0'+ref.accountNamespace+':'+ref.id);
        if (saved?.version !== 1 || saved.profile !== profile || saved.employeeId !== nativeIdentity.employeeId ||
            saved.scope?.ownerId !== ref.accountNamespace || saved.scope.employeeId !== saved.employeeId ||
            saved.scope.deviceId !== nativeIdentity.deviceId || saved.folder?.account_group_id !== groupId ||
            saved.folder.enabled !== true || saved.folder.role !== 'follow' ||
            project.directory !== '/sync/'+saved.employeeId+'/'+saved.folder.id || saved.folder.name !== project.name)
          throw Error('Phone project ownership changed');
        const receiptFile = path(project.directory+'/state/receipt.json'), receiptInfo = await FS.getInfoAsync(receiptFile); check();
        if (!receiptInfo.exists || receiptInfo.isDirectory || receiptInfo.size > 32*1024*1024) throw Error('Wait for the initial project copy before importing these files');
        const receipt = JSON.parse(await FS.readAsStringAsync(receiptFile)); check();
        const configurationHash = await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, JSON.stringify(saved.folder)); check();
        // Core removes these flags only after applying the complete initial
        // source snapshot; capture/failure receipts alone do not prove readiness.
        if (!receipt || typeof receipt !== 'object' || Array.isArray(receipt) ||
            Object.hasOwn(receipt,'initializing') || Object.hasOwn(receipt,'seeded') || Object.hasOwn(receipt,'import_local_files') ||
            typeof receipt.revision !== 'string' || !/^[a-f0-9]{64}(?:,[a-f0-9]{64})*$/.test(receipt.revision) ||
            receipt.configuration_hash !== configurationHash || typeof receipt.source_confirmed_at !== 'string' ||
            !Number.isFinite(Date.parse(receipt.source_confirmed_at)) || receipt.last_synced_at !== receipt.source_confirmed_at ||
            !receipt.files || typeof receipt.files !== 'object' || Array.isArray(receipt.files))
          throw Error('Wait for the initial project copy before importing these files');
      };
      await requireSeedReady();
      const entries: Array<{relative:string;directory:boolean;native:string;size:number}> = [];
      let total = 0;
      const collect = async (directory: string, relative: string, depth: number): Promise<void> => {
        if (depth > 32) throw Error('Project folder is too deeply nested');
        const children = await FS.readDirectoryAsync(directory); check();
        for (const encoded of children) {
          if (entries.length >= 32768) throw Error('Project import exceeds the phone file-count limit');
          const name = encoded, childRelative = relative ? relative+'/'+name : name;
          const child = path(pending+'/'+childRelative), info = await FS.getInfoAsync(child); check();
          if (!info.exists) throw Error('Pending project changed; retry its import');
          if (info.isDirectory) { entries.push({relative:childRelative,directory:true,native:child,size:0}); await collect(child,childRelative,depth+1); }
          else {
            total += info.size;
            if (!Number.isSafeInteger(total) || total > 1024*1024*1024) throw Error('Project import exceeds the phone storage budget');
            entries.push({relative:childRelative,directory:false,native:child,size:info.size});
          }
        }
      };
      await collect(pendingNative,'',0);
      // Inspect the whole import before creating anything. Native File.copy is
      // non-overwriting (FileManager.copyItem on iOS), including a concurrent creator.
      for (const entry of entries) {
        const target = path(project.source+'/'+entry.relative), info = await FS.getInfoAsync(target); check();
        if (info.exists && (info.isDirectory !== entry.directory || (!entry.directory && !await equalNativeFiles(entry.native,target,entry.size,check)))) throw Error('The shared project contains different files; your copied folder is retained');
        check();
      }
      if (await FS.getFreeDiskStorageAsync() < total*2 + 32*1024*1024) throw Error('Not enough free space to import this project safely');
      check();
      for (const entry of entries) {
        const target = path(project.source+'/'+entry.relative), info = await FS.getInfoAsync(target); check();
        if (entry.directory) {
          if (!info.exists) { await FS.makeDirectoryAsync(target,{intermediates:false}); check(); }
          else if (!info.isDirectory) throw Error('The shared project changed; your copied folder is retained');
        } else if (info.exists) {
          if (info.isDirectory || !await equalNativeFiles(entry.native,target,entry.size,check)) throw Error('The shared project changed; your copied folder is retained');
          check();
        } else {
          check(); new File(entry.native).copy(new File(target)); check();
        }
      }
      // An atomic native directory move preserves the original copied bytes for
      // recovery and switches the visible path only after the complete import.
      const archiveRoot = path('/sync/.pending-project-archive');
      await FS.makeDirectoryAsync(archiveRoot,{intermediates:true}); check();
      await requireSeedReady();
      check(); new Directory(pendingNative).move(new Directory(archiveRoot+'/'+Crypto.randomUUID())); check();
    });
  }
  /** Preserve pre-mount virtual drive contents once, without moving the original snapshot. */
  async function preserveLegacyDrive(snapshot: WorkspaceSnapshot) {
    return mutate(async () => {
      const saved = Object.entries(snapshot);
      if (saved.length > 500) throw Error('Legacy workspace exceeds the local workspace limit');
      const folders = saved.filter(([value,node]) => value.startsWith(MOBILE_PROJECT_DRIVE+'/') &&
        !value.slice(MOBILE_PROJECT_DRIVE.length+1).includes('/') && node.kind === 'directory');
      if (!folders.length) return;
      const receiptPath = path('/sync/.legacy-drive-imports.json');
      const receiptInfo = await FS.getInfoAsync(receiptPath); admit();
      const receipts = Object.create(null) as Record<string,string>;
      if (receiptInfo.exists) {
        if (receiptInfo.isDirectory || receiptInfo.size > 65536) throw Error('Legacy drive receipt needs review');
        const parsed: unknown = JSON.parse(await FS.readAsStringAsync(receiptPath)); admit();
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw Error('Legacy drive receipt needs review');
        for (const [name,digest] of Object.entries(parsed)) {
          portableName(name);
          if (typeof digest !== 'string' || !/^[0-9a-f]{64}$/.test(digest)) throw Error('Legacy drive receipt needs review');
          receipts[name] = digest;
        }
      }
      for (const [folder] of folders) {
        const name = portableName(folder.slice(MOBILE_PROJECT_DRIVE.length+1));
        const contents = saved.filter(([value]) => value === folder || value.startsWith(folder+'/')).sort(([a],[b])=>a.length-b.length||a.localeCompare(b));
        const digest = await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256,JSON.stringify(contents)); admit();
        if (receipts[name] === digest) continue;
        let total = 0;
        for (const [value,node] of contents) {
          const relative = value.slice(folder.length), target = path(pendingBase+'/'+name+relative), info = await FS.getInfoAsync(target); admit();
          if (node.kind === 'file') {
            total += node.content.length*3;
            if (node.content.length > 262144 || total > 2*1024*1024 || node.content.includes('\0')) throw Error('Legacy project exceeds the local workspace limit');
          }
          if (info.exists && (info.isDirectory !== (node.kind === 'directory') || node.kind === 'file' && (info.size > 1024*1024 || await FS.readAsStringAsync(target) !== node.content))) throw Error('Your original and copied project differ; both are retained');
          admit();
        }
        if (await FS.getFreeDiskStorageAsync() < total*2+32*1024*1024) throw Error('Not enough space to preserve the original project safely');
        admit(); await FS.makeDirectoryAsync(path(pendingBase),{intermediates:true}); admit();
        const temporaryRoot = path('/sync/.pending-imports');
        await FS.makeDirectoryAsync(temporaryRoot,{intermediates:true}); admit();
        for (const [value,node] of contents) {
          const target = path(pendingBase+'/'+name+value.slice(folder.length)), info = await FS.getInfoAsync(target); admit();
          if (info.exists) continue;
          if (node.kind === 'directory') { await FS.makeDirectoryAsync(target,{intermediates:false}); admit(); }
          else {
            const temporary = temporaryRoot+'/'+Crypto.randomUUID();
            try { await FS.writeAsStringAsync(temporary,node.content); admit(); new File(temporary).copy(new File(target)); admit(); }
            finally { await FS.deleteAsync(temporary,{idempotent:true}); }
          }
        }
        receipts[name] = digest;
        const temporary = path('/sync/.legacy-drive-'+Crypto.randomUUID());
        try { await FS.writeAsStringAsync(temporary,JSON.stringify(receipts)); admit(); await replaceFile(temporary,receiptPath); admit(); }
        finally { await FS.deleteAsync(temporary,{idempotent:true}); }
      }
    });
  }
  async function projects(teamId?: string) {
    return (await catalog()).filter(project=>!project.team||project.team===teamId).map(project=>({id:project.id,name:project.name,path:MOBILE_PROJECT_DRIVE+'/'+project.name,enabled:project.enabled}));
  }
  return { io, workspace, projects, pendingProjects, promotePendingProject, preserveLegacyDrive, cached: (value: string) => buffers.get(binding.cacheKey + ':' + value) };
}
