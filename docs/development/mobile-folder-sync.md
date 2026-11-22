# Shared project files on a phone

The native Files app opens registered projects on their original Mac over SMB 3.1.1.
Files lists projects under the mobile project drive by name. Duplicate names
within a catalog use the registered group ID. Opening a file requires the original source to be online.
The native editor reads and writes UTF-8 text up to 256 KiB. The mounted
JavaScript shell adapter accepts binary files up to 16 MiB. The source enforces
project exclusions on every operation.

The phone uses its signed-in owner session to enroll a device-specific RSA key
after the owner confirms the first project connection. iOS holds the private key
in Keychain and Android uses Android Keystore. A project request proves ownership
of that key and binds the group, source, expiry and current remote session.
The source checks enrollment and team membership before returning an ephemeral
SMB credential over the sealed session. A signed WebSocket carries the encrypted
SMB stream. Closing the operation releases the share.

The Files interface and the in-app JavaScript shell can address this drive.
Native executable working directories require a filesystem visible to the OS.
Previous offline copies remain in their original app storage.

## Registered Dev device acceptance

Prepare the private Dev variant with
`packages/mobile-app/scripts/prepare-development-client.cjs --domain-root dev.aglit.ai --registration <admitted-registration-file>`.
The bundle identifier alone does not select the private Dev environment. The
producer's legacy defaults intentionally retain the existing account environment.
Check the signed app's admitted registration marker, canonical Firebase plist
content, and callback roles against the official preparation receipt. Xcode may
convert plist serialization, so byte differences alone do not prove a mismatch.
Verify the actual native account origin after launch before qualifying project
access. Retain separate JavaScript, compiled native, and environment provenance.
A successful archive or an intact bundle is not physical sync or memory-generation
acceptance; record those observed outcomes separately.
