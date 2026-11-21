'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {createHash} = require('node:crypto');

// The physical seal supplements the previous full logical R2 readback. It
// detects replacement, corruption and partial copying before the delta writer
// is started. Do not use it in place of verifying a delta at the R2 interface.
function digestDepot(directory) {
  if (!path.isAbsolute(directory) || fs.realpathSync(directory) !== directory) throw Error('Canonical R2 depot required');
  const hash = createHash('sha256');
  const buffer = Buffer.alloc(1024 ** 2);
  let files = 0, bytes = 0, entries = 0;
  function sameFile(before, after) {
    return ['dev','ino','size','mtimeNs','ctimeNs'].every(name => before[name] === after[name]);
  }
  function visit(relative, depth) {
    if (depth > 16 || ++entries > 100000) throw Error('R2 depot entry budget exceeded');
    const absolute = path.join(directory,relative);
    const stat = fs.lstatSync(absolute,{bigint:true});
    if (stat.uid !== BigInt(process.getuid()) || stat.mode & 0o077n) throw Error('Private R2 depot entry required');
    if (stat.isDirectory()) {
      hash.update(JSON.stringify(['directory',relative])+'\n');
      for (const name of fs.readdirSync(absolute).sort()) visit(path.join(relative,name),depth+1);
      if (!sameFile(stat,fs.lstatSync(absolute,{bigint:true}))) throw Error('R2 depot changed during verification');
      return;
    }
    if (!stat.isFile() || stat.nlink !== 1n || ++files > 100000 || stat.size > 24n*1024n**3n) {
      throw Error('Original regular R2 depot file required');
    }
    bytes += Number(stat.size);
    if (bytes > 24 * 1024 ** 3) throw Error('R2 depot byte budget exceeded');
    const fd = fs.openSync(absolute,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
    try {
      if (!sameFile(stat,fs.fstatSync(fd,{bigint:true}))) throw Error('R2 depot file changed before verification');
      const body = createHash('sha256');
      let count, read = 0;
      while ((count = fs.readSync(fd,buffer,0,buffer.length,null)) > 0) {
        read += count;
        if (read > Number(stat.size)) throw Error('R2 depot file grew during verification');
        body.update(buffer.subarray(0,count));
      }
      if (read !== Number(stat.size) || !sameFile(stat,fs.fstatSync(fd,{bigint:true})) ||
          !sameFile(stat,fs.lstatSync(absolute,{bigint:true}))) throw Error('R2 depot file changed during verification');
      hash.update(JSON.stringify(['file',relative,read,body.digest('hex')])+'\n');
    } finally { fs.closeSync(fd); }
  }
  visit('',0);
  if (files === 0 || bytes === 0) throw Error('Verified nonempty R2 depot required');
  return {sha256:hash.digest('hex'),files,bytes};
}

module.exports = {digestDepot};
