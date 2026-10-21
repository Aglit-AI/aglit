# Windows cloudflared package input

The native Windows x64 producer prepares Cloudflare's exact `2026.10.2`
`cloudflared-windows-amd64.exe` before the package lifecycle compiles the app.
Its 55,329,336 bytes, SHA-256 and PE32+ x64 header must match the unchanged
Windows public-runtime provenance packet. The locked `cloudflared@0.7.1` npm
wrapper does not pin that executable: its postinstall downloads `latest`, while
the former missing-binary fallback requested `2025.8.1`. A successful
`--version` alone never establishes the release pin.

Preparation accepts an existing exact current binary, a missing binary, or only
the independently reproduced official `2025.8.1` input. Unknown bytes, package
identities, paths and conflicting version overrides fail without replacement.
Downloads use the fixed official URL with bounded HTTPS redirects, time and
bytes; there are no source, URL or checksum override inputs.

Only the normal native package build's original admitted reservation may create
preparation output. Downloaded, preserved old and incoming bytes stay under a
fresh directory beside that reservation's `artifacts` output, inside its ignored
`release/github-build-UUID` workspace. They never enter packaged dependencies.
The final incoming file is fully verified before atomic rename replaces only
the workspace-local executable leaf; shared store hardlink objects and sealed
build outputs are not rewritten. Interrupted or uncertain files remain retained.

`beforePack` repeats the root/local input proof after dependency copying, and
`afterPack` admits the actual unpacked binary before the existing native version
probe. Windows runtime staging uses the same read-only proof. Mac and Linux keep
their existing paths. These producer checks do not replace native privacy,
installer/ZIP equality, signature policy or product acceptance.
