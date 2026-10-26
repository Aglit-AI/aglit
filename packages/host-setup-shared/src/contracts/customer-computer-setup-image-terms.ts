import {customerMacVendorImageForDigest} from './customer-mac-vendor-image-catalog.cjs';
import {computerSetupTerms,type ComputerSetupPlatform,type ComputerSetupTerms} from './customer-computer-setup';

// Main-only image selection; keep the native catalog out of the browser closure.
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
