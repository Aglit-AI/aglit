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

try {
  fs.watch(feedDir, { persistent: false }, scheduleValidation);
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
