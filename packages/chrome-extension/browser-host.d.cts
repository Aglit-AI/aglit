export function inspect(userData: string, chromeRoot?: string): {root: string; id: string; version: string; installed: boolean; enabled: boolean; disabled: boolean; profile?: string};
export function register(userData: string, file?: string): string;
export function nativeManifest(browser?: string): string;
