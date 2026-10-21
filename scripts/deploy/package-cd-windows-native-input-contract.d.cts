export interface WindowsPublicPublisher {
  subject: string;
  certificateThumbprint: string;
}
export interface WindowsNativeInputPin { path: string; sha256: string; }
type PackageInputs = {
  package: 'desktop-app';
  inputs: { AGLIT_CUSTOMER_FLEET_PUBLIC_KEYS: WindowsNativeInputPin };
} | {
  package: 'host-app';
  inputs: {
    AGLIT_CUSTOMER_FLEET_PUBLIC_KEYS: WindowsNativeInputPin;
    AGLIT_CUSTOMER_WINDOWS_GUEST_BASELINE_MANIFEST: WindowsNativeInputPin;
    AGLIT_CUSTOMER_WINDOWS_GUEST_ARCHIVE: WindowsNativeInputPin;
  };
};
export type WindowsNativeInput = {
  kind: 'aglit-package-cd-windows-native-input-v1';
} & PackageInputs & ({
  windowsSigningPolicy: 'signed'; publisher: WindowsPublicPublisher;
} | {
  windowsSigningPolicy: 'unsigned-build-only'; publisher?: never;
});
/** Parse public contract bytes only; no artifact, identity or signing admission. */
export function parse(raw: Buffer): WindowsNativeInput;
/** Pure shape/pin validation; does not verify a native signature. */
export function parseWindowsPublisher(value: unknown): WindowsPublicPublisher;
