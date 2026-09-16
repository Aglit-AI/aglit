export type TerminalShellKind = 'bash' | 'zsh' | 'fish' | 'powershell' | 'cmd' | 'sh' | 'unknown';

export interface ShellBootstrapFile {
  relativePath: string;
  content: string;
}

export const AGLIT_TERMINAL_PROMPT_MARKER = '\x1b]133;A\x07';
const AGLIT_TERMINAL_PROMPT_MARKER_SHELL = '\\033]133;A\\007';
const AGLIT_TERMINAL_COMMAND_START_MARKER_SHELL = '\\033]133;C\\007';
const AGLIT_TERMINAL_COMMAND_END_MARKER_SHELL = '\\033]133;D;%s\\007';

const ZSH_AUTOSUGGESTION_CANDIDATES = [
  '$HOME/.oh-my-zsh/custom/plugins/zsh-autosuggestions/zsh-autosuggestions.zsh',
  '$HOME/.zsh/zsh-autosuggestions/zsh-autosuggestions.zsh',
  '$HOME/.local/share/zsh-autosuggestions/zsh-autosuggestions.zsh',
  '/opt/homebrew/share/zsh-autosuggestions/zsh-autosuggestions.zsh',
  '/usr/local/share/zsh-autosuggestions/zsh-autosuggestions.zsh',
  '/usr/share/zsh-autosuggestions/zsh-autosuggestions.zsh',
];

const BLESH_CANDIDATES = [
  '$HOME/.local/share/blesh/ble.sh',
  '/opt/homebrew/share/blesh/ble.sh',
  '/usr/local/share/blesh/ble.sh',
  '/usr/share/blesh/ble.sh',
];

export function detectTerminalShellKind(
  shellBinary: string,
  platform: NodeJS.Platform = process.platform
): TerminalShellKind {
  const normalized = shellBinary.trim().toLowerCase();
  const basename = normalized.split(/[\\/]/).pop() || normalized;

  if (platform === 'win32') {
    if (basename.includes('powershell') || basename.includes('pwsh')) {
      return 'powershell';
    }
    if (basename === 'cmd.exe' || basename === 'cmd') {
      return 'cmd';
    }
  }

  if (basename === 'zsh') {
    return 'zsh';
  }
  if (basename === 'bash') {
    return 'bash';
  }
  if (basename === 'fish') {
    return 'fish';
  }
  if (basename === 'sh') {
    return 'sh';
  }

  return 'unknown';
}

export function getBootstrapShellArgs(shellKind: TerminalShellKind): string[] | null {
  switch (shellKind) {
    case 'powershell':
      return ['-NoLogo', '-NoExit', '-ExecutionPolicy', 'Bypass', '-File', 'bootstrap.ps1'];
    case 'bash':
      return ['--rcfile', 'bashrc', '-i'];
    case 'zsh':
      return ['-l'];
    case 'fish':
      return ['-l'];
    default:
      return null;
  }
}

export function buildShellBootstrapFiles(shellKind: TerminalShellKind): ShellBootstrapFile[] {
  switch (shellKind) {
    case 'powershell':
      return [{ relativePath: 'bootstrap.ps1', content: buildPowerShellBootstrap() }];
    case 'bash':
      return [
        {
          relativePath: 'bashrc',
          content: buildBashBootstrapRc(),
        },
      ];
    case 'zsh':
      return [
        {
          relativePath: '.zshenv',
          content: sourceIfReadable('$HOME/.zshenv'),
        },
        {
          relativePath: '.zprofile',
          content: sourceIfReadable('$HOME/.zprofile'),
        },
        {
          relativePath: '.zlogin',
          content: sourceIfReadable('$HOME/.zlogin'),
        },
        {
          relativePath: '.zshrc',
          content: buildZshBootstrapRc(),
        },
      ];
    case 'fish':
      return [
        {
          relativePath: 'fish/config.fish',
          content: buildFishBootstrapConfig(),
        },
      ];
    default:
      return [];
  }
}

export function getTerminalClearLineSequence(
  shellBinary: string,
  platform: NodeJS.Platform = process.platform
): string {
  const kind = detectTerminalShellKind(shellBinary, platform);
  // Ctrl+Home and Ctrl+End delete both sides of the Windows input line without
  // executing it or generating a new prompt. Ctrl+U can become a section sign;
  // bare Escape can form an Alt chord, and Ctrl+C emits a premature prompt.
  return kind === 'powershell' || kind === 'cmd' ? '\u001b[1;5H\u001b[1;5F' : '\u0015';
}

