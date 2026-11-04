#!/usr/bin/env node
'use strict';
const importer = require('../../packages/runtime-api/provider/history-import/import-provider-codex.cjs');
module.exports = importer;
if (require.main === module) importer.runImportCli().catch(() => { console.error('Native history import failed; source preserved. Inspect the original owner plan and retained target.'); process.exitCode = 1; });
