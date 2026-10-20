# Host native source closure

The Host package's normal build command includes the authored vendor-bootstrap schema and both Swift sources in an older sparse checkout before native input admission. These are the same three fixed source leaves already declared by the native Host cache projection.

The package only expands leaves that are absent because their index entries are marked skip-worktree in a non-cone sparse checkout. Each regular-file index blob must match the selected HEAD. Existing files must already contain those exact authored bytes; deleted, dirty, symlinked or foreign source is not overwritten. The command adds only the fixed missing leaf patterns and verifies their exact blobs and unchanged HEAD afterward. It does not change the commit, fetch, install, build, sign or publish anything in this preparation step.

Qualified descriptor custody, sealed vendor resources, source hashes, signing and notarization continue through the existing native admission path. The pipeline still invokes `pnpm run build`; it has no Host-specific source preparation branch. Old failure state and artifacts remain retained, and a newer ordinary build is a separate occurrence.
