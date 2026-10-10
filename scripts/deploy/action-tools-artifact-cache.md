# Standalone action-tool component reuse

Managed payload staging used to run the default workspace build and tool sync even
for API-only updates. All platform staging paths now reuse a validated standalone
action-tool resource artifact across committed releases with unchanged inputs.

The key includes tracked Git objects for tools, their reviewed workspace dependency
closure, shared contracts, build/generation scripts, root manifests and lockfile,
plus Node version, OS, architecture and build environment. A newly declared workspace
dependency outside the closure disables reuse until the closure is updated. Mutable
working-tree deployments and explicit `--force-rebuild-managed` requests rebuild.
Caller-provided changed-file lists do not establish artifact identity.

Artifacts live at `<deploy workspace>/.deploy-state/component-artifacts/action-tools`.
Only complete staged artifacts with a matching receipt are published. Restore copies
into a temporary payload directory, streams and verifies every file and directory,
rejects symlinks/special files, and runs the ordinary unpackaged-import validation
before replacing the destination. A missing, corrupt or rejected artifact rebuilds
normally. Every payload gets independent files; writable build outputs are not shared
between source checkouts. The outer deploy lock serializes cache publication and use.

Publication keeps the current artifact and the two most recent prior artifacts,
retiring at most two recognized older cache entries per publication. Unknown sibling
content is preserved. This cache retirement is separate from source-cache, worktree
and device generation cleanup; it does not change active runtime or rollback rules.

On October 9, a focused local check restored the installed 3,021-file, 57,042,927-byte
resource tree in 1,103 ms. Initial cache publication took 1,879 ms. The validation
process peaked at 72,176 KiB RSS. These figures cover artifact I/O and integrity
checks, not compilation, transfer, activation or product health. No fleet deployment
or sub-minute result is established by this benchmark. First builds and changed
action-tool inputs still compile normally.

Deployments explicitly using `--skip-checks` prepare action-tool types and shared
runtime shims, then invoke the existing standalone tool compiler/synchronizer.
That compiler produces the complete tool resource closure directly from source
and the built SDK, including import repair, metadata, dependencies, and blocked
artifact checks. The unrelated default-workspace manifest/agent bundle and whole
TypeScript program are not compiled for these resources. Ordinary deployments
retain the workspace type check and declaration output. Checked and unchecked
deployments have distinct component keys, so an unchecked artifact cannot
satisfy a checked build.
