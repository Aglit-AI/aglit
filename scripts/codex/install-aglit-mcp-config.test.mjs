import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const scriptPath = fileURLToPath(new URL('./install-aglit-mcp-config.mjs', import.meta.url));
const repoRoot = path.resolve(path.dirname(scriptPath), '../..');
const mcpPath = path.join(
  repoRoot,
  'packages/desktop-app/dist-electron/desktop-app/standalone/mcp-stdio-server.js'
);

test('repairs orphaned MCP values nested under a Codex TUI table', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-codex-config-'));
  const configPath = path.join(tempDir, 'config.toml');
  fs.writeFileSync(
    configPath,
    `[tui.model_availability_nux]
"gpt-5.6-sol" = 2

command = "/opt/homebrew/bin/node"
args = ["${mcpPath}", "--agent-id", "root-agent"]
tool_timeout_sec = 3153600000.0

[mcp_servers."aglit".tools.p1_chat]
approval_mode = "approve"
`,
    'utf8'
  );

  const result = spawnSync(
    process.execPath,
    [
      scriptPath,
      '--config',
      configPath,
      '--mcp-path',
      mcpPath,
      '--node',
      process.execPath,
      '--server-port',
      '49117',
      '--user-data-path',
      tempDir,
    ],
    { encoding: 'utf8' }
  );
  assert.equal(result.status, 0, result.stderr);

  const repaired = fs.readFileSync(configPath, 'utf8');
  const tuiSection = repaired.match(
    /\[tui\.model_availability_nux\]([\s\S]*?)(?=\n\[[^\n]+\])/
  )?.[1];
  assert.ok(tuiSection);
  assert.doesNotMatch(tuiSection, /command|args|tool_timeout_sec/);
  assert.equal((repaired.match(/\[mcp_servers\."aglit"\]/g) || []).length, 1);
  assert.match(repaired, /\[mcp_servers\."aglit"\.tools\.p1_chat\]/);
  assert.match(repaired, /tool_timeout_sec = 3153600000/);
});

test('refuses to overwrite a Codex config with duplicate tables', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-codex-config-'));
  const configPath = path.join(tempDir, 'config.toml');
  const malformed = `[projects."/tmp/project"]
trust_level = "trusted"

[projects."/tmp/project"]
trust_level = "trusted"
`;
  fs.writeFileSync(configPath, malformed, 'utf8');

  const result = spawnSync(
    process.execPath,
    [
      scriptPath,
      '--config',
      configPath,
      '--mcp-path',
      mcpPath,
      '--node',
      process.execPath,
      '--server-port',
      '49117',
      '--user-data-path',
      tempDir,
    ],
    { encoding: 'utf8' }
  );

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /duplicate TOML table/);
  assert.equal(fs.readFileSync(configPath, 'utf8'), malformed);
  assert.equal(
    fs.readdirSync(tempDir).some(name => name.startsWith('config.toml.tmp-')),
    false
  );
});
