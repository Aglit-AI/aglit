# Deployer credentials

Deployer scripts use the current OS user's macOS Keychain or Windows Credential
Manager. They do not read Google Secret Manager or inherit a personal Google or
Wrangler session to recover deployment secrets. Real Google APIs still require valid service-account credentials. The optional
Firebase configuration refresh uses its separately provisioned
`aglit-firebase-service-account-key-<environment>` entry, with existing project
permissions, or explicit `FIREBASE_ACCESS_TOKEN` /
`FIREBASE_SERVICE_ACCOUNT_KEY_PATH` / `FIREBASE_SERVICE_ACCOUNT_KEY_JSON`
overrides. `FIREBASE_KEY_SECRET_NAME` selects its exact local entry. Missing
Firebase credentials never fall back to a Play identity or personal Google login.

The credential service is `ai.aglit.deployer-secrets.v1`. Each entry is scoped by
project and secret name; the default namespace is `peak-tide-473203-f4`. Existing
`GCP_PROJECT_ID` and secret-name settings remain namespace selectors for backwards
compatibility and make no cloud requests. Python 3 and Node are required. Set
`AGLIT_KEYCHAIN_PYTHON` to the trusted Python executable if it is not on PATH
(Windows defaults to `python`, macOS to `/usr/bin/python3`).

Provision only authorized deployer accounts, with only the credentials required
for their assigned environment and devices. Production credentials remain on the
production deployer. Provisioning an entry grants access to that OS user; a
project or device ID is a lookup scope, not an access-control boundary. Never
copy employee identity/account secrets to an unassigned host.

Import an existing owner-only private file, then check its nonsecret fingerprint:

```sh
node scripts/dev/deployer-secrets.cjs import aglit-env-development --file /private/path/development.json
node scripts/dev/deployer-secrets.cjs check aglit-env-development
```

Add `--project <namespace>` for a nondefault namespace. `import` replaces the local
entry only; `check` verifies the complete payload and prints byte count, SHA256
and timestamp, never the payload. Import time cannot establish which version is
newer: downloads preserve conflicting existing files without a prior matching
sync state or an explicit conflict decision. Use the existing selected-env commands
for worktrees needing only a few settings. The importer rejects symlinks, files
over 1 MiB, and Unix files readable by other users. Windows input files must be
protected by their existing user ACL; the importer does not change file ACLs.
Windows Credential Manager requires the provisioned user's interactive logon
session. Network-only SSH logons can return error 1312 (no credential logon
session); use the existing interactive deployer runner rather than copying keys
to a different account or adding a fallback. Verify native read/write on the actual runner before rollout. The bridge was
checked with the public Windows signing CSR in the existing Shiki interactive
session; this does not establish production credential provisioning.

The Aglit Labs Apple Passwords group is a portable manual backup, separate from
these programmatic entries. To restore a multipart backup, join its Password
fields in part order, base64-decode once into a private file, and verify the
original byte count and SHA256 from Notes before import. Importing on one Mac
does not provision other Macs or Windows. No automatic iCloud synchronization
or shared-group access is implied by this bridge.

Environment bundle entries retain their JSON format; binary keystores retain
raw bytes. Google Play uses the development/production service-account entry
`aglit-google-play-service-account-key-<environment>`. Cloudflare uses the exact
configured token name, defaulting to
`cloudflare-api-token-aglit-managed-device-orchestrator-prod`. Explicit token or
trusted operator-file overrides still take precedence. Missing, locked or corrupt
entries fail without trying an unrelated login.

Managed identity and account helpers retain exact device validation and original
host recovery rules. Their `upload`/`download` commands now write/read this local
store. Provision the exact assigned `aglit-managed-device-identity-<id>` or
`aglit-managed-device-accounts-<id>` entry before recovery. There is no IAM setup,
new access grant, cloud synchronization, or service-account key creation.

The bridge keeps values off command arguments and environment variables. It
chunks base64 into native credential records to support Windows' blob size limit,
verifies length/hash on reads, and publishes the manifest after all chunks are
written. Prior generations remain for in-flight readers; repeated rotations can
leave old credential records and require a separate deliberate cleanup. Native
Keychain access prompts must be approved only for the expected helper. This is
local OS-user protection, not an independent vault or fleet authorization system.

This migration does not delete cloud resources or revoke existing credentials.
Cloud retirement requires verifying every authorized deployer's required entries,
including separately scoped device backups, before deleting the originals.
