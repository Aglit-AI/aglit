/// <reference types="jest" />
/** @jest-environment node */

import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { FileStorageManager } from './file-storage-manager';

describe('FileStorageManager recent JSON namespace cache', () => {
  const originalUserDataPath = process.env.AGLIT_USER_DATA_PATH;
  let userDataPath: string;

  beforeEach(async () => {
    userDataPath = await fs.mkdtemp(path.join(os.tmpdir(), 'aglit-storage-cache-'));
    process.env.AGLIT_USER_DATA_PATH = userDataPath;
  });

  afterEach(async () => {
    if (originalUserDataPath === undefined) delete process.env.AGLIT_USER_DATA_PATH;
    else process.env.AGLIT_USER_DATA_PATH = originalUserDataPath;
    await fs.rm(userDataPath, { recursive: true, force: true });
  });

  it('reuses a bounded recent read and observes external changes after the TTL', async () => {
    const databasePath = path.join(userDataPath, 'sample.json');
    await fs.writeFile(databasePath, JSON.stringify({ value: 'first' }));
    const storage = new FileStorageManager();

    await expect(storage.get('sample', 'value')).resolves.toBe('first');
    await fs.writeFile(databasePath, JSON.stringify({ value: 'second' }));
    await expect(storage.get('sample', 'value')).resolves.toBe('first');

    await new Promise(resolve => setTimeout(resolve, 275));
    await expect(storage.get('sample', 'value')).resolves.toBe('second');
    await storage.dispose();
  });

  it('invalidates the recent namespace immediately for managed writes', async () => {
    const databasePath = path.join(userDataPath, 'sample.json');
    await fs.writeFile(databasePath, JSON.stringify({ value: 'first' }));
    const storage = new FileStorageManager();

    await expect(storage.get('sample', 'value')).resolves.toBe('first');
    await storage.put('sample', 'value', 'written');
    await expect(storage.get('sample', 'value')).resolves.toBe('written');
    await storage.dispose();
  });
});
