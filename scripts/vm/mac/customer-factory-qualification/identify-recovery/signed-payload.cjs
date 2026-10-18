'use strict';
// Complete real-file/symlink payload; never exclude the signature resource envelope.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const c = require('../build-contract.cjs');
const ticketPath = 'Contents/CodeResources';
const stamp = s => [s.dev,s.ino,s.uid,s.gid,s.mode,s.nlink,s.size,s.mtimeMs,s.ctimeMs].join(':');
function describeSignedPayload(app) {
  c.need(path.isAbsolute(app) && path.basename(app) === 'Aglit AI.app' && fs.realpathSync(app) === app);
  const rows = [], snapshots = []; let bytes = 0, entries = 0, ticket = null;
  const visit = (file, relative) => {
    const st = fs.lstatSync(file); c.need(++entries <= 20000 && st.uid === process.getuid() && (st.isSymbolicLink() || !(st.mode & 0o022)));
    const before = stamp(st); snapshots.push({file,before});
    if (st.isDirectory() && !st.isSymbolicLink()) {
      c.need(fs.realpathSync(file) === file); const names = fs.readdirSync(file).sort();
      snapshots[snapshots.length-1].names = names;
      rows.push(['directory',relative,st.mode & 0o777]);
      for (const name of names) { c.need(!/[\0\r\n]/.test(name)); visit(path.join(file,name),relative ? relative+'/'+name : name); }
    } else if (st.isSymbolicLink()) {
      c.need(relative !== ticketPath); const target = fs.readlinkSync(file);
      c.need(target && !path.isAbsolute(target) && !/[\0\r\n]/.test(target) &&
        path.resolve(path.dirname(file),target).startsWith(app+path.sep) && fs.realpathSync(file).startsWith(app+path.sep));
      rows.push(['symlink',relative,target]);
    } else {
      c.need(st.isFile() && st.nlink === 1 && st.size >= 0 && st.size <= 1024 ** 3 && fs.realpathSync(file) === file);
      const fd = fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW), hash = crypto.createHash('sha256');
      const block = Buffer.alloc(1048576); let at = 0;
      try {
        c.need(stamp(fs.fstatSync(fd)) === before);
        while (at < st.size) { const n=fs.readSync(fd,block,0,Math.min(block.length,st.size-at),at); c.need(n>0); hash.update(block.subarray(0,n)); at+=n; }
        c.need(stamp(fs.fstatSync(fd)) === before && stamp(fs.lstatSync(file)) === before);
      } finally { block.fill(0); fs.closeSync(fd); }
      const digest=hash.digest('hex');
      if (relative === ticketPath) { c.need(st.size > 0 && st.size <= 1048576); ticket={sha256:digest,bytes:st.size}; }
      else { bytes+=st.size; c.need(bytes<=2*1024**3); rows.push(['file',relative,st.mode & 0o777,st.size,digest]); }
    }
  };
  visit(app,'');
  for (const s of snapshots) { c.need(stamp(fs.lstatSync(s.file))===s.before); if(s.names)c.need(JSON.stringify(fs.readdirSync(s.file).sort())===JSON.stringify(s.names)); }
  // Ticket is validated separately; only this exact added path is excluded from the signed-tree digest.
  return Object.freeze({sha256:c.sha(Buffer.from(rows.map(row=>JSON.stringify(row)+'\n').join(''))),bytes,entries,ticket});
}
module.exports={describeSignedPayload,ticketPath};