function buildPowerShellBootstrap(): string {
  return [
    '$__aglitPathEntries = @($env:Path, [Environment]::GetEnvironmentVariable("Path", "Machine"), [Environment]::GetEnvironmentVariable("Path", "User"))',
    '$env:Path = (($__aglitPathEntries -join ";") -split ";" | Where-Object { -not [string]::IsNullOrWhiteSpace($_) } | Select-Object -Unique) -join ";"',
    'Remove-Variable __aglitPathEntries',
    'Import-Module PSReadLine -ErrorAction Stop',
    '$global:__aglitOriginalReadLine = (Get-Item Function:\\PSConsoleHostReadLine).ScriptBlock',
    '$global:__aglitOriginalPrompt = (Get-Item Function:\\prompt).ScriptBlock',
    'function global:PSConsoleHostReadLine {',
    '  $line = & $global:__aglitOriginalReadLine',
    '  if (-not [string]::IsNullOrWhiteSpace($line)) {',
    '    $global:LASTEXITCODE = 0',
    '    [Console]::Write(([char]27 + "]133;C" + [char]7))',
    '  }',
    '  return $line',
    '}',
    'function global:prompt {',
    '  $succeeded = $?',
    '  $nativeExit = $global:LASTEXITCODE',
    '  $code = if ($succeeded) { 0 } elseif ($nativeExit) { [int]$nativeExit } else { 1 }',
    '  [Console]::Write(([char]27 + "]133;D;" + $code + [char]7 + [char]27 + "]133;A" + [char]7))',
    '  & $global:__aglitOriginalPrompt',
    '}',
    '',
  ].join('\n');
}

function sourceIfReadable(target: string): string {
  return `if [[ -r ${quoteForTest(target)} ]]; then\n  source ${quoteForTest(target)}\nfi\n`;
}

function quoteForTest(value: string): string {
  return `"${value.replace(/"/g, '\\"')}"`;
}

function buildBashBootstrapRc(): string {
  const lines = [
    '# Aglit terminal bootstrap for interactive bash sessions.',
    '[[ -r /etc/bash.bashrc ]] && source /etc/bash.bashrc',
    '[[ -r ~/.bashrc ]] && source ~/.bashrc',
    `__aglit_prompt_marker() { local __aglit_status=$?; printf '${AGLIT_TERMINAL_COMMAND_END_MARKER_SHELL}${AGLIT_TERMINAL_PROMPT_MARKER_SHELL}' "$__aglit_status"; }`,
    `__aglit_command_start_marker() { [[ "$BASH_COMMAND" == __aglit_prompt_marker* ]] && return 0; printf '${AGLIT_TERMINAL_COMMAND_START_MARKER_SHELL}'; }`,
    "trap '__aglit_command_start_marker' DEBUG",
    'if [[ -n "${PROMPT_COMMAND:-}" ]]; then',
    '  PROMPT_COMMAND="__aglit_prompt_marker; ${PROMPT_COMMAND}"',
    'else',
    '  PROMPT_COMMAND="__aglit_prompt_marker"',
    'fi',
    "bind 'set show-all-if-ambiguous on' 2>/dev/null || true",
    "bind 'set completion-ignore-case on' 2>/dev/null || true",
    "bind 'set colored-stats on' 2>/dev/null || true",
    "bind 'set visible-stats on' 2>/dev/null || true",
    'for plugin in \\',
    ...BLESH_CANDIDATES.map((candidate, index) => {
      const suffix = index === BLESH_CANDIDATES.length - 1 ? '' : ' \\';
      return `  ${quoteForTest(candidate)}${suffix}`;
    }),
    'do',
    '  if [[ -r "$plugin" ]]; then',
    '    source "$plugin"',
    "    bleopt complete_auto_complete='1' >/dev/null 2>&1 || true",
    '    break',
    '  fi',
    'done',
    '',
  ];
  return lines.join('\n');
}

