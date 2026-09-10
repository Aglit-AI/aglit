/// <reference types="jest" />

import {
  AGLIT_TERMINAL_PROMPT_MARKER,
  buildShellBootstrapFiles,
  detectTerminalShellKind,
  getBootstrapShellArgs,
  getTerminalClearLineSequence,
} from './terminal-shell-bootstrap';

describe('terminal-shell-bootstrap', () => {
  it('detects common interactive shells', () => {
    expect(detectTerminalShellKind('/bin/zsh', 'darwin')).toBe('zsh');
    expect(detectTerminalShellKind('/bin/bash', 'linux')).toBe('bash');
    expect(detectTerminalShellKind('/opt/homebrew/bin/fish', 'darwin')).toBe('fish');
    expect(detectTerminalShellKind('powershell.exe', 'win32')).toBe('powershell');
    expect(detectTerminalShellKind('cmd.exe', 'win32')).toBe('cmd');
  });

  it('returns shell-specific bootstrap args when supported', () => {
    expect(getBootstrapShellArgs('bash')).toEqual(['--rcfile', 'bashrc', '-i']);
    expect(getBootstrapShellArgs('zsh')).toEqual(['-l']);
    expect(getBootstrapShellArgs('fish')).toEqual(['-l']);
    expect(getBootstrapShellArgs('sh')).toBeNull();
    expect(getBootstrapShellArgs('powershell')).toEqual(['-NoLogo', '-NoExit', '-ExecutionPolicy', 'Bypass', '-File', 'bootstrap.ps1']);
  });

  it('uses Windows console line cancellation without changing Unix shell input', () => {
    expect(getTerminalClearLineSequence('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe', 'win32')).toBe('\u001b[1;5H\u001b[1;5F');
    expect(getTerminalClearLineSequence('cmd.exe', 'win32')).toBe('\u001b[1;5H\u001b[1;5F');
    expect(getTerminalClearLineSequence('/bin/zsh', 'darwin')).toBe('\u0015');
    expect(getTerminalClearLineSequence('bash.exe', 'win32')).toBe('\u0015');
  });

  it('wraps actual PowerShell read-line and prompt execution to report lifecycle and exit status', () => {
    const [file] = buildShellBootstrapFiles('powershell');
    expect(file.relativePath).toBe('bootstrap.ps1');
    expect(file.content).toContain('$line = & $global:__aglitOriginalReadLine');
    expect(file.content).toContain('$succeeded = $?');
    expect(file.content).toContain('$global:LASTEXITCODE = 0');
    expect(file.content).toContain('"]133;D;" + $code');
    expect(file.content).toContain('& $global:__aglitOriginalPrompt');
  });

  it('builds zsh bootstrap files with completion and autosuggestion hooks', () => {
    const files = buildShellBootstrapFiles('zsh');
    const zshrc = files.find(file => file.relativePath === '.zshrc');

    expect(files.map(file => file.relativePath)).toEqual(
      expect.arrayContaining(['.zshenv', '.zprofile', '.zshrc', '.zlogin'])
    );
    expect(zshrc?.content).toContain('compinit -i');
    expect(zshrc?.content).toContain('_aglit_prompt_marker');
    expect(zshrc?.content).toContain('\\033]133;A\\007');
    expect(zshrc?.content).toContain('\\033]133;C\\007');
    expect(zshrc?.content).toContain('\\033]133;D;%s\\007');
    expect(zshrc?.content).toContain('preexec_functions');
    expect(zshrc?.content).toContain('line-pre-redraw');
    expect(zshrc?.content).toContain('_aglit_accept_autosuggest');
    expect(zshrc?.content).toContain('bindkey "^I" _aglit_expand_or_complete');
    expect(zshrc?.content).toContain('zsh-autosuggestions');
    expect(zshrc?.content).toContain('POSTDISPLAY="${AGLIT_AUTOSUGGEST_SUFFIX}"');
    expect(zshrc?.content).not.toContain('%F{8}');
    expect(zshrc?.content).not.toContain('%f');
  });

  it('builds bash bootstrap rc with ble.sh sourcing and readline tuning', () => {
    const files = buildShellBootstrapFiles('bash');
    expect(files).toHaveLength(1);
    expect(files[0]?.relativePath).toBe('bashrc');
    expect(files[0]?.content).toContain('source ~/.bashrc');
    expect(files[0]?.content).toContain('__aglit_prompt_marker');
    expect(files[0]?.content).toContain('\\033]133;A\\007');
    expect(files[0]?.content).toContain('\\033]133;C\\007');
    expect(files[0]?.content).toContain('\\033]133;D;%s\\007');
    expect(files[0]?.content).toContain("trap '__aglit_command_start_marker' DEBUG");
    expect(files[0]?.content).toContain('ble.sh');
    expect(files[0]?.content).toContain('completion-ignore-case');
  });

  it('exports the raw prompt marker used by the PTY lifecycle parser', () => {
    expect(AGLIT_TERMINAL_PROMPT_MARKER).toBe('\x1b]133;A\x07');
  });

  it('builds fish config that enables autosuggestions', () => {
    const files = buildShellBootstrapFiles('fish');
    expect(files).toHaveLength(1);
    expect(files[0]?.relativePath).toBe('fish/config.fish');
    expect(files[0]?.content).toContain('fish_autosuggestion_enabled 1');
  });
});
