import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import {customerMacVendorImageCatalog,customerMacVendorImageForDigest,customerMacVendorReferenceForImage} from '../../host-setup-shared/src/contracts/customer-mac-vendor-image-catalog.cjs';
export {customerMacVendorImageCatalog,customerMacVendorImages,customerMacVendorLegacyImage,customerMacVendorImageForDigest,customerMacVendorReferenceForImage,type CustomerMacVendorImage} from '../../host-setup-shared/src/contracts/customer-mac-vendor-image-catalog.cjs';

/** Reviewed public vendor source. Each installation pulls into its own private
 * Tart namespace; neither an employee VM nor an Aglit-prepared image is a source. */
export const customerMacVendorImage = customerMacVendorImageForDigest(customerMacVendorImageCatalog.defaultImageDigest);
export const customerMacVendorReference = customerMacVendorReferenceForImage(customerMacVendorImage);
export const customerVendorBootstrapGuestPath = '/usr/local/libexec/aglit-customer/customer-vendor-bootstrap';
export const customerVendorMarkerPath = '/private/var/db/aglit-customer-vendor/receipt.json';
export const customerVendorPublisher = '=anchor apple generic and certificate leaf[subject.OU] = "8DVJD3J343" and certificate leaf[subject.CN] = "Developer ID Application: Aglit AI, Inc. (8DVJD3J343)"';

export function isCustomerVendorPackage(resources: string): boolean {
  try {
    const entry = JSON.parse(fs.readFileSync(path.join(resources, 'customer-host-entry.json'), 'utf8'));
    return entry?.kind === 'aglit-customer-controller-entry-v2' && entry.setupSource === 'official-vendor-image';
  } catch { return false; }
}

export interface CustomerMacVendorProvenance {
  readonly kind: 'customer-mac-vendor-provenance-v1';
  readonly imageDigest: string;
  readonly vmId: string;
  readonly restoreId: string;
  readonly configurationSha256: string;
  readonly bootstrapReceiptSha256: string;
  readonly guestUuid: string;
}
export function parseCustomerVendorProvenance(value: unknown): Readonly<CustomerMacVendorProvenance> {
  const v = value as CustomerMacVendorProvenance;
  if (!v || typeof v !== 'object' || Array.isArray(v) ||
      Object.keys(v).sort().join(',') !== 'bootstrapReceiptSha256,configurationSha256,guestUuid,imageDigest,kind,restoreId,vmId' ||
      v.kind !== 'customer-mac-vendor-provenance-v1' ||
      !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(v.vmId) ||
      !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(v.restoreId) ||
      ![v.configurationSha256, v.bootstrapReceiptSha256].every(x => typeof x === 'string' && /^[a-f0-9]{64}$/.test(x)) ||
      typeof v.guestUuid !== 'string' || !/^[A-Fa-f0-9]{8}(?:-[A-Fa-f0-9]{4}){3}-[A-Fa-f0-9]{12}$/.test(v.guestUuid))
    throw new Error('Original vendor-image provenance required');
  customerMacVendorImageForDigest(v.imageDigest);
  return Object.freeze({ ...v });
}
export const vendorDigest = (bytes: Buffer | string): string => createHash('sha256').update(bytes).digest('hex');

/** The digest is checked independently of Tart's cache directory or requested
 * reference. The manifest closes all config/layer hashes consumed by Tart. */
export function admitCustomerVendorManifest(bytes: Buffer,imageDigest:string): void {
  const image=customerMacVendorImageForDigest(imageDigest);
  if (bytes.length !== image.manifestBytes || vendorDigest(bytes) !== image.digest)
    throw new Error('Official vendor image manifest changed');
  const v = JSON.parse(bytes.toString('utf8'));
  if (v.schemaVersion !== 2 || v.mediaType !== 'application/vnd.oci.image.manifest.v1+json' ||
      !Array.isArray(v.layers) || v.layers.length !== image.layerCount ||
      v.layers.some((x: {digest?: unknown;size?: unknown}) => typeof x.digest !== 'string' ||
        !/^sha256:[a-f0-9]{64}$/.test(x.digest) || !Number.isSafeInteger(x.size) || (x.size as number) < 1) ||
      v.layers.reduce((n: number, x: {size: number}) => n + x.size, 0) !== image.compressedBytes)
    throw new Error('Official vendor image layer manifest invalid');
}
