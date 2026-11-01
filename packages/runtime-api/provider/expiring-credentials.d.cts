export function createExpiringCredentialCache<T extends object>(options?: {
  now?(): number; skewMs?: number; maximum?: number;
}): {
  read(key: string, load: (previous?: Readonly<T>) => Promise<{ value: T; expiresAt: number | null }>, options?: { force?: boolean }): Promise<T>;
  invalidate(key: string): void;
  clear(): void;
};
