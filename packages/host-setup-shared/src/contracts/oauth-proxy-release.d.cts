export const oauthProxyLibraryRelease: Readonly<{
  version: string; sourceCommit: string; licenseSha256: string; windowsLicenseSha256: string; macCodePrefixSha256: string; macPublisherRequirement: string;
  executableSha256: Readonly<Record<string, string>>;
  archive: Readonly<Record<string, Readonly<{ name: string; sha256: string }>>>;
}>;
export function checkOAuthProxyExecutable(bytes: Buffer, platformArch: string): 'vendor' | 'publisher-required';
