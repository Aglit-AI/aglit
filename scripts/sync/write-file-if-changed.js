const fs = require('node:fs');
const path = require('node:path');

// Preserve mtimes so a no-op generation cannot invalidate Vite, Metro, or tsc.
function writeFileIfChanged(file, content, encoding = 'utf-8') {
  const next = Buffer.isBuffer(content) ? content : Buffer.from(content, encoding);
  try {
    if (fs.readFileSync(file).equals(next)) return false;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, next);
  return true;
}

module.exports = { writeFileIfChanged };
