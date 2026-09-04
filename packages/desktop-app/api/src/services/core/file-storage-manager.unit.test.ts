/// <reference types="jest" />
/** @jest-environment node */

import fs from 'fs';
import { promises as fsPromises } from 'fs';
import os from 'node:os';
import path from 'node:path';

import { FileStorageManager } from './file-storage-manager';

const countPathReads = (spy: jest.SpyInstance, databasePath: string): number =>
  spy.mock.calls.filter(call => String(call[0]) === databasePath).length;

describe('FileStorageManager recent JSON namespace cache', () => {
  const originalUserDataPath = process.env.AGLIT_USER_DATA_PATH;
  const originalSqliteNamespaces = process.env.AGLIT_SQLITE_STORAGE_NAMESPACES;
  let userDataPath: string;

  beforeEach(async () => {
    userDataPath = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'aglit-storage-cache-'));
    process.env.AGLIT_USER_DATA_PATH = userDataPath;
    process.env.AGLIT_SQLITE_STORAGE_NAMESPACES = 'json-file-cache-harness';
  });

  afterEach(async () => {
    if (originalUserDataPath === undefined) delete process.env.AGLIT_USER_DATA_PATH;
    else process.env.AGLIT_USER_DATA_PATH = originalUserDataPath;
    if (originalSqliteNamespaces === undefined) delete process.env.AGLIT_SQLITE_STORAGE_NAMESPACES;
    else process.env.AGLIT_SQLITE_STORAGE_NAMESPACES = originalSqliteNamespaces;
    await fsPromises.rm(userDataPath, { recursive: true, force: true });
  });

  it('reuses an unchanged namespace and observes external writes via mtime', async () => {
    const databasePath = path.join(userDataPath, 'sample.json');
    await fsPromises.writeFile(databasePath, JSON.stringify({ value: 'first' }));
    const readFile = jest.spyOn(fs.promises, 'readFile');
    const storage = new FileStorageManager();

    await expect(storage.get('sample', 'value')).resolves.toBe('first');
    const readsAfterFirst = countPathReads(readFile, databasePath);
    expect(readsAfterFirst).toBeGreaterThan(0);

    await new Promise(resolve => setTimeout(resolve, 275));
    await expect(storage.get('sample', 'value')).resolves.toBe('first');
    expect(countPathReads(readFile, databasePath)).toBe(readsAfterFirst);

    await fsPromises.writeFile(databasePath, JSON.stringify({ value: 'second-value' }));
    await expect(storage.get('sample', 'value')).resolves.toBe('second-value');
    expect(countPathReads(readFile, databasePath)).toBeGreaterThan(readsAfterFirst);
    readFile.mockRestore();
    await storage.dispose();
  });

  it('invalidates the recent namespace immediately for managed writes', async () => {
    const databasePath = path.join(userDataPath, 'sample.json');
    await fsPromises.writeFile(databasePath, JSON.stringify({ value: 'first' }));
    const readFile = jest.spyOn(fs.promises, 'readFile');
    const storage = new FileStorageManager();

    await expect(storage.get('sample', 'value')).resolves.toBe('first');
    const readsAfterFirst = countPathReads(readFile, databasePath);
    await storage.put('sample', 'value', 'written');
    await expect(storage.get('sample', 'value')).resolves.toBe('written');
    expect(countPathReads(readFile, databasePath)).toBe(readsAfterFirst);
    readFile.mockRestore();
    await storage.dispose();
  });

  it('merges managed writes onto the latest on-disk namespace', async () => {
    const databasePath = path.join(userDataPath, 'sample.json');
    await fsPromises.writeFile(databasePath, JSON.stringify({ value: 'first' }));
    const storage = new FileStorageManager();

    await expect(storage.get('sample', 'value')).resolves.toBe('first');
    await fsPromises.writeFile(databasePath, JSON.stringify({ value: 'external', keep: true }));
    await storage.put('sample', 'value', 'written');

    await expect(storage.get('sample', 'keep')).resolves.toBe(true);
    await expect(storage.get('sample', 'value')).resolves.toBe('written');
    await storage.dispose();
  });

  it('does not let large JSON namespaces evict tiny hot files', async () => {
    const tinyPath = path.join(userDataPath, 'system-settings.json');
    const largePath = path.join(userDataPath, 'terminal-snapshot.json');
    await fsPromises.writeFile(tinyPath, JSON.stringify({ value: 'hot' }));
    await fsPromises.writeFile(largePath, JSON.stringify({ blob: 'x'.repeat(300 * 1024) }));
    const readFile = jest.spyOn(fs.promises, 'readFile');
    const storage = new FileStorageManager();

    await expect(storage.get('system-settings', 'value')).resolves.toBe('hot');
    const tinyReadsAfterFirst = countPathReads(readFile, tinyPath);
    await expect(storage.get('terminal-snapshot', 'blob')).resolves.toEqual('x'.repeat(300 * 1024));
    await expect(storage.get('system-settings', 'value')).resolves.toBe('hot');
    expect(countPathReads(readFile, tinyPath)).toBe(tinyReadsAfterFirst);
    readFile.mockRestore();
    await storage.dispose();
  });
});

describe('FileStorageManager SQLite namespaces', () => {
  const originalUserDataPath = process.env.AGLIT_USER_DATA_PATH;
  const originalSqliteNamespaces = process.env.AGLIT_SQLITE_STORAGE_NAMESPACES;
  let userDataPath: string;

  beforeEach(async () => {
    userDataPath = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'aglit-storage-sqlite-'));
    process.env.AGLIT_USER_DATA_PATH = userDataPath;
    delete process.env.AGLIT_SQLITE_STORAGE_NAMESPACES;
  });

  afterEach(async () => {
    if (originalUserDataPath === undefined) delete process.env.AGLIT_USER_DATA_PATH;
    else process.env.AGLIT_USER_DATA_PATH = originalUserDataPath;
    if (originalSqliteNamespaces === undefined) delete process.env.AGLIT_SQLITE_STORAGE_NAMESPACES;
    else process.env.AGLIT_SQLITE_STORAGE_NAMESPACES = originalSqliteNamespaces;
    await fsPromises.rm(userDataPath, { recursive: true, force: true });
  });

  it('migrates leftover JSON into sqlite and stops rewriting the file', async () => {
    const jsonPath = path.join(userDataPath, 'system-settings.json');
    await fsPromises.writeFile(jsonPath, JSON.stringify({ value: 'hot' }));
    const storage = new FileStorageManager();

    await expect(storage.get('system-settings', 'value')).resolves.toBe('hot');
    const mtimeAfterImport = (await fsPromises.stat(jsonPath)).mtimeMs;

    await storage.put('system-settings', 'value', 'updated');
    await expect(storage.get('system-settings', 'value')).resolves.toBe('updated');
    await expect(storage.get('oauth', 'token')).resolves.toBeNull();

    expect((await fsPromises.stat(jsonPath)).mtimeMs).toBe(mtimeAfterImport);
    expect(JSON.parse(await fsPromises.readFile(jsonPath, 'utf8'))).toEqual({ value: 'hot' });
    await expect(fsPromises.stat(path.join(userDataPath, 'storage-v2.sqlite'))).resolves.toEqual(
      expect.objectContaining({ size: expect.any(Number) })
    );
    await storage.dispose();
  });
});
