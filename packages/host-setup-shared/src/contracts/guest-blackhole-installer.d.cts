export interface GuestBlackHoleReceipt {
  state: 'installed' | 'awaiting-administrator';
  version: string;
  installedByBootstrap: boolean;
  restartRequired: boolean;
}
export const blackHoleRelease: Readonly<{ version: string; url: string; sha256: string }>;
export function blackHoleGuestInstallCommand(mode: 'automatic' | 'interactive'): string;
