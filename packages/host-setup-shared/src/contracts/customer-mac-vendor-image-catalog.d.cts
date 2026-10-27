export interface CustomerMacVendorImage {
 readonly repository:string;readonly digest:string;readonly manifestBytes:number;readonly compressedBytes:number;
 /** Logical capacity, separate from the exact uncompressed source file. */
 readonly diskBytes:number;readonly diskFileBytes:number;readonly diskFormat:'raw'|'asif';
 readonly layerCount:number;readonly configLayerBytes:number;readonly minHostMajor:number;readonly osMajor:26|27;
}
export interface CustomerMacVendorImageCatalog {
 readonly kind:'aglit-customer-mac-vendor-image-catalog-v1';readonly defaultImageDigest:string;readonly images:readonly Readonly<CustomerMacVendorImage>[];
}
export function parseCustomerMacVendorImageCatalog(value:unknown):Readonly<CustomerMacVendorImageCatalog>;
export const customerMacVendorImageCatalog:Readonly<CustomerMacVendorImageCatalog>;
export const customerMacVendorImages:readonly Readonly<CustomerMacVendorImage>[];
export const customerMacVendorLegacyImage:Readonly<CustomerMacVendorImage>;
export function customerMacVendorImageForDigest(imageDigest:string):Readonly<CustomerMacVendorImage>;
export function customerMacVendorReferenceForImage(image:Readonly<CustomerMacVendorImage>):string;
