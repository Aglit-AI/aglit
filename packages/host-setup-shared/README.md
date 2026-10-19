# Host setup shared

This source package supplies contracts, native helpers and setup UI to its
consumer bundles. It has no standalone process or remote installation.

`pnpm run build` builds the Host app that bundles these contracts and helpers.
`pnpm run deploy` delegates to the Host app release command. Choose Desktop or
Web app build/deploy commands when releasing their copies of the shared setup
UI. No package-registry publication is implied.
