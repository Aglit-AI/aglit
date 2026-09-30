# Custom tool runtime dependencies

Tools exported under `action-tools/tools` must load outside the repository. Declare
npm imports in the tool's `runtime-dependencies.json`; repository `node_modules`
and `NODE_PATH` cannot satisfy ESM imports from the exported tool directory.

`scripts/sync/tool-runtime-dependencies.cjs` validates emitted static imports,
re-exports, literal dynamic imports and `require` calls before writing vendors.
Node builtins and relative imports are exempt. Test files are not executable tool
entrypoints. Missing declarations fail generation; `sync-action-tools.ts` propagates
failed specs as a nonzero build result rather than leaving an incomplete successful
export. Tools without a runtime manifest retain their existing packaging behavior.

Dependencies are bundled locally as ESM for `import` and CommonJS for `require`.
ESM resolution uses the package's import condition, preserving named exports.
Only actual module specifiers are rewritten; arbitrary strings and comments remain
unchanged. Package license/notice files are retained beside vendor output.

The Google Sheets isolated smoke loads both workbook creation and converted-proof
auditing, including its embedded SDK, in a temporary directory without node_modules
or NODE_PATH. Run `node --test scripts/sync/tool-runtime-dependencies.test.cjs` before
changing its dependencies. Device health alone does not prove a tool bundle loads.
