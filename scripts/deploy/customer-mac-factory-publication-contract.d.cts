export type CustomerMacFactoryPublication = Readonly<{
  kind: 'aglit-customer-mac-factory-publication-v1';
  archiveSha256: string;
  archiveBytes: number;
  catalogSha256: string;
  checkpointSha256: string;
  partBytes: number;
  parts: readonly Readonly<{ sha256: string; bytes: number }>[];
}>;
export const PART_BYTES: number;
export function parsePublication(value: unknown, archiveSha256: string): CustomerMacFactoryPublication;
export function publicationPrefix(archiveSha256: string): string;
export function partKey(archiveSha256: string, index: number): string;
export const FACTORY_REPO: 'Aglit-AI/host-app-release';
export function factoryTag(archiveSha256: string): string;
export function factoryAssetName(archiveSha256: string, index?: number): string;
export function factoryAssetUrl(archiveSha256: string, index?: number): string;
