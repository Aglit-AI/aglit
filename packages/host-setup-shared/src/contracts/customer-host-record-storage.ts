/** Shared record capability; implementations retain their own native authorization. */
export interface FileStorageManager {
  get<T>(database: string, key: string): Promise<T | null>;
  put<T>(database: string, key: string, value: T): Promise<void>;
}
