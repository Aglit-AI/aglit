/** A successful request can still belong to a transaction that later aborts. */
export class KeyStorageCommitError extends Error {
  readonly cause: unknown;

  constructor(cause: unknown) {
    super(cause instanceof Error ? cause.message : 'Key storage transaction did not commit');
    this.cause = cause;
    this.name = 'KeyStorageCommitError';
  }
}

export function commitKeyStorageTransaction(
  db: IDBDatabase,
  storeName: string,
  write: (store: IDBObjectStore) => void
): Promise<void> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(new KeyStorageCommitError(tx.error));
    tx.onerror = () => reject(new KeyStorageCommitError(tx.error));
    try {
      write(tx.objectStore(storeName));
    } catch (error) {
      tx.abort();
      reject(new KeyStorageCommitError(error));
    }
  });
}
