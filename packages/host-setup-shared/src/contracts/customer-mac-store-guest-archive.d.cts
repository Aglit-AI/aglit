export type GuestBootstrapFile = Readonly<{ bytes: number; sha256: string }>;
export type GuestBootstrapArchive = Readonly<{ archiveBytes: number; archiveSha256: string }>;
export function createMacStoreGuestArchive(bytes: Buffer, expected: GuestBootstrapFile): Buffer;
export function verifyMacStoreGuestArchive(archive: Buffer, expected: GuestBootstrapFile): GuestBootstrapArchive;
export function guestBootstrapCommand(value: GuestBootstrapFile & GuestBootstrapArchive): Readonly<{ name: '/usr/bin/sudo'; args: readonly string[] }>;
