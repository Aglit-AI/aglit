export interface WindowsPublicPublisher {
  subject: string;
  certificateThumbprint: string;
}
export interface WindowsArtifactSigning {
  endpoint: string;
  accountName: string;
  certificateProfileName: string;
  publisherSubject?: string;
  credentialTarget?: string;
}
export interface WindowsNativeInputPin { path: string; sha256: string; }
type PackageInputs = {
  package: 'desktop-app';
  inputs: Record<string, never>;
} | {
  package: 'host-app';
  inputs: {
    AGLIT_CUSTOMER_WINDOWS_GUEST_BASELINE_MANIFEST: WindowsNativeInputPin;
    AGLIT_CUSTOMER_WINDOWS_GUEST_ARCHIVE: WindowsNativeInputPin;
  };
};
export type WindowsNativeInput = {
  kind: 'aglit-package-cd-windows-native-input-v1';
} & PackageInputs & ({
  windowsSigningPolicy: 'signed'; publisher: WindowsPublicPublisher; artifactSigning?: never;
} | {
  windowsSigningPolicy: 'signed'; artifactSigning: WindowsArtifactSigning; publisher?: never;
} | {
  windowsSigningPolicy: 'unsigned-build-only'; publisher?: never; artifactSigning?: never;
});
/** Parse public contract bytes only; no artifact, identity or signing admission. */
export function parse(raw: Buffer): WindowsNativeInput;
/** Pure shape/pin validation; does not verify a native signature. */
export function parseWindowsPublisher(value: unknown): WindowsPublicPublisher;
/** Pure shape validation of the non-secret Artifact Signing selection (Desktop only). */
export function parseArtifactSigning(value: unknown, packageName: string): Readonly<Required<Omit<WindowsArtifactSigning, 'publisherSubject'>> & {publisherSubject?: string}>;
