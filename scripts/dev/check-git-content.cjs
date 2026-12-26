'use strict';
const fs = require('node:fs');
const { scanDiff, scanRange } = require('./scan-git-content.cjs');
try {
  const [mode, arg] = process.argv.slice(2);
  if (mode === 'commit') {
    scanDiff(process.cwd(), ['--cached'], fs.readFileSync(arg, 'utf8'));
  } else if (mode === 'push') {
    for (const row of fs.readFileSync(0, 'utf8').split(/\r?\n/).filter(Boolean)) {
      const [, head, ref, base] = row.split(' ');
      if (!ref || !head || !base) throw Error('Malformed push information. Publication blocked.');
      if (!ref.startsWith('refs/heads/') || /^0+$/.test(head)) continue;
      scanRange(process.cwd(), head, /^0+$/.test(base) ? null : base, arg);
    }
  } else throw Error('Unknown sensitive data check.');
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
