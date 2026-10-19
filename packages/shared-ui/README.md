# @aglit-ai/shared-ui

## Build and distribution

`pnpm run build` compiles the management entrypoint; the main UI entrypoint remains source for application bundlers. `pnpm run deploy`
requires that output and creates an installable package tarball in
`dist/release/` with the existing version. Its predeploy step replaces only
that generated release directory before packing, so earlier tarballs cannot
be packed into the next tarball. The package file list limits the archive to
its distributable source and build resources.

This command hands off a real distribution artifact. Runtime delivery belongs
to the consuming application build/deploy commands; no package registry upload
or runtime restart is performed by this library's deploy command.
