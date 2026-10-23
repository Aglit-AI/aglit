/** Native disk format only. This record never grants account or VM access. */
export const customerWindowsStorageRecord = {
  prefix: 'AGLIT-WINDOWS-LOCAL-STORAGE-V1\0',
  kind: 'aglit-windows-local-storage-v1',
  maximumDataCharacters: 384 * 1024,
} as const;
export type CustomerWindowsStorageRecord = {
  kind: typeof customerWindowsStorageRecord.kind;
  encoding: 'dpapi' | 'utf8';
  data: string;
};
export function parseCustomerWindowsStorageRecord(value: unknown): CustomerWindowsStorageRecord {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('Original Windows storage record required');
  const record = value as Record<string, unknown>;
  if (Object.keys(record).sort().join(',') !== 'data,encoding,kind' || record.kind !== customerWindowsStorageRecord.kind ||
      !['dpapi', 'utf8'].includes(record.encoding as string) || typeof record.data !== 'string' ||
      record.data.length < 1 || record.data.length > customerWindowsStorageRecord.maximumDataCharacters ||
      !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(record.data))
    throw Error('Original Windows storage record required');
  return record as CustomerWindowsStorageRecord;
}
