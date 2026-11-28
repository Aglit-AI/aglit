'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');
const { start } = require('./start-private-dev-renderer.cjs');

const output = path.join(os.homedir(), '.aglit-ai/pipelines/private-dev-renderer-20261102');
const transport = '/usr/bin/ssh -o BatchMode=yes -o ConnectTimeout=8';
const hash = html => crypto.createHash('sha256').update(html).digest('hex');

function rsync(args) {
  return new Promise((resolve, reject) => {
    const child = spawn('/usr/bin/rsync', ['-rt', '--timeout=30', '-e', transport, ...args], { stdio: 'inherit' });
    child.once('error', reject);
    child.once('exit', (code, signal) => code === 0 ? resolve() : reject(Error('Renderer transfer failed: ' + (signal || code))));
  });
}

async function publish(target, status, html) {
  const candidate = await fs.mkdtemp(path.join(output, 'publish-'));
  try {
    await Promise.all([
      fs.writeFile(path.join(candidate, 'published-index.html'), html),
      fs.writeFile(path.join(candidate, 'build-status.json'), JSON.stringify(status)),
    ]);
    // Deploy assets before routing fresh requests to their document. Keep old
    // hashed assets for tabs that are still running the previous generation.
    await rsync(['--exclude=/index.html', path.join(output, 'dist/') + '/', target + '/dist/']);
    await rsync(['--backup', '--backup-dir=previous-renderer', '--delay-updates',
      path.join(candidate, 'published-index.html'), path.join(candidate, 'build-status.json'), target + '/']);
  } finally {
    await fs.rm(candidate, { recursive: true, force: true });
  }
}

async function main() {
  const target = process.argv[2];
  if (process.argv.length !== 3 ||
      !/^[a-zA-Z0-9_-]+@[a-zA-Z0-9.-]+:\/Users\/[a-zA-Z0-9_-]+\/\.aglit-ai\/pipelines\/private-dev-renderer-20261102$/.test(target ?? '')) {
    throw Error('Specify the original private renderer host and output directory');
  }

  await start();
  let published = null;
  for (;;) {
    try {
      const status = JSON.parse(await fs.readFile(path.join(output, 'build-status.json'), 'utf8'));
      if (status.buildState === 'ready' && status.indexSha256 !== published) {
        const html = await fs.readFile(path.join(output, 'published-index.html'));
        if (hash(html) === status.indexSha256) {
          await publish(target, status, html);
          published = status.indexSha256;
          console.log('[Private renderer] Activated remote bundle', published);
        }
      }
    } catch (error) {
      console.error('[Private renderer] Remote publication will retry:', error.message);
    }
    await delay(2000);
  }
}

main().catch(error => {
  console.error(error.message);
  process.exit(1);
});

