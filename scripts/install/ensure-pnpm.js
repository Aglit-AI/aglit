#!/usr/bin/env node

/**
 * Guard against running npm / yarn commands in this repo.
 * We only support pnpm so that dependency layout stays deterministic.
 */

const { npm_execpath: execPath = '', npm_config_user_agent: userAgent = '' } = process.env;

const usingPnpm =
  execPath.includes('pnpm') ||
  userAgent.includes('pnpm') ||
  // pnpm v9+ sets npm_execpath to node and exposes PNPM_SCRIPT_SRC_DIR
  Boolean(process.env.PNPM_HOME || process.env.PNPM_SCRIPT_SRC_DIR);

if (!usingPnpm) {
  const message = [
    '🚫 This repository uses pnpm for all package management tasks.',
    '',
    'Please re-run this command with pnpm, e.g.:',
    '   pnpm install',
    '',
    'If you intended to use npm or yarn, switch to pnpm to ensure dependency',
    'layout stays consistent between local development and the bundled app.',
  ].join('\n');

  console.error(message);
  process.exit(1);
}
