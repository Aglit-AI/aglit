'use strict';
const path = require('node:path');
const os = require('node:os');
// The generic/browser engine keeps its legacy root; desktop layout migrates only its bound profile.
const folderSyncRoot = (home = os.homedir()) => path.join(home, 'aglit-ai', 'folder-sync');
const aglitDriveRoot = (home = os.homedir()) => path.join(home, 'aglit-ai');
module.exports = { folderSyncRoot, aglitDriveRoot };
