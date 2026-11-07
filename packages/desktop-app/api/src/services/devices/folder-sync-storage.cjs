'use strict';
const path = require('node:path');
const os = require('node:os');
// Only the current storage layout is opened. Old development state is never converted.
const folderSyncRoot = (home = os.homedir()) => path.join(home, 'aglit-ai', 'folder-sync');
module.exports = { folderSyncRoot };
