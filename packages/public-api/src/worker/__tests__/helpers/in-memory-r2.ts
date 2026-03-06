type StoredObject = {
  body: ArrayBuffer;
  httpMetadata?: {
    contentType?: string;
    contentDisposition?: string;
  };
};

const cloneArrayBuffer = (buffer: ArrayBuffer): ArrayBuffer => buffer.slice(0);

export const createInMemoryR2 = () => {
  const store = new Map<string, StoredObject>();

  return {
    store,
    async get(key: string): Promise<{
      body: ReadableStream<Uint8Array>;
      size: number;
      httpMetadata?: StoredObject['httpMetadata'];
      arrayBuffer: () => Promise<ArrayBuffer>;
    } | null> {
      const entry = store.get(key);
      if (!entry) {
        return null;
      }
      const body = cloneArrayBuffer(entry.body);
      return {
        body: new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new Uint8Array(body));
            controller.close();
          },
        }),
        size: body.byteLength,
        httpMetadata: entry.httpMetadata,
        async arrayBuffer() {
          return cloneArrayBuffer(body);
        },
      };
    },
    async put(
      key: string,
      value: ArrayBuffer,
      options?: { httpMetadata?: StoredObject['httpMetadata'] }
    ): Promise<void> {
      store.set(key, {
        body: cloneArrayBuffer(value),
        httpMetadata: options?.httpMetadata,
      });
    },
    async delete(key: string): Promise<void> {
      store.delete(key);
    },
  };
};

export type InMemoryR2 = ReturnType<typeof createInMemoryR2>;
