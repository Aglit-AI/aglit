export type CustomerPublicationAsset = { name: string; size: number; contentType: string };
export type CustomerReleasePublication = {
  kind: 'aglit-customer-release-publication-v1'; version: 1; platform: 'mac' | 'win';
  sourceCommit: string; versionString: string; manifestSha256: string;
  metadata: { tagName: string; releaseName: string; publishedAt: string; assetName: string;
    managedUpdateAsset: CustomerPublicationAsset; manifestName: string; assets: CustomerPublicationAsset[] };
};
export function parsePublication(value: unknown): CustomerReleasePublication;
export function createPublication(value: Omit<CustomerReleasePublication, 'kind' | 'version'>): CustomerReleasePublication;
