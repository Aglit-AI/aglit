# Mobile local renderer assets

From the checkout root, run `node scripts/mobile/build-local-ui-assets.cjs` before
starting Metro or exporting a native bundle. `pnpm --filter @aglit-ai/mobile-app
native-ui:assets` invokes the same generator. An isolated dependency installation
can be supplied with `--node-modules /absolute/path/node_modules` or `NODE_PATH`.

The pinned build dependencies live in the mobile package's `devDependencies`.
The generator verifies their versions, bundles xterm.js and CodeMirror locally,
and includes bundled packages' license notices in each document. The generated
TypeScript document module is ignored by Git and is bundled into the app by Metro.
There are no CDN or runtime network dependencies.

`TerminalDisplay` accepts the existing terminal transcript. It renders output with
xterm.js; the native command input and bounded terminal engine retain execution.
`CodeEditor` edits a text buffer with CodeMirror. Its `readValue()` flushes the
current buffer before Save, Export, preview, or close. `ComputerFiles` continues to
save through the canonical `files_write` operation with the original saved content
as the optimistic conflict guard.

The renderer documents run in separate incognito WebViews with external network,
frames, forms, navigation, and file access denied. Their native message surface
contains only ready, text change, and text read responses. They receive neither
the product UI's private runtime capability nor OAuth or workspace capabilities.
