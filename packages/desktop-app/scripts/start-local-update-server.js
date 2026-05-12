#!/usr/bin/env node

/**
 * Simple static server that exposes release/local/feed for auto-update testing.
 * Automatically used by `pnpm run dev` when AGLIT_DEV_UPDATE_FEED_URL is set.
 */

const path = require('node:path');
const fs = require('node:fs');
const http = require('node:http');
const express = require('express');
const { validateFeed } = require('./utils/feed-validator');

const repoRoot = path.resolve(__dirname, '..', '..', '..');
const defaultFeedDir = path.join(repoRoot, 'release', 'local', 'feed');
const feedDir = process.env.AGLIT_LOCAL_FEED_DIR || defaultFeedDir;

fs.mkdirSync(feedDir, { recursive: true });

const defaultFeedUrl = process.env.AGLIT_DEV_UPDATE_FEED_URL || 'http://localhost:5500';
const fallbackPort = Number(process.env.AGLIT_LOCAL_FEED_PORT) || 5500;

let host = process.env.AGLIT_LOCAL_FEED_HOST || '127.0.0.1';
let port = fallbackPort;

try {
  const parsed = new URL(defaultFeedUrl);
  host = parsed.hostname || host;
  port = Number(parsed.port) || (parsed.protocol === 'https:' ? 443 : fallbackPort);
} catch {
  // Ignore invalid URL; keep defaults.
}

const app = express();
const resolvedFeedDir = path.resolve(feedDir);

let currentFeedStatus = validateFeed(feedDir);
logFeedStatus(currentFeedStatus, true);

let pendingValidation = null;
const scheduleValidation = () => {
  if (pendingValidation) {
    return;
  }
  pendingValidation = setTimeout(() => {
    pendingValidation = null;
    const nextStatus = validateFeed(feedDir);
    const changed =
      nextStatus.ok !== currentFeedStatus.ok ||
      nextStatus.version !== currentFeedStatus.version ||
      nextStatus.missing.join(',') !== currentFeedStatus.missing.join(',');
    currentFeedStatus = nextStatus;
    if (changed) {
      logFeedStatus(currentFeedStatus, false);
    }
  }, 200);
};

let feedWatcher = null;
try {
  feedWatcher = fs.watch(feedDir, { persistent: false }, scheduleValidation);
  feedWatcher.on('error', error => {
    console.warn('⚠️ Feed directory watcher disabled:', error?.message || error);
    try {
      feedWatcher?.close();
    } catch {
      // ignore
    }
    feedWatcher = null;
  });
} catch (error) {
  console.warn('⚠️ Unable to watch feed directory for changes:', error);
}

app.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') {
    res.sendStatus(200);
    return;
  }
  next();
});

app.use((req, res, next) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    next();
    return;
  }

  const rangeHeader = req.headers.range;
  if (!rangeHeader || !rangeHeader.toLowerCase().startsWith('bytes=')) {
    next();
    return;
  }

  const decodedPath = decodeURIComponent(req.path || '/').replace(/^\/+/, '');
  const filePath = path.resolve(resolvedFeedDir, decodedPath);
  if (!filePath.startsWith(resolvedFeedDir + path.sep) && filePath !== resolvedFeedDir) {
    res.status(403).end();
    return;
  }

  let stat = null;
  try {
    stat = fs.statSync(filePath);
  } catch {
    next();
    return;
  }

  if (!stat.isFile()) {
    next();
    return;
  }

  const fileSize = stat.size;
  const ranges = parseByteRanges(rangeHeader, fileSize);
  if (!ranges.length) {
    res.status(416);
    res.setHeader('Content-Range', `bytes */${fileSize}`);
    res.end();
    return;
  }

  if (ranges.length === 1) {
    const [range] = ranges;
    res.status(206);
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Content-Range', `bytes ${range.start}-${range.end}/${fileSize}`);
    res.setHeader('Content-Length', String(range.end - range.start + 1));
    res.setHeader('Content-Type', contentTypeForPath(filePath));
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    fs.createReadStream(filePath, { start: range.start, end: range.end }).pipe(res);
    return;
  }

  const boundary = `aglit-range-${Date.now().toString(16)}`;
  res.status(206);
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Content-Type', `multipart/byteranges; boundary=${boundary}`);
  if (req.method === 'HEAD') {
    res.end();
    return;
  }

  streamMultiRangeResponse({
    res,
    filePath,
    fileSize,
    boundary,
    ranges,
    contentType: contentTypeForPath(filePath),
  }).catch(error => {
    console.warn('⚠️ Failed to stream multi-range response:', error);
    if (!res.headersSent) {
      res.status(500).end();
      return;
    }
    res.end();
  });
});

