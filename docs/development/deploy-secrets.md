# Unattended deployment secrets

Deploy automation reads private files through `scripts/dev/deployer-secrets.cjs`.
It does not read Keychain, Windows Credential Manager, personal login sessions,
or prompt for credentials. Missing or insecure files stop the deployment.

The default directory is `~/.aglit-ai/deploy/secrets`. Set
`AGLIT_DEPLOY_SECRETS_DIR` to an absolute directory outside any Git checkout to
select another private location. Each project and secret has its own JSON file;
the payload is base64 encoded for binary fidelity, not encrypted. On macOS the
directories and files are owner-only (0700/0600). On Windows the current user owns
the objects and the ACL permits only that user. Symlinks and source locations are
rejected. Never package, sync into source, print, or commit these files.

Provision or rotate with `node scripts/dev/deployer-secrets.cjs import <name>
--file <absolute-private-input> [--project <project>]`. The input is read directly;
credential values never appear in arguments. `check <name>` reports metadata only.
Writes use a lock and atomic replacement. Existing readers retain their opened
file; publishers compare credential metadata before and after use.

Migrating an existing original device is a one-time read from that device's
existing credential store into its private files, followed by byte-for-byte
readback. Preserve the original store and accounts. Do not copy an employee's
credentials to another device or grant new authority. Subsequent deployments use
only private files, including SSH and unattended scheduler invocations.

This changes credential access, not native signing requirements or the manual
production approval gate. Native signing identities remain in their existing
platform signing services.
