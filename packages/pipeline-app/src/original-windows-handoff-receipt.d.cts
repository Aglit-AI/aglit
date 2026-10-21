import type {PhysicalHostPipelineOwner} from './device-pipeline-service.cjs';
import type {OriginalWindowsPipelineSnapshot} from './original-windows-pipeline-snapshot.cjs';
export type OriginalWindowsGuestBinding={deviceId:string;vmName:string;physicalHostDns:string;guestPublicKeyFingerprint:string;guestSid:string;guestHardwareId:string};
export function readInstalledOriginalWindowsHandoff(scope:{deviceId:string;guestPublicKeyFingerprint:string;physicalHostDns:string;vmName?:string}):{guestBinding:OriginalWindowsGuestBinding;owner:PhysicalHostPipelineOwner;certificateSha256:string;installedReceiptSha256:string;certificate:Record<string,unknown>;nativeSnapshot:OriginalWindowsPipelineSnapshot};
export function assertOriginalGuest(binding:OriginalWindowsGuestBinding):Record<string,unknown>;
export function originalWindowsHandoffDirectory():string;
export function installedOriginalWindowsHandoffFile():string;
