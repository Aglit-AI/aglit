type StoredValue = {
  value: string | ArrayBuffer;
  metadata?: Record<string, unknown>;
};

const cloneArrayBuffer = (buffer: ArrayBuffer): ArrayBuffer => {
  const clone = buffer.slice(0);
  return clone;
};

const stringFromValue = (value: string | ArrayBuffer): string =>
  typeof value === 'string' ? value : Buffer.from(value).toString('utf-8');

const arrayBufferFromValue = (value: string | ArrayBuffer): ArrayBuffer =>
  typeof value === 'string'
    ? Uint8Array.from(Buffer.from(value, 'utf-8')).buffer
    : cloneArrayBuffer(value);

export const createInMemoryKV = () => {
  const store = new Map<string, StoredValue>();

  return {
    store,
    async get(key: string, type?: 'text' | 'json' | 'arrayBuffer'): Promise<any | null> {
      const entry = store.get(key);
      if (!entry) {
        return null;
      }
      if (type === 'arrayBuffer') {
        return arrayBufferFromValue(entry.value);
      }
      if (type === 'json') {
        return JSON.parse(stringFromValue(entry.value));
      }
      return stringFromValue(entry.value);
    },
    async getWithMetadata<T = unknown>(
      key: string,
      type?: 'text' | 'arrayBuffer'
    ): Promise<{ value: any; metadata: T | null } | null> {
      const entry = store.get(key);
      if (!entry) {
        return null;
      }
      const value =
        type === 'arrayBuffer' ? arrayBufferFromValue(entry.value) : stringFromValue(entry.value);
      return {
        value,
        metadata: (entry.metadata as T | undefined) ?? null,
      };
    },
    async put(
      key: string,
      value: string | ArrayBuffer,
      options?: { metadata?: Record<string, unknown> }
    ): Promise<void> {
      store.set(key, {
        value: value instanceof ArrayBuffer ? cloneArrayBuffer(value) : value,
        metadata: options?.metadata,
      });
    },
    async delete(key: string): Promise<void> {
      store.delete(key);
    },
    async list({
      prefix,
      limit,
    }: { prefix?: string; limit?: number } = {}): Promise<{ keys: Array<{ name: string }> }> {
      const keys = Array.from(store.keys()).filter(key =>
        prefix ? key.startsWith(prefix) : true
      );
      const sliced = typeof limit === 'number' ? keys.slice(0, limit) : keys;
      return { keys: sliced.map(name => ({ name })) };
    },
    clear(): void {
      store.clear();
    },
  };
};

export type InMemoryKV = ReturnType<typeof createInMemoryKV>;
