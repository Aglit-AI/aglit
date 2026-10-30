# Desktop shared code

Code used across the renderer, Electron, API, mobile and development tooling.
Import individual modules from their owning directory; keep browser-safe contracts
separate from Node and native implementations.

- `auth/`: WebAuthn messages and provider sign-in sequences.
- `chat/`: file-preview and voice-transcription policies.
- `native/`: native chat-read and screen-overlay bridge contracts.
- `remote-media/`: stream identity, transport policy and realtime media support.
- `runtime/`: environment selection and console-output handling.
- `setup/`: compatibility exports for contracts owned by `host-setup-shared`.

`user-data-isolation.js` and its authored `.d.ts` stay at this directory's root.
Their stable path is consumed directly by Node development tools and pinned
release policies; the JavaScript is source, not a TypeScript build artifact.

Generated output belongs in the configured build directories, outside this source tree.