function buildZshBootstrapRc(): string {
  const lines = [
    '# Aglit terminal bootstrap for interactive zsh sessions.',
    'export XDG_CACHE_HOME="${XDG_CACHE_HOME:-$HOME/.cache}"',
    'export ZSH_DISABLE_COMPFIX=true',
    '[[ -r "$HOME/.zshrc" ]] && source "$HOME/.zshrc"',
    'autoload -Uz compinit',
    'autoload -Uz add-zle-hook-widget',
    'compinit -i -d "${XDG_CACHE_HOME:-$HOME/.cache}/aglit-zcompdump-${HOST%%.*}-${ZSH_VERSION}" >/dev/null 2>&1',
    'zmodload zsh/complist >/dev/null 2>&1 || true',
    'setopt AUTO_MENU COMPLETE_IN_WORD ALWAYS_TO_END',
    "zstyle ':completion:*' menu select",
    "zstyle ':completion:*' matcher-list 'm:{a-zA-Z}={A-Za-z}'",
    `_aglit_prompt_marker() { local __aglit_status=$?; printf '${AGLIT_TERMINAL_COMMAND_END_MARKER_SHELL}${AGLIT_TERMINAL_PROMPT_MARKER_SHELL}' "$__aglit_status" }`,
    `_aglit_command_start_marker() { printf '${AGLIT_TERMINAL_COMMAND_START_MARKER_SHELL}' }`,
    'if [[ -z "${preexec_functions[(r)_aglit_command_start_marker]}" ]]; then',
    '  preexec_functions=(_aglit_command_start_marker ${preexec_functions[@]})',
    'fi',
    'if [[ -z "${precmd_functions[(r)_aglit_prompt_marker]}" ]]; then',
    '  precmd_functions=(_aglit_prompt_marker ${precmd_functions[@]})',
    'fi',
    'typeset -g AGLIT_AUTOSUGGEST_SUFFIX=""',
    'typeset -g AGLIT_AUTOSUGGEST_ACCEPTED=0',
    '_aglit_find_history_suggestion() {',
    '  emulate -L zsh',
    '  setopt localoptions noshwordsplit noksharrays',
    '  local prefix="$1"',
    '  local entry',
    '  REPLY=""',
    '  [[ -n "$prefix" ]] || return 0',
    '  while IFS= read -r entry; do',
    '    [[ -n "$entry" ]] || continue',
    '    [[ "$entry" == "$prefix"* ]] || continue',
    '    [[ "$entry" == "$prefix" ]] && continue',
    '    REPLY="${entry#$prefix}"',
    '    return 0',
    '  done < <(fc -lnr 1 2>/dev/null)',
    '  return 0',
    '}',
    '_aglit_render_autosuggest() {',
    '  emulate -L zsh',
    '  local prefix="$BUFFER"',
    '  if [[ -z "$prefix" ]] || [[ "$prefix" == *$\'\n\'* ]]; then',
    '    AGLIT_AUTOSUGGEST_SUFFIX=""',
    '    POSTDISPLAY=""',
    '    return 0',
    '  fi',
    '  _aglit_find_history_suggestion "$prefix"',
    '  AGLIT_AUTOSUGGEST_SUFFIX="$REPLY"',
    '  if [[ -n "$AGLIT_AUTOSUGGEST_SUFFIX" ]]; then',
    '    # POSTDISPLAY is literal ZLE text; prompt escapes render as visible characters.',
    '    POSTDISPLAY="${AGLIT_AUTOSUGGEST_SUFFIX}"',
    '  else',
    '    POSTDISPLAY=""',
    '  fi',
    '  return 0',
    '}',
    '_aglit_accept_autosuggest() {',
    '  emulate -L zsh',
    '  if [[ -n "$AGLIT_AUTOSUGGEST_SUFFIX" ]]; then',
    '    BUFFER+="$AGLIT_AUTOSUGGEST_SUFFIX"',
    '    CURSOR=${#BUFFER}',
    '    AGLIT_AUTOSUGGEST_ACCEPTED=1',
    '    AGLIT_AUTOSUGGEST_SUFFIX=""',
    '    POSTDISPLAY=""',
    '    zle redisplay',
    '    return 0',
    '  fi',
    '  return 1',
    '}',
    '_aglit_line_init() {',
    '  AGLIT_AUTOSUGGEST_ACCEPTED=0',
    '  _aglit_render_autosuggest',
    '}',
    '_aglit_line_finish() {',
    '  AGLIT_AUTOSUGGEST_SUFFIX=""',
    '  POSTDISPLAY=""',
    '}',
    '_aglit_line_preredraw() {',
    '  [[ "$KEYMAP" == vicmd ]] && { AGLIT_AUTOSUGGEST_SUFFIX=""; POSTDISPLAY=""; return 0; }',
    '  _aglit_render_autosuggest',
    '}',
    'add-zle-hook-widget line-init _aglit_line_init',
    'add-zle-hook-widget line-finish _aglit_line_finish',
    'add-zle-hook-widget line-pre-redraw _aglit_line_preredraw',
    'zle -A expand-or-complete _aglit_original_expand_or_complete',
    '_aglit_expand_or_complete() {',
    '  emulate -L zsh',
    '  if ! _aglit_accept_autosuggest; then',
    '    zle _aglit_original_expand_or_complete',
    '  fi',
    '}',
    'zle -N _aglit_expand_or_complete',
    'bindkey "^I" _aglit_expand_or_complete',
    'zle -A forward-char _aglit_original_forward_char',
    '_aglit_forward_char() {',
    '  emulate -L zsh',
    '  if ! _aglit_accept_autosuggest; then',
    '    zle _aglit_original_forward_char',
    '  fi',
    '}',
    'zle -N _aglit_forward_char',
    'bindkey "^[[C" _aglit_forward_char',
    'for plugin in \\',
    ...ZSH_AUTOSUGGESTION_CANDIDATES.map((candidate, index) => {
      const suffix = index === ZSH_AUTOSUGGESTION_CANDIDATES.length - 1 ? '' : ' \\';
      return `  ${quoteForTest(candidate)}${suffix}`;
    }),
    'do',
    '  if [[ -r "$plugin" ]]; then',
    '    source "$plugin"',
    '    break',
    '  fi',
    'done',
    '',
  ];
  return lines.join('\n');
}

function buildFishBootstrapConfig(): string {
  return [
    '# Aglit terminal bootstrap for interactive fish sessions.',
    'if test -r "$HOME/.config/fish/config.fish"',
    '  source "$HOME/.config/fish/config.fish"',
    'end',
    'set -g fish_greeting',
    'set -g fish_autosuggestion_enabled 1',
    '',
  ].join('\n');
}
