# Third-party notices

Most third-party code keeps its license beside it, for example in
`packages/server/third-party/` and in each vendored folder. This file covers
material that is generated into our own files.

## Google Workspace API descriptions

The Google Docs, Sheets and Slides tool definitions in
`packages/root-workspace/src/tools/custom_web_google_docs`,
`custom_web_google_sheets` and `custom_web_google_slides` are generated from
Google's API Discovery documents by
`scripts/tools/generate-google-workspace-api-contracts.ts`. The API names,
schemas and description text come from Google; we changed their format and
selected parts of them.

Google publishes these documents (`docs.v1.json`, `sheets.v4.json` and
`slides.v1.json`) in
[googleapis/discovery-artifact-manager](https://github.com/googleapis/discovery-artifact-manager)
under the Apache License 2.0. A copy of that license is in
[packages/cli/LICENSE](packages/cli/LICENSE).
