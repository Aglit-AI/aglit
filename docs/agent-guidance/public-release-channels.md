# Persistent public release selection

Desktop selects its public GitHub repository. Host distribution uses the Mac App
Store/TestFlight and Microsoft Store; it has no GitHub updater or release stages.
Historical Host release selectors are retained only to preserve original profile
names and enrollment. Never rewrite a legacy profile into a Store profile or copy
its VM identity as a shortcut to migration.

Desktop's explicit `AGLIT_PUBLIC_RELEASE_URL` launch value takes precedence.
Without it, the updater reads `public-release-channel.json` from its existing
persistent native user-data profile. Missing configuration selects stable.

Desktop canary configuration:

```json
{
  "version": 1,
  "package": "desktop-app",
  "releaseUrl": "https://github.com/Aglit-AI/desktop-app-release-canary"
}
```

The same closed record accepts the matching package's stable URL, without the
`-canary` suffix. Unknown fields, another package's URL, arbitrary URLs and
malformed or unsafe files make update checks unavailable before HTTP. They do
not change startup or fall back to another channel. No authentication or
installation authority comes from this preference.

The operator selects the cohort from the current managed registry and writes
only that package's record in the original OS user's existing admitted profile.
Use a regular, single-link file, mode `0600` on macOS/Linux; on Windows inherit
the existing private native profile ACL. Preserve an existing record until its
contents and ownership are reviewed. The file is at most 2048 bytes, without
credentials or device identities.

Desktop uses `PathManager.getUserDataPath()`:
the shared `AGLIT_USER_DATA_PATH` of supervised generations, normally
`~/Library/Application Support/Aglit AI` or `%APPDATA%\Aglit AI`. Do not place the
Desktop record in a generation's separate Electron profile or copy Host's
repository setting into its guest process environment.

Selection is frozen on the first update check of the updater lifetime. Changing
the file requires ordinary reopen or replacement of that runtime; editing the
file does not restart, interrupt or authorize adoption of any running work.
The preference remains outside app bundles, generation directories and update
caches, so normal reopen, signed app replacement and reboot retain it. All Desktop receipt, byte, signature and native adoption checks still apply. Public release selection does not itself enable an updater
disabled by another existing launch policy.

Operational acceptance requires a genuine artifact containing this reader,
publication of the exact package/platform release to the selected repository,
and an observed installed-client check and verified download. A preference file
or environment value alone is not update or installation proof. Installed older
artifacts need their normal signed bootstrap/update before this setting takes
effect; do not modify their bundled code.
