'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

// Only the capture coordinator sets frozen after stopping and checking the
// writer. A live database still needs the SQLite backup API on the original.
async function withSourceDatabase(file, privateOutput, frozen, read) {
  const work = frozen ? fs.mkdtempSync(path.join(privateOutput, '.source-')) : null;
  let database;
  try {
    const source = work ? path.join(work, 'database.sqlite') : file;
    if (work) {
      for (const suffix of ['', '-wal']) {
        let stat;
        try { stat = fs.lstatSync(file + suffix); }
        catch (error) { if (suffix && error.code === 'ENOENT') continue; throw error; }
        if (!stat.isFile() || stat.uid !== process.getuid()) throw Error('original_database_required');
        fs.copyFileSync(file + suffix, source + suffix, fs.constants.COPYFILE_EXCL | fs.constants.COPYFILE_FICLONE);
        fs.chmodSync(source + suffix, 0o600);
      }
    }
    database = new DatabaseSync(source, { readOnly: true });
    return await read(database);
  } finally {
    try { database?.close(); }
    finally { if (work) fs.rmSync(work, { recursive: true }); }
  }
}

module.exports = { withSourceDatabase };
