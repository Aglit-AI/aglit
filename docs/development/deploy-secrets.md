# Unattended deployment secrets

Deploy automation reads local credentials through `scripts/dev/deployer-secrets.cjs`.
The loader supports private files and enrolled runner bindings to encrypted
bundles. Jobs can run unattended under the configured OS account.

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

Import from the original credential store once and verify byte-for-byte
readback. Preserve the original store and accounts. Keep personal and
device-bound credentials scoped to their original devices.

This changes credential access, not native signing requirements or the manual
production approval gate. Native signing identities remain in their existing
platform signing services.

## Credentials in Aglit Drive

For the default deploy project, commands first use explicit operator overrides
where supported, then the normal bound bundle, the private deploy store, and the runner’s Staging Drive binding, in that order. When the named
credential is absent, the shared loader checks the local Aglit Drive folder
`~/aglit-ai-staging/Staging Deploy Credentials/`. A custom `AGLIT_DEPLOY_SECRETS_DIR`
keeps lookups within that configured store and its bindings.

| Credential | Filename in Staging Deploy Credentials |
| --- | --- |
| Chrome Web Store | `aglit-chrome-webstore-service-account.json` |
| npm | `npm-publish-token.txt` |
| Production Cloudflare | `cloudflare-api-token-aglit-managed-device-orchestrator-prod.txt` |
| Google Play | `aglit-google-play-service-account-key-<development or production>.json` |
| Apple signing | Existing `aglit-ios-distribution-signing-<team>`, `aglit-desktop-developer-id-signing-<team>`, or `aglit-mac-store-installer-signing-<team>` name plus `.json` |
| App Store Connect | `aglit-app-store-connect-api-key-<staging or production>.json` |
| Android signing | `aglit-android-release-signing-<development, staging, or production>.json` |
| Apple notarization | `aglit-desktop-notarization.json` or `aglit-apple-notary-<profile>.json` |

For a Staging bundle alongside another deploy store, enroll and bind using
`AGLIT_DEPLOY_SECRETS_DIR="$HOME/.aglit-ai/deploy/staging-drive-reader"` on the runner.
Normal deploy commands discover this binding automatically.

Other named deploy credentials use the same exact secret name with a single
`.json`, `.txt`, or `.bin` suffix. For a non-default deploy project, put its files
in the subdirectory named for that project.

JSON files contain the existing provider or signing record. Token files contain
the token bytes without a trailing newline. The loader reads these files in
place. Imports still write to the private store.

## Move a deploy to another device

Sync a dedicated Aglit Drive project containing versioned encrypted
`*.bundle.json` files. Use the canonical team ID returned by the authenticated
`GET /api/team/access` for that team and the origin of that API deployment.
Obtain both values from the intended team during setup. The private deploy store
pins the origin and team ID. Both are covered by the bundle signature, and each
team gets its own portable directory name. Use a separate private
`AGLIT_DEPLOY_SECRETS_DIR` for a runner or publisher that serves a different team.
Earlier unscoped bundles must be republished and bound to a team.

Each bundle opens only on the specified runners. A runner uses its local synced
copy even when the publisher is offline. Allow a replacement to finish its
initial folder sync before checking its credentials. Keep private keys and
unsealed inputs outside Aglit Drive and other shared folders.

Initialize the publisher and replacement runner under the OS accounts that
will run these commands. Set `API_ORIGIN` and `TEAM_ID` to the same
verified values on both computers. The key command prints a public key
record with its team scope. Repeating it returns the same record.

```sh
# On the replacement runner
node scripts/dev/deployer-secret-bundle.cjs key runner "$API_ORIGIN" "$TEAM_ID" > /path/to/runner-public.json
# On the publishing device
node scripts/dev/deployer-secret-bundle.cjs key publisher "$API_ORIGIN" "$TEAM_ID" > /path/to/publisher-public.json
# On either device, determine the directory name within the synced project
namespace=$(node scripts/dev/deployer-secret-bundle.cjs namespace "$API_ORIGIN" "$TEAM_ID")
```

Verify the new runner and transfer its public key to the publisher. Give the
runner the trusted publisher public key through your existing trusted setup
process. Select only the already authorized deploy inputs for this role. Publish
runs against the publishing device's existing private deploy secrets and reads
each entry by the same name the deploy script already uses. Use an absolute
physical path for the bundle and public key record. Create the team namespace
directory inside the synced project before publishing. The example uses the
default deploy project `peak-tide-473203-f4`.

