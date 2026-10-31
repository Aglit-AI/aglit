# Managed account and identity secrets

Squad development account: `allen@aglit.ai`. Preserve Allen's
existing sessions. Google login credentials, device identity keys and deployment
credentials serve different purposes and must remain separate.

Use `scripts/deploy/managed-device-account-secrets.mjs` for the exact assigned
device's account payload and `managed-device-identity-secrets.mjs` for identity
recovery. Never output payloads, keys or passwords. Review local account selection
and upload the corrected scoped payload before deployment can restore an obsolete
backup version. Preserve unrelated accounts and browser/CLI sessions.

These helpers use the current deployer's OS credential store, service
`ai.aglit.deployer-secrets.v1`, scoped to the exact project and secret name.
See [provisioning instructions](../../../scripts/deploy/deployer-keychain.md).
Provision only the assigned device entries on authorized deployer accounts.
Missing or locked credentials must fail without falling back to personal Google
login, changing IAM or copying another employee's identity.

## SecurityAgent during app updates

For an authorized interactive SSH password prompt, verify that the local tool
input and the remote prompt both use a real terminal and that `ECHO` and `ECHONL`
are disabled before entering the credential. Invoke a reviewed public wrapper
from a file or with `-c`; a Python here-document replaces stdin with a pipe and
cannot establish terminal echo safety. Stop before entering any credential if
either terminal assertion fails. Keep the credential in masked ephemeral input
only, never in arguments, environment variables, wrapper files or receipts.
An authenticated transfer still requires byte and destination admission.

When macOS SecurityAgent asks to unlock the `login` keychain during an authorized
app update, inspect the exact dialog and confirm its requesting helper and
keychain item match the update. Enter the configured password for that VM's
runtime user in the password field, then choose **Allow** for that operation.
Use the VM password, not the physical host password or Google account password;
never put it in a shell command, task evidence or chat reply.

Use the supported scoped desktop controls and preserve the user's foreground
application. If the control cannot target the dialog safely, request the user to
complete that exact dialog. Do not reset the keychain, alter access controls or
grant unrelated requests. Afterward rerun the failed scoped operation and verify
its result; dismissing a prompt does not prove recovery. Record the observed
dialog and operation result in the app-update task so compliance is inspectable.

The OS credential reader has a bounded one-minute native operation deadline.
Inspect the exact Keychain prompt and pending command before repeating any
input. Closing an expired prompt does not establish successful credential
access; rerun the exact scoped check afterward. Credential-consuming deployer jobs must run in the provisioned user's existing
GUI session. macOS direct SSH can return interaction-not-allowed (-25308) even
after GUI provisioning; Windows network-only SSH can lack a Credential Manager
logon session (1312). Verify the actual runner, keep the original user/host, and
preserve Keychain ACLs. A successful GUI import does not establish SSH access.

The existing device assignment is authoritative. A secret name is a lookup key,
not an access grant. Missing entries require authorized provisioning of that exact
device's backup on its assigned deployer. Never copy personal refresh tokens.

Verify the exact scoped secret operation, the runtime development-account lookup
and a real authenticated development operation. Record results and blockers in
the task rather than embedding temporary status in this skill.

Managed signing preparation unlocks the existing signing and login keychains in
the runtime user's GUI session before invoking codesign. The credential travels
through stdin and an owner-only FIFO to the bounded macOS security prompt; it
must not appear in process arguments, logs or saved files. A successful SSH
unlock alone does not establish GUI-session unlock. Preserve existing key-item
ACLs and partition lists, and verify the subsequent signing operation before
reporting recovery. The temporary GUI unlock job must be removed afterward.

## Notarization profile diagnosis

## Unattended iOS distribution signing

Agle's October 22 restored distribution key trusted only the one-off identity
importer and its code-hash partition. Unlocking the login keychain did not allow
`codesign` to use that key. Do not retry passwords or broaden the login key's ACL.
For an authorized signing repair, run `node scripts/deploy/ios-signing-keychain.cjs
--prepare --output-dir <existing Pipeline directory>` with the selected Xcode.
It imports the same provisioned distribution identity into a dedicated deployment
keychain, limits signing access to `/usr/bin/codesign`, and preserves the login
keychain and search list. Its unlock credential is derived in memory from the
existing provisioned PKCS#12 credential and passed to native code through stdin.
The mobile deploy script selects this keychain automatically once prepared.
Verify a fresh-process sign after locking/unlocking the dedicated keychain, then
the actual App Store export. Never put signing passwords in argv, logs or files.

## Notarization profile diagnosis

A missing `APPLE_NOTARY_PROFILE` setting does not prove the existing Keychain
profile is absent. Inspect notarization item attributes without requesting secret
data: the observed notarytool record uses service `appSpecificPassword`, label
`com.apple.gke.notary.tool`, and an account identifier beginning with
`com.apple.gke.notary.tool.saved-creds.`. Print only the public profile identifier;
never dump password data or unrelated account metadata.

Check the actual builder context. An SSH `notarytool history` call reported
`keychainLocked` while a bounded read-only check in the runtime user's existing
GUI LaunchAgent session succeeded for the same profile. That case needed only
the public `APPLE_NOTARY_PROFILE` setting on the existing build service; no
keychain reset, credential replacement or ACL change. Preserve the service's
other settings, restart it only when authorized and idle, remove the temporary
check job, and verify the subsequent real notarization operation. A successful
history lookup establishes profile access, not app notarization or deployment.

## Binary signing-key backups

Before source deletion, follow the binary integrity checks in
[deployer credential provisioning](../../../scripts/deploy/deployer-keychain.md#binary-backup-integrity-before-cloud-deletion).
Plain `gcloud secrets versions access` stdout corrupts arbitrary binary bytes
through UTF-8 conversion, even when captured as a Buffer. Use `--out-file` or
verified API base64, and open the actual keystore with the existing password and
match its private key to its certificate. Matching hashes of multiple copies
alone do not prove the original was exported intact. Recover the same key from
an authorized original; do not rotate an app's upload key to mask a bad backup.
