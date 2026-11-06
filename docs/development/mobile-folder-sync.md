# Files synchronized onto a phone

In the native mobile app, connect to an owned computer, open Agent Settings →
Synced folders, and choose **Sync to this phone** for an enabled folder. The
phone keeps a writable local copy under its default local employee’s Files →
Synced folders. Text files can be edited using the existing file tools/editor;
binary files are retained byte-for-byte, with text-editor limits kept separate
from synchronization limits. Copies remain accessible offline.

Transfers run while the app’s authenticated remote view is active and connected
to that verified computer. Saved subscriptions resume on normal launches and
foreground return. OS suspension pauses progress; this does not promise
continuous iOS/Android background execution. Switching remote computers services
only subscriptions for the current verified connection. The phone is an outbound
replica, not a newly enrolled original computer or an incoming remote endpoint.
It does not advertise a new device identity to other peers.

Pause/resume and stop on this phone affect its subscription only. Stopping
retains local files, document history, blocks and recovery copies. Existing
computer-wide controls continue to manage the account group. For conflicts,
edit the intended version in the phone’s Files view and choose **Resolve using
this phone’s files** explicitly. Source exclusion and permission rules remain
in force.

## Shared engine and native boundary

The browser build uses the existing FolderSyncCore and FolderDocument, including
Automerge 3.5.0, bounded metadata/block exchanges, SHA-256 checks, exclusions,
initial catch-up, recovery and racing-writer protection. Browser adapters provide
POSIX virtual paths, byte encoding, hashing, compression and asynchronous native
disk operations. The browser only dials the current verified viewer connection;
replicated membership never grants authority to dial another device. The existing
typed RuntimeAPI sends exchanges through the signed/encrypted remote channel and
the destination’s original-owner admission. No HTTP routes, cloud resources,
public listeners or account enrollment exceptions are added.

The native computer registry issues the storage capability. A webpage cannot
choose its account, computer or native root. Each computer has a private
folder-sync directory; state, blocks and recovery are separate from the files
exposed through Files. Existing computer deletion removes this owned directory.
Account/document replacement revokes the captured capability and stops transfers.

MobileComputerExecutionModule exposes a same-directory, regular-file POSIX
replacement on iOS and Android, confined to the app-owned sync directories.
It flushes the completed temporary file before rename. The adapter does not use
Expo’s delete-then-move replacement for synchronized state or materialized files.
This native method requires an updated app binary; older shells do not advertise
phone-sync storage. No rebuild is needed for subsequent JS-only adjustments.

Desktop and app Vite configurations generate the ignored lazy module before import scanning and regenerate it when the shared engine/adapters change. To generate it independently:

```sh
node scripts/mobile/build-folder-sync-browser.cjs
```

The generated JavaScript stays under the existing ignored runtime-ui/src/generated directory and is not a source artifact. An authored virtual-module declaration keeps clean-checkout type checks independent of generated output. The web Pipeline includes the two shared engine inputs; native Desktop source scopes include the browser build helpers. For an isolated candidate in a shared dirty checkout, --core-ref accepts a full immutable base commit for the core while retaining this task’s document/adapters.

The generated module includes Automerge’s WASM; it is bundled locally and loaded
only for mobile synchronization. It never downloads an engine or executable.

## Verification boundaries

On Agle, a disposable disk-backed exercise between the native engine and its
browser-adapted replica verified initial text/binary transfer with matching
SHA-256 hashes, phone-to-desktop editing, restart from saved state, deletion,
concurrent-version retention, explicit phone-side resolution and pause retaining
files. Environment files stayed excluded. This is engine/adapter evidence;
it does not establish native phone UI, OS suspension, remote tunnel or released
app acceptance. Those require the updated native app on an authorized device.
