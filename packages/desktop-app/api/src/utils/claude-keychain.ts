// Claude Code manages its own credentials. The desktop runtime must not query
// macOS Keychain from its request path: `security` can wait indefinitely for an
// interactive prompt and block the Electron main thread and every API route.
export type ClaudeKeychainMatch = {
  serviceName: string;
  credentialsJson: string;
};

export const getClaudeCredentialServiceCandidates = (_configDir?: string): string[] => [];

export const findClaudeCredentialsInKeychain = (_options?: {
  username?: string;
  configDir?: string;
}): ClaudeKeychainMatch | null => null;

export const listClaudeCredentialHashedServiceNames = (): string[] => [];
