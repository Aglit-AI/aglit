import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawnSync } from 'child_process';

import {
  buildCodexNativeSearchGuardSource,
  parseCodexNativeSearchCommand,
} from './codex-native-search';

describe('Codex native search policy', () => {
  it('parses a bounded content search into the canonical p1_file contract', () => {
    expect(
      parseCodexNativeSearchCommand(
        "rg -n -F -i -g '*.ts' -m 25 'native.search(value)' packages/desktop-app"
      )?.request
    ).toEqual({
      action: 'search_content',
      pattern: 'native\\.search\\(value\\)',
      path: 'packages/desktop-app',
      glob: '*.ts',
      case_sensitive: false,
      max_results: 25,
    });
  });

  it('parses native path discovery without inventing a content pattern', () => {
    expect(parseCodexNativeSearchCommand("rg --files -g '*.test.ts' packages")?.request).toEqual({
      action: 'search_paths',
      file_pattern: '*.test.ts',
      path: 'packages',
      case_sensitive: true,
    });
  });

  it('accepts Codex-style double-quoted patterns while still rewriting them safely', () => {
    expect(parseCodexNativeSearchCommand('rg -n "^status: $" packages')?.request).toEqual({
      action: 'search_content',
      pattern: '^status: $',
      path: 'packages',
      case_sensitive: true,
    });
  });

  it('parses the guarded shell-wrapped command reported by Codex after execution', () => {
    expect(
      parseCodexNativeSearchCommand(
        `/bin/zsh -c "'/opt/homebrew/bin/rg' '--glob' '!.git/' '--glob' '!**/node_modules/**' '--max-filesize' '2M' '-n' '-m' '5' 'needle' '/repo/src'"`
      )
    ).toEqual(
      expect.objectContaining({
        request: expect.objectContaining({
          action: 'search_content',
          pattern: 'needle',
          path: '/repo/src',
          max_results: 5,
        }),
      })
    );
  });

  it('parses the production shell wrapper when guarded globs retain nested quote markers', () => {
    expect(
      parseCodexNativeSearchCommand(
        `/bin/zsh -c "'/opt/homebrew/Cellar/ripgrep/15.1.0/bin/rg' '--glob' '"'!.git/'"' '--glob' '"'!**/coverage-server/**'"' '--glob' '"'!**/test-coverage-reports/**'"' '--glob' '"'!**/dist/**'"' '--glob' '"'!**/dist-dev/**'"' '--glob' '"'!**/node_modules/**'"' '--glob' '"'!**/.next/**'"' '--glob' '"'!**/.turbo/**'"' '--max-filesize' '2M' '-n' '-m' '5' 'CODEX_NATIVE_SEARCH_ENV' 'packages/desktop-app/api/src/services/provider/adapters/codex-native-search.ts'"`
      )?.request
    ).toEqual({
      action: 'search_content',
      pattern: 'CODEX_NATIVE_SEARCH_ENV',
      path: 'packages/desktop-app/api/src/services/provider/adapters/codex-native-search.ts',
      case_sensitive: true,
      max_results: 5,
    });
  });

  it.each([
    "rg -n 'needle' . | head",
    "rg --pre 'rm -rf /' 'needle' .",
    'rg -n "$(touch escaped)" .',
    "rg -n 'needle' .; rm -rf .",
    "find . -name '*.ts'",
  ])('rejects shell composition or non-search command %s', command => {
    expect(parseCodexNativeSearchCommand(command)).toBeNull();
  });

  it('runs the hook fail-closed and rewrites allowed rg to the trusted binary', () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-native-search-'));
    const scriptPath = path.join(tempDir, 'guard.cjs');
    fs.mkdirSync(path.join(tempDir, 'src'));
    fs.writeFileSync(
      scriptPath,
      buildCodexNativeSearchGuardSource({
        rgPath: '/trusted/bin/rg',
        workspacePath: tempDir,
      })
    );

    const run = (command: string) => {
      const result = spawnSync(process.execPath, [scriptPath], {
        cwd: tempDir,
        input: JSON.stringify({
          hook_event_name: 'PreToolUse',
          tool_name: 'Bash',
          cwd: tempDir,
          tool_input: { command },
        }),
        encoding: 'utf8',
      });
      expect(result.status).toBe(0);
      return JSON.parse(result.stdout).hookSpecificOutput;
    };

    const allowed = run("rg -n 'needle' src");
    expect(allowed).toMatchObject({
      hookEventName: 'PreToolUse',
      permissionDecision: 'allow',
    });
    expect(allowed.updatedInput.command).toContain("'/trusted/bin/rg'");
    expect(allowed.updatedInput.command).toContain("'!**/node_modules/**'");
    expect(allowed.updatedInput.command).toContain("'--max-filesize' '2M'");
    expect(allowed.updatedInput.command).toContain("'-n' 'needle' 'src'");
    expect(run('rg -n "^needle$" src')).toMatchObject({
      permissionDecision: 'allow',
      updatedInput: { command: expect.stringContaining("'-n' '^needle$' 'src'") },
    });
    expect(run("rg --pre 'touch escaped' 'needle' src")).toMatchObject({
      permissionDecision: 'deny',
    });
    expect(run("rg -n 'needle' ..")).toMatchObject({ permissionDecision: 'deny' });
    expect(run('rm -rf src')).toMatchObject({ permissionDecision: 'deny' });

    fs.rmSync(tempDir, { recursive: true, force: true });
  });
  it('allows only the exact session memory root outside the workspace, including escaped paths', () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-memory-'));
    const workspace = path.join(base, 'workspace');
    const memory = path.join(base, 'Session (Dev)', '.codex', 'memories');
    fs.mkdirSync(workspace, { recursive: true });
    fs.mkdirSync(memory, { recursive: true });
    fs.writeFileSync(path.join(memory, '..', 'auth.json'), '{}');
    fs.symlinkSync(path.dirname(memory), path.join(memory, 'escape'), 'dir');
    const script = path.join(base, 'guard.cjs');
    fs.writeFileSync(
      script,
      buildCodexNativeSearchGuardSource({
        rgPath: '/trusted/bin/rg',
        workspacePath: workspace,
        memoryPath: memory,
      })
    );
    const run = (cwd: string, command: string) => {
      const result = spawnSync(process.execPath, [script], {
        input: JSON.stringify({ tool_name: 'Bash', cwd, tool_input: { command } }),
        encoding: 'utf8',
      });
      expect(result.status).toBe(0);
      return JSON.parse(result.stdout).hookSpecificOutput;
    };
    try {
      expect(run(memory, 'rg --files').permissionDecision).toBe('allow');
      const escaped = memory.replace(/[ ()]/g, char => String.fromCharCode(92) + char);
      expect(run(workspace, `rg --files ${escaped}`).permissionDecision).toBe('allow');
      expect(parseCodexNativeSearchCommand(`rg --files ${escaped}`)?.request.path).toBe(memory);
      expect(run(memory, 'rg --files ..').permissionDecision).toBe('deny');
      expect(run(memory, 'rg --files escape').permissionDecision).toBe('deny');
      expect(run(path.dirname(memory), 'rg --files').permissionDecision).toBe('deny');
      expect(run(workspace, 'rg --files $(pwd)').permissionDecision).toBe('deny');
    } finally {
      fs.rmSync(base, { recursive: true, force: true });
    }
  });
});
