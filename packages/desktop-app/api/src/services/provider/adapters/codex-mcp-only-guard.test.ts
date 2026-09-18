import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { CODEX_MCP_ONLY_GUARD } from './codex-mcp-only-guard';

describe('Codex native tool denial', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-native-denial-'));
  const env = { ...process.env, CODEX_HOME: home };
  afterAll(() => fs.rmSync(home, { recursive: true, force: true }));
  it('blocks native edits and commands while permitting MCP and image inspection', () => {
    for (const tool_name of [
      'apply_patch',
      'ApplyPatch',
      'Bash',
      'exec_command',
      'write_stdin',
      'shell',
    ]) {
      const result = spawnSync(process.execPath, ['-e', CODEX_MCP_ONLY_GUARD], {
        input: JSON.stringify({ tool_name }),
        encoding: 'utf8',
        env,
      });
      expect(result.status).toBe(0);
      expect(JSON.parse(result.stdout).hookSpecificOutput.permissionDecision).toBe('deny');
    }
    for (const tool_name of ['mcp__aglit-root-agent__p1_file', 'view_image']) {
      const result = spawnSync(process.execPath, ['-e', CODEX_MCP_ONLY_GUARD], {
        input: JSON.stringify({ tool_name }),
        encoding: 'utf8',
        env,
      });
      expect(result.status).toBe(0);
      expect(result.stdout).toBe('');
    }
    expect(
      spawnSync(process.execPath, ['-e', CODEX_MCP_ONLY_GUARD], {
        input: 'malformed',
        encoding: 'utf8',
      }).status
    ).not.toBe(0);
  });
});
