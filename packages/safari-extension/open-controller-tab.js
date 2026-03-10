#!/usr/bin/env node

const { execFileSync } = require('node:child_process');

const statePlist =
  process.env.AGLIT_SAFARI_STATE_PLIST ||
  `${process.env.HOME}/Library/Containers/com.apple.Safari/Data/Library/WebKit/WebExtensions/Default/ai.agli.Aglit-Safari.Extension (8DVJD3J343)/State.plist`;

function readLastSeenBaseUrl() {
  const raw = execFileSync('plutil', ['-extract', 'LastSeenBaseURL', 'raw', statePlist], {
    encoding: 'utf8',
  });
  return raw.trim();
}

function main() {
  const baseUrl = readLastSeenBaseUrl();
  const url = `${baseUrl}bridge-controller.html`;
  execFileSync('open', ['-a', 'Safari', url], { stdio: 'inherit' });
  process.stdout.write(`${url}\n`);
}

main();
