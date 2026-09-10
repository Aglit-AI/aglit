import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

type StoredDatabase = Map<string, any>;

export class InMemoryStorageManager {
  private databases = new Map<string, StoredDatabase>();
  private childMap = new Map<string, Set<string>>();
  private readonly fileRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-test-storage-'));

  get userDataPath(): string {
    return this.fileRoot;
  }

  getFullFilePath(segments: string[], options: { ensureParent?: boolean } = {}): string {
    const fullPath = path.join(this.fileRoot, ...segments);
    if (options.ensureParent !== false) {
      fs.mkdirSync(path.dirname(fullPath), { recursive: true });
    }
    return fullPath;
  }

  private ensureDatabase(database: string): StoredDatabase {
    let store = this.databases.get(database);
    if (!store) {
      store = new Map<string, any>();
      this.databases.set(database, store);
    }
    return store;
  }

  private registerChild(database: string) {
    const segments = database.split('/');
    if (segments.length <= 1) {
      return;
    }

    const parent = segments.slice(0, -1).join('/');
    const child = segments[segments.length - 1];

    const children = this.childMap.get(parent) ?? new Set<string>();
    children.add(child);
    this.childMap.set(parent, children);
  }

  private cleanupChild(database: string) {
    const segments = database.split('/');
    if (segments.length <= 1) {
      return;
    }

    const parent = segments.slice(0, -1).join('/');
    const child = segments[segments.length - 1];
    const parentChildren = this.childMap.get(parent);

    if (!parentChildren) {
      return;
    }

    const childDatabase = this.databases.get(database);
    if (childDatabase && childDatabase.size > 0) {
      return;
    }

    parentChildren.delete(child);
    if (parentChildren.size === 0) {
      this.childMap.delete(parent);
    }
  }

  async get<T>(database: string, key: string): Promise<T | null> {
    const store = this.databases.get(database);
    if (!store) {
      return null;
    }
    return (store.get(key) as T) ?? null;
  }

  async put<T>(database: string, key: string, value: T): Promise<void> {
    const store = this.ensureDatabase(database);
    store.set(key, value);
    this.registerChild(database);
  }

  async delete(database: string, key: string): Promise<void> {
    const store = this.databases.get(database);
    if (!store) {
      return;
    }
    store.delete(key);
    if (store.size === 0) {
      this.databases.delete(database);
      this.cleanupChild(database);
    }
  }

  async list(database: string): Promise<string[]> {
    const store = this.databases.get(database);
    const directKeys = store ? Array.from(store.keys()) : [];
    const childEntries = this.childMap.get(database);
    if (!childEntries) {
      return directKeys;
    }
    return Array.from(new Set([...directKeys, ...childEntries.values()]));
  }

  clear(): void {
    this.databases.clear();
    this.childMap.clear();
  }
}
