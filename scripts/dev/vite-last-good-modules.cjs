'use strict';
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// Dev-only: a half-edited shared tree never breaks the pages other agents verify.
//
// Every JS/CSS module the dev server answers with 200 is remembered by URL (without
// Vite's `t=` HMR timestamp). When a later transform of that URL fails (a missing
// import, a syntax error mid-edit), the page gets the last module that built and the
// error goes to the dev server log instead of Vite's error overlay. Once the file is
// fixed, the next HMR update serves the new module as usual.
//
// The cache is kept in memory and flushed to disk when a blue-green backend retires,
// so its replacement can keep serving the last good build while the tree is broken.
// Nothing here changes a module that builds: only failed transforms are answered.
const MAX_ENTRIES = 6000;
const MAX_BYTES = 256 * 1024 * 1024;
const MODULE_TYPES = /^(?:text\/javascript|application\/javascript|text\/css)\b/;

const cacheKey = url => {
  const [pathname, query = ''] = String(url || '').split('?');
  const params = query.split('&').filter(part => part && !/^t=\d+$/.test(part));
  return params.length ? `${pathname}?${params.join('&')}` : pathname;
};

function lastGoodModules({name = 'web'} = {}) {
  const entries = new Map();
  let bytes = 0;
  let dir = null;
  const fileFor = key => path.join(dir, crypto.createHash('sha256').update(key).digest('hex').slice(0, 40));

  const remember = (key, type, body) => {
    const old = entries.get(key);
    if (old) { bytes -= old.body.length; entries.delete(key); }
    entries.set(key, {type, body, flushed: false});
    bytes += body.length;
    for (const [oldest, entry] of entries) {
      if (entries.size <= MAX_ENTRIES && bytes <= MAX_BYTES) break;
      entries.delete(oldest); bytes -= entry.body.length;
    }
  };
  const recall = key => {
    const entry = entries.get(key);
    if (entry || !dir) return entry;
    try {
      const raw = fs.readFileSync(fileFor(key));
      const newline = raw.indexOf(10);
      const header = JSON.parse(raw.subarray(0, newline).toString('utf8'));
      if (header.key !== key) return undefined;
      return {type: header.type, body: raw.subarray(newline + 1), flushed: true};
    } catch { return undefined; }
  };
  const flush = () => {
    if (!dir) return;
    try { fs.mkdirSync(dir, {recursive: true, mode: 0o700}); } catch { return; }
    for (const [key, entry] of entries) {
      if (entry.flushed) continue;
      try {
        const header = Buffer.from(JSON.stringify({key, type: entry.type}) + '\n');
        fs.writeFileSync(fileFor(key), Buffer.concat([header, entry.body]), {mode: 0o600});
        entry.flushed = true;
      } catch {}
    }
  };

  return {
    name: 'aglit-dev-last-good-modules',
    apply: 'serve',
    configResolved(config) {
      const root = crypto.createHash('sha256').update(`${name}\0${config.root}`).digest('hex').slice(0, 16);
      dir = path.join(os.homedir(), '.aglit-ai', 'development', 'private-dev-web', 'last-good', root);
    },
    configureServer(server) {
      const logger = server.config.logger;
      // Before Vite's transform middleware: remember each module that built.
      server.middlewares.use((req, res, next) => {
        if (req.method !== 'GET') { next(); return; }
        const end = res.end;
        res.end = function rememberingEnd(chunk, ...rest) {
          try {
            const type = String(res.getHeader('content-type') || '');
            if (res.statusCode === 200 && chunk && MODULE_TYPES.test(type))
              remember(cacheKey(req.url), type, Buffer.isBuffer(chunk) ? Buffer.from(chunk) : Buffer.from(String(chunk)));
          } catch {}
          return end.call(this, chunk, ...rest);
        };
        next();
      });
      const onMessage = message => { if (message?.type === 'shutdown') flush(); };
      if (process.send) process.on('message', onMessage);
      process.once('exit', flush);
      server.httpServer?.once('close', () => {
        process.off('message', onMessage);
        process.off('exit', flush);
        flush();
      });
      // After Vite's middlewares, before its error overlay: answer a failed module
      // with its last good build, and only log the error.
      return () => {
        server.middlewares.use((err, req, res, next) => {
          const entry = req.method === 'GET' && !res.headersSent ? recall(cacheKey(req.url)) : undefined;
          if (!entry) { next(err); return; }
          logger.error(`[aglit-dev] ${req.url}: ${err?.message || err} -- serving the last module that built until this is fixed.`,
            {timestamp: true, error: err});
          res.writeHead(200, {'content-type': entry.type, 'cache-control': 'no-cache',
            'x-aglit-dev-last-good': '1'});
          res.end(entry.body);
        });
      };
    },
  };
}

module.exports = {lastGoodModules, cacheKey};
