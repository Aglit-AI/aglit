# Project drive on a phone

Registered account projects sync to the phone by default. Open the phone’s own
computer to select a project or find its files under `/home/mobile/aglit-ai/<name>`.
The drive uses flat project names; engine state, blocks, and recovery files remain
private. The project picker selects the first enabled project when the UI has no
saved choice. Each UI remembers its own choice by stable project identity, so a
shared rename updates its path without synchronizing the selected project itself.

A computer created before account sign-in can remain device-local. The native
sign-in flow records which original computer the user intends to link. When
already signed in, explicitly selecting that original computer links it to the
verified native account. This preserves the original computer ID, files, chats,
and provider home. The claim is immutable to another account or issuer. Other
guest computers are not claimed automatically, and linking project sync does not
enable memory sharing.

Phone projects use the existing verified desktop sync service. `p1_system`
`initialize_project` accepts a name for a folder in the original desktop’s
`~/aglit-ai` drive; the phone then follows that shared project. An explicit local
folder import keeps its original files and refuses to overwrite a nonempty shared
folder. `rename_project` resolves the owning desktop from verified inventory and
preserves the shared project ID. These operations require an available verified
desktop; they do not enroll the phone as a new incoming remote endpoint.

The phone’s Files and fallback Terminal share the actual project drive. Copying
or creating a top-level folder there keeps a durable local staging folder while
offline and registers it on the next authorized foreground connection. Pending
folders appear in Files immediately; the project picker lists confirmed shared
projects. Promotion copies files exclusively, checks existing bytes, and keeps
the original staging directory in private recovery storage. Account changes stop
promotion. Shell reads and copies support binary files up to 16 MiB per file and
64 MiB per command; the text editor retains its separate size limit. Registered
project roots are renamed through `rename_project` so their identity is preserved.

Saved copies remain readable offline. Transfers resume on ordinary launches and
foreground return while the account and source connection remain authorized. OS
suspension pauses progress; continuous iOS/Android background execution is not
promised. Discovery rotates across the bounded roster so offline peers cannot
permanently hide an online source. Personal projects remain available when the
picker also requests a team catalog.

Settings can pause or resume an existing phone copy. Stopping a subscription
retains local files, document history, blocks, and recovery copies. Existing
computer-wide controls manage the account group. Conflict resolution using the
phone’s files remains an explicit operation. Source exclusions and permissions
remain in force.

## Engine and native boundary

The browser build uses FolderSyncCore and FolderDocument, including Automerge,
bounded metadata/block exchanges, SHA-256 checks, exclusions, initial catch-up,
recovery, and racing-writer protection. Native project adapters use current
account ownership, roster membership, and signed/encrypted verified sessions.
No page-provided native root, account identity, credentials, or peer enrollment
claim grants access. Account or document replacement revokes captured capabilities.

The native computer registry issues storage access. A phone computer’s private
sync directory separates engine state from the flat files exposed through Files.
An admitted legacy computer keeps a private alias to its original physical storage;
it does not copy a live database or change the original provider namespace.

MobileComputerExecutionModule supplies a same-directory, regular-file replacement
on iOS and Android, confined to app-owned sync directories. It flushes the completed
temporary file before rename. It does not delete the destination before replacing
it. An updated native binary is required for this storage capability.

Vite generates the ignored lazy engine module before import scanning and rebuilds
it when shared engine inputs change. The standalone generator is:

```sh
node scripts/mobile/build-folder-sync-browser.cjs
```

Generated JavaScript and Automerge WASM are bundled locally. The phone never
downloads an engine or executable. Engine/adapter qualification and actual native
phone acceptance are separate evidence; PR validation records identify the tested
binary, bundled JavaScript, original device, and verified transfers.

## Registered Dev device acceptance

Prepare the private Dev variant with
`packages/mobile-app/scripts/prepare-development-client.cjs --domain-root dev.aglit.ai --registration <admitted-registration-file>`.
The bundle identifier alone does not select the private Dev environment. The
producer's legacy defaults intentionally retain the existing account environment.
Check the signed app's admitted registration marker, canonical Firebase plist
content, and callback roles against the official preparation receipt. Xcode may
convert plist serialization, so byte differences alone do not prove a mismatch.
Verify the actual native account origin after launch before qualifying project
sync. Retain separate JavaScript, compiled native, and environment provenance.
A successful archive or an intact bundle is not physical sync or memory-generation
acceptance; record those observed outcomes separately.
