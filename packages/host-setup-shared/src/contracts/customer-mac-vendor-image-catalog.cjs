'use strict';
// Reviewed source only. Registry tags, renderer inputs and stored paths cannot
// add an admitted image or change the default for an existing allocation.
const source=require('./customer-mac-vendor-image-catalog.json');
const denied=()=>Error('Reviewed customer Mac image required');
function parseCustomerMacVendorImageCatalog(value){
 if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).sort().join(',')!=='defaultImageDigest,images,kind'||value.kind!=='aglit-customer-mac-vendor-image-catalog-v1'||!Array.isArray(value.images)||value.images.length<1||value.images.length>8)throw denied();
 const images=value.images.map(image=>{
  if(!image||typeof image!=='object'||Array.isArray(image)||Object.keys(image).sort().join(',')!=='compressedBytes,configLayerBytes,digest,diskBytes,diskFileBytes,diskFormat,layerCount,manifestBytes,minHostMajor,osMajor,repository'||typeof image.repository!=='string'||!/^ghcr\.io\/cirruslabs\/macos-(tahoe|golden-gate)-base$/.test(image.repository)||typeof image.digest!=='string'||!/^[a-f0-9]{64}$/.test(image.digest)||!['raw','asif'].includes(image.diskFormat)||![14,26].includes(image.minHostMajor)||![26,27].includes(image.osMajor))throw denied();
  for(const key of ['compressedBytes','configLayerBytes','diskBytes','diskFileBytes','layerCount','manifestBytes'])if(!Number.isSafeInteger(image[key])||image[key]<1)throw denied();
  if(image.manifestBytes>65536||image.configLayerBytes>16384||image.layerCount<3||image.layerCount>512||image.compressedBytes>137438953472||image.diskBytes>1099511627776||image.diskFileBytes>image.diskBytes||image.diskFormat==='raw'&&image.diskFileBytes!==image.diskBytes||image.diskFormat==='asif'&&image.minHostMajor<26)throw denied();
  return Object.freeze({...image});
 });
 if(new Set(images.map(image=>image.digest)).size!==images.length||!images.some(image=>image.digest===value.defaultImageDigest))throw denied();
 return Object.freeze({kind:value.kind,defaultImageDigest:value.defaultImageDigest,images:Object.freeze(images)});
}
const customerMacVendorImageCatalog=parseCustomerMacVendorImageCatalog(source);
const customerMacVendorImages=customerMacVendorImageCatalog.images;
function customerMacVendorImageForDigest(imageDigest){
 const image=customerMacVendorImages.find(image=>image.digest===imageDigest);if(!image)throw denied();return image;
}
function customerMacVendorReferenceForImage(image){
 if(!customerMacVendorImages.includes(image))throw denied();return `${image.repository}@sha256:${image.digest}`;
}
// Old record/configuration versions had exactly this source, independent of
// the default chosen for a new VM by a later app version.
const customerMacVendorLegacyImage=customerMacVendorImageForDigest('4aaa751fa7538902d73c767f27a066fc87e83f183069da4e4b5022863abd4c77');
module.exports={parseCustomerMacVendorImageCatalog,customerMacVendorImageCatalog,customerMacVendorImages,customerMacVendorLegacyImage,customerMacVendorImageForDigest,customerMacVendorReferenceForImage};
