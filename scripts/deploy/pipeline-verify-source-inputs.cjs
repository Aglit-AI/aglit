'use strict';
const fs = require('node:fs'), path = require('node:path');
const { execFileSync } = require('node:child_process');

// Compare every materialized input with the frozen Git blob. Bounded batches
// preserve byte-for-byte admission without spawning one Git process per file.
function verifyCommittedInputs({ root, source, files }) {
  if (!path.isAbsolute(root) || !/^[a-f0-9]{40}$/.test(source)) throw Error('Invalid source admission');
  let batch = [], bytes = 0;
  const flush = () => {
    if (!batch.length) return;
    const output = execFileSync('git', ['cat-file', '--batch'], {
      cwd: root, input: batch.map(x => source + ':' + x.name).join('\n') + '\n',
      maxBuffer: bytes + batch.length * 128 + 1024, timeout: 60000,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let offset = 0;
    for (const entry of batch) {
      const end = output.indexOf(10, offset);
      if (end < 0) throw Error('Incomplete source admission');
      const header = /^([a-f0-9]{40}) blob ([0-9]+)$/.exec(output.subarray(offset, end).toString('ascii'));
      const size = header && Number(header[2]);
      offset = end + 1;
      if (!Number.isSafeInteger(size) || size !== entry.contents.length ||
          !output.subarray(offset, offset + size).equals(entry.contents) || output[offset + size] !== 10) {
        throw Error('Local compiler input changed: ' + entry.name);
      }
      offset += size + 1;
    }
    if (offset !== output.length) throw Error('Unexpected source admission output');
    batch = []; bytes = 0;
  };
  for (const name of files) {
    if (typeof name !== 'string' || /[\r\n\0]/.test(name) || path.isAbsolute(name) || name.split('/').includes('..')) throw Error('Invalid source input path');
    const contents = fs.readFileSync(path.join(root, name));
    if (contents.length > 16000000) throw Error('Source input exceeds admission limit');
    if (batch.length >= 256 || bytes + contents.length > 8 * 1024 * 1024) flush();
    batch.push({ name, contents }); bytes += contents.length; 
  }
  flush();
}
module.exports = { verifyCommittedInputs };
