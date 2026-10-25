import { parseComputerSetupResources, type ComputerSetupResources } from './customer-computer-resources';
import {customerMacVendorImageForDigest} from './customer-mac-vendor-image-catalog.cjs';
/** Shared, versioned first-party setup contract. No renderer-supplied URL/path. */
export const computerSetupTerms = {
  windows: { version: 'windows11-26h2-hyperv-v1', documents: [
    { id: 'windows11', label: 'Microsoft Windows 11 license terms', url: 'https://www.microsoft.com/en-us/useterms' },
  ] },
  macStore: { version: 'macos-tahoe26-public-vz-v1', documents: [
    { id: 'macos', label: 'Apple macOS Tahoe license agreement', url: 'https://www.apple.com/legal/sla/docs/macOSTahoe.pdf' },
  ] },
  mac: { version: 'macos-tahoe26-tart2.32.1-v1', documents: [
    { id: 'macos', label: 'Apple macOS Tahoe license agreement', url: 'https://www.apple.com/legal/sla/docs/macOSTahoe.pdf' },
    { id: 'tart', label: 'Tart license', url: 'https://github.com/cirruslabs/tart/blob/2.32.1/LICENSE' },
  ] },
} as const;
export type ComputerSetupPlatform = keyof typeof computerSetupTerms;
export type ComputerSetupTerms = Readonly<{version:string;documents:readonly Readonly<{id:string;label:string;url:string}>[]}>;
const tahoeCurrentTartTerms={version:'macos-tahoe26-tart2.41.1-v1',documents:[
  computerSetupTerms.mac.documents[0],{id:'tart',label:'Tart license',url:'https://github.com/openai/tart/blob/2.41.1/LICENSE'},
]} as const;
const goldenGateTerms={version:'macos-goldengate27-public-vz-v1',documents:[
  {id:'macos',label:'Apple macOS Golden Gate license agreement',url:'https://www.apple.com/legal/sla/docs/macOSGoldenGate.pdf'},
]} as const;
const goldenGateTartTerms={version:'macos-goldengate27-tart2.41.1-v1',documents:[
  goldenGateTerms.documents[0],tahoeCurrentTartTerms.documents[1],
]} as const;
/** Main selects the retained record image and verified engine; renderer fields
 * cannot choose an image, substitute license URLs or accept another version. */
export function computerSetupTermsForImage(os:ComputerSetupPlatform,imageDigest:string,tartVersion?:string):ComputerSetupTerms {
  if(os==='windows')throw Error('Native Mac image terms required');
  const image=customerMacVendorImageForDigest(imageDigest);
  if(os==='macStore')return image.osMajor===27?goldenGateTerms:computerSetupTerms.macStore;
  if(tartVersion==='2.41.1')return image.osMajor===27?goldenGateTartTerms:tahoeCurrentTartTerms;
  if(tartVersion==='2.32.1'&&image.osMajor===26)return computerSetupTerms.mac;
  throw Error('Original macOS image and reviewed VM runtime terms required');
}
export type ComputerSetupInput = { accepted: true; termsVersion: string; media: 'automatic' | 'downloaded'; resources?: ComputerSetupResources };
export function parseComputerSetupInput(value: unknown, os: ComputerSetupPlatform,terms:ComputerSetupTerms=computerSetupTerms[os]): ComputerSetupInput {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('Accept the computer setup license terms first');
  const v = value as Record<string, unknown>;
  if (!['accepted,media,termsVersion', 'accepted,media,resources,termsVersion'].includes(Object.keys(v).sort().join(',')) || v.accepted !== true ||
      v.termsVersion !== terms.version || !['automatic', 'downloaded'].includes(v.media as string) ||
      (os !== 'windows' && v.media !== 'automatic')) throw Error('Current computer setup license acceptance required');
  return { accepted: true, termsVersion: v.termsVersion as string, media: v.media as ComputerSetupInput['media'], ...(Object.prototype.hasOwnProperty.call(v, 'resources') ? { resources: parseComputerSetupResources(v.resources) } : {}) };
}
export function computerSetupTermUrl(input: unknown, os: ComputerSetupPlatform,terms:ComputerSetupTerms=computerSetupTerms[os]): string {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).join(',') !== 'term') throw Error('One setup license document required');
  const document = terms.documents.find(document => document.id === (input as { term?: unknown }).term);
  if (!document) throw Error('Unknown setup license document');
  return document.url;
}

/** Official Microsoft connector metadata; downloaded bytes remain SHA-256 pinned. */
export const windowsInstallerMedia = {
  endpoint: 'https://www.microsoft.com/software-download-connector/api/',
  profile: '606624d44113', edition: '3813', language: 'English', locale: 'en-US',
  filename: 'Windows11-26H2-English-x64.iso',
  sha256: 'bd4307df32bc8af33b39ccecb1174aeb345386630f89a2b86c7a4e36b55ea650',
  minimumBytes: 1024 ** 3, maximumBytes: 16 * 1024 ** 3,
  downloadHosts: ['software.download.prss.microsoft.com', 'software-download.microsoft.com', 'download.microsoft.com'],
} as const;
