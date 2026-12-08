export function inspect(userData: string, chromeRoot?: string): {root: string; id: string; version: string; installed: boolean; enabled: boolean; disabled: boolean; profile?: string};
export function register(userData: string, file?: string, node?: string, channel?: 'managed' | 'store'): string;
export function nativeManifest(browser?: string): string;
export function refreshExistingRegistration(userData: string, node?: string): boolean;
export function replaceRetiredAglitRegistration(userData: string): boolean;
export function resolveMacChromeBundle(): string;
export function resolveConnection(userData: string): Promise<{
  socketPath: string; token: string; extensionId: string;
  browser: { pid: number; appId: string; appName: string };
}>;
export const browserProfileAccessErrorCode: 'BROWSER_PROFILE_ACCESS_DENIED';
