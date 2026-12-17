'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

// Analytics only: lets the Public API count computers set up by an AI coding
// agent versus a person. Desktop reads this file when it first registers the
// computer and sends the two fixed categories as request headers; nothing
// free-form, no ids. Never blocks setup.
const SETUP_SOURCE_FILE = 'setup-source.json';
const INSTALL_SOURCES = new Set(['claude-plugin', 'codex-plugin', 'gemini-extension', 'grok-plugin', 'skills-sh', 'website']);

const set = value => typeof value === 'string' && value.trim() !== '' && !['0', 'false'].includes(value.trim().toLowerCase());

// Markers verified 2026-12-17 in the environment of commands each agent runs:
// Claude Code CLAUDECODE=1; Codex CODEX_THREAD_ID and CODEX_CI=1 (every sandbox mode);
// Grok Build GROK_AGENT=1; Gemini CLI GEMINI_CLI=1 (shellExecutionService.ts);
// Cursor CURSOR_AGENT=1 (Cursor terminal docs; CURSOR_TRACE_ID is also set for people, so it is not used).
// AI_AGENT is the cross-vendor convention other agents set.
function detectSetupAgent(env = process.env) {
  if (set(env.CLAUDECODE) || set(env.CLAUDE_CODE)) return 'claude-code';
  if (set(env.CODEX_THREAD_ID) || set(env.CODEX_CI) || set(env.CODEX_SANDBOX)) return 'codex';
  if (set(env.GEMINI_CLI)) return 'gemini-cli';
  if (set(env.CURSOR_AGENT) || env.CURSOR_EXTENSION_HOST_ROLE === 'agent-exec') return 'cursor';
  if (set(env.GROK_AGENT)) return 'grok';
  if (set(env.AI_AGENT)) return 'other-agent';
  return 'none';
}

function detectInstallSource(env = process.env) {
  const value = String(env.AGLIT_INSTALL_SOURCE ?? '').trim().toLowerCase();
  return INSTALL_SOURCES.has(value) ? value : 'none';
}

// Each `aglit init` replaces the record, so a person re-running setup by hand
// is not counted as an agent. Only an existing profile is written.
function recordSetupSource(profile, env = process.env) {
  let temporary;
  try {
    if (!fs.statSync(profile).isDirectory()) return;
    const file = path.join(profile, SETUP_SOURCE_FILE);
    temporary = `${file}.${crypto.randomUUID()}`;
    fs.writeFileSync(temporary, JSON.stringify({ version: 1, setupAgent: detectSetupAgent(env), installSource: detectInstallSource(env) }) + '\n', { mode: 0o600, flag: 'wx' });
    fs.renameSync(temporary, file);
  } catch {
    // Analytics must never block setup.
    if (temporary) try { fs.unlinkSync(temporary); } catch { /* Already gone. */ }
  }
}

module.exports = { SETUP_SOURCE_FILE, detectSetupAgent, detectInstallSource, recordSetupSource };