app.get('/health', (_req, res) => {
  const status = validateFeed(feedDir);
  res.json({
    ok: status.ok,
    feedDir,
    version: status.version,
    missing: status.missing,
  });
});

app.use(
  express.static(feedDir, {
    setHeaders: res => {
      res.setHeader('Cache-Control', 'no-cache');
    },
  })
);

const server = http.createServer(app);

server.on('error', err => {
  if (err.code === 'EADDRINUSE') {
    console.warn(`⚠️ Port ${port} already in use (likely prod app running).`);
    console.warn('   Skipping local update feed server. This is fine for dev.');
    // Exit cleanly so concurrently doesn't kill other processes
    process.exit(0);
  }
  throw err;
});

server.listen(port, host, () => {
  console.log('🌐 Local update feed server running:');
  console.log(`   URL:  http://${host}:${port}`);
  console.log(`   Dir:  ${feedDir}`);
  console.log('   Build artifacts with `pnpm run deploy:local`');
  logFeedStatus(currentFeedStatus, false);
});

const shutdown = () => {
  console.log('\n🛑 Shutting down local update feed server');
  server.close(() => process.exit(0));
};

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

function logFeedStatus(status, initialLog) {
  if (status.ok) {
    console.log(
      `${initialLog ? '✅' : 'ℹ️'} Local feed ready (version ${
        status.version || 'unknown'
      }) for update testing`
    );
  } else {
    console.warn('⚠️ Local update feed incomplete:');
    if (!status.missing.length) {
      console.warn('   • No artifacts found. Run `pnpm run deploy:local`.');
    } else {
      status.missing.forEach(item => console.warn(`   • Missing ${item}`));
    }
    console.warn('   Run `pnpm run deploy:local` to seed fake updates.');
  }
}

function parseByteRanges(rangeHeader, fileSize) {
  const raw = rangeHeader.trim().slice('bytes='.length);
  if (!raw) return [];
  const ranges = [];
  for (const token of raw.split(',')) {
    const part = token.trim();
    if (!part) continue;
    const [startRaw, endRaw] = part.split('-', 2);
    let start = null;
    let end = null;
    if (startRaw === '') {
      const suffixLen = Number.parseInt(endRaw || '', 10);
      if (!Number.isFinite(suffixLen) || suffixLen <= 0) {
        continue;
      }
      start = Math.max(0, fileSize - suffixLen);
      end = fileSize - 1;
    } else {
      start = Number.parseInt(startRaw, 10);
      if (!Number.isFinite(start) || start < 0 || start >= fileSize) {
        continue;
      }
      if (endRaw === '') {
        end = fileSize - 1;
      } else {
        end = Number.parseInt(endRaw, 10);
        if (!Number.isFinite(end)) {
          continue;
        }
        end = Math.min(end, fileSize - 1);
      }
      if (end < start) {
        continue;
      }
    }
    ranges.push({ start, end });
  }
  return ranges;
}

function contentTypeForPath(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.yml' || ext === '.yaml') return 'text/yaml; charset=utf-8';
  if (ext === '.blockmap') return 'application/octet-stream';
  if (ext === '.exe') return 'application/x-msdos-program';
  return 'application/octet-stream';
}

async function streamMultiRangeResponse({
  res,
  filePath,
  fileSize,
  boundary,
  ranges,
  contentType,
}) {
  for (const range of ranges) {
    res.write(`--${boundary}\r\n`);
    res.write(`Content-Type: ${contentType}\r\n`);
    res.write(`Content-Range: bytes ${range.start}-${range.end}/${fileSize}\r\n\r\n`);
    await new Promise((resolve, reject) => {
      const stream = fs.createReadStream(filePath, { start: range.start, end: range.end });
      stream.on('error', reject);
      stream.on('end', resolve);
      stream.pipe(res, { end: false });
    });
    res.write('\r\n');
  }
  res.end(`--${boundary}--\r\n`);
}
