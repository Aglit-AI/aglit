#!/usr/bin/env node
/*
 * Reads stdin and appends to a log file, rotating when it exceeds a size cap.
 *
 * Usage:
 *   node scripts/dev/pipe-with-rotation.js /path/to/logfile.log [maxBytes] [maxFiles]
 *
 * Defaults:
 * - maxBytes: 10 MiB
 * - maxFiles: 5 (keeps logfile.log.1 ... logfile.log.5)
 */

const fs = require('fs');
const path = require('path');

const logPath = process.argv[2];
if (!logPath) {
  // eslint-disable-next-line no-console
  console.error('Missing log path. Usage: pipe-with-rotation.js <logPath> [maxBytes] [maxFiles]');
  process.exit(2);
}

const maxBytes = Number.isFinite(Number(process.argv[3])) ? Number(process.argv[3]) : 10 * 1024 * 1024;
const maxFiles = Number.isFinite(Number(process.argv[4])) ? Math.max(1, Number(process.argv[4])) : 5;

fs.mkdirSync(path.dirname(logPath), { recursive: true });

let currentSize = 0;
try {
  currentSize = fs.statSync(logPath).size;
} catch {
  currentSize = 0;
}

let stream = fs.createWriteStream(logPath, { flags: 'a' });

function rotate() {
  try {
    stream.end();
  } catch {
    // ignore
  }

  // Shift older logs: .(maxFiles-1) -> .maxFiles, etc.
  for (let i = maxFiles; i >= 1; i -= 1) {
    const src = i === 1 ? logPath : `${logPath}.${i - 1}`;
    const dst = `${logPath}.${i}`;
    try {
      if (fs.existsSync(dst)) fs.rmSync(dst, { force: true });
    } catch {
      // ignore
    }
    try {
      if (fs.existsSync(src)) fs.renameSync(src, dst);
    } catch {
      // ignore
    }
  }

  currentSize = 0;
  stream = fs.createWriteStream(logPath, { flags: 'a' });
}

process.stdin.on('data', chunk => {
  // chunk is a Buffer
  if (currentSize + chunk.length > maxBytes) {
    rotate();
  }
  currentSize += chunk.length;
  stream.write(chunk);
});

process.stdin.on('end', () => {
  try {
    stream.end();
  } catch {
    // ignore
  }
});

process.stdin.on('error', () => {
  // Nothing to do; tmux may close the pipe.
});