```sh
node scripts/dev/deployer-secret-bundle.cjs publish \
  "/path/to/synced/Deploy Credentials/$namespace/testflight-v1.bundle.json" \
  peak-tide-473203-f4 1 /path/to/runner-public.json -- \
  aglit-ios-distribution-signing-JXF6MR68Q8 aglit-app-store-connect-api-key-production
```

On the replacement runner, use the actual local path where the same file synced.
Run one bind for the project and check the names needed for the next job.

```sh
node scripts/dev/deployer-secret-bundle.cjs bind \
  "/local/synced/Deploy Credentials/$namespace/testflight-v1.bundle.json" \
  peak-tide-473203-f4 /path/to/publisher-public.json
node scripts/dev/deployer-secrets.cjs check aglit-ios-distribution-signing-JXF6MR68Q8
```

Existing scripts using `readSecret`, `readSecretText`, or `readSecretJson` keep
their current names and use the bundle when an entry is bound. `readSecret`
also preserves binary files byte for byte. Entries outside the binding
continue to resolve from the local deploy store. Missing, modified, or replaced
bound bundles stop the affected secret lookup. If a consumer requires a native
file, stage the bytes privately only for that consumer's lifetime. For a
legacy deployment expecting an existing operator file, such as an App Store
Connect `.p8` key or a private dotenv file, give that file its own secret
name at import, include that name when publishing, and restore it during
runner setup.

```sh
node scripts/dev/deployer-secrets.cjs materialize asc-upload-key \
  --file /private/operator/keys/AuthKey_EXAMPLE.p8
```

The destination must be inside an existing owner-only directory outside Git
and the synced drive. Re-running the command confirms matching bytes and
refuses to overwrite an existing different file. Use the runner's supported
operator configuration to point the legacy script at that private path.
Preserve the normal native signing and release gates.

For Android, import the existing PKCS#12 keystore once on its authorized
publisher. Pass its existing private dotenv file with
`ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_PASSWORD`, and `ANDROID_KEY_ALIAS`,
or a private JSON file with `storePassword`, `keyPassword`, and `alias`.
Use the corresponding preset name
(`development`, `staging`, or `production`).

```sh
node packages/mobile-app/scripts/android-release-signer.cjs import production \
  /private/path/release.keystore /private/path/mobile-signing.env
# Include aglit-android-release-signing-production when publishing the bundle.
# On the replacement runner, after binding
node packages/mobile-app/scripts/android-release-signer.cjs check production
```

Android checks that the native key opens and the certificate matches. The Gradle
build receives the verified keystore through a temporary private file. iOS,
macOS, and any other native signing tools still need their platform tooling and
enrollment prerequisites. Device login credentials and non-exportable keys
remain subject to their original enrollment and signing rules.

For a rotation, publish a higher revision to a new filename and bind that
file after it has synced. Pinning the exact file at bind time prevents a stale
sync replica from silently changing what a runner uses. Publish to a new list
of recipient keys when removing a device. Rotate the underlying provider
credentials if removing a device that could previously decrypt a retained
bundle.


## Apple notarization

Use the existing authorized App Store Connect team API key. Import its private
JSON record into the deploy store and include the name in the runner's bundle.

- Use `aglit-desktop-notarization` for native Desktop Pipeline and operator CLI
  builds. Preflight, app notarization, and DMG notarization use the same entry.
  The runner's existing owner-only `desktop-notarization.env` is supported
  when the deploy credential is unconfigured.
- Use `aglit-apple-notary-<profile>` for customer or managed DMG packaging.
  The configured profile name identifies the bundle entry. Its existing
  Keychain profile is used when the named credential is unconfigured.

Import directly from the original owner-only `AuthKey_<id>.p8`. The command
validates the key and keeps its contents out of shell arguments.

```sh
node scripts/deploy/apple-notary-credential.cjs import aglit-desktop-notarization \
  "$APPLE_KEY_ID" "$APPLE_ISSUER_ID" "/private/keys/AuthKey_${APPLE_KEY_ID}.p8"
```

The runner writes an owner-only temporary `AuthKey_<id>.p8` for its notarization
call and removes it after the call completes or fails. The Developer ID code
signing identity follows the existing temporary signing Keychain path.
