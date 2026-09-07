import fs from 'fs';
import path from 'path';

export const CODEX_NATIVE_SEARCH_ENV = 'AGLIT_CODEX_NATIVE_SEARCH_ENABLED';
export const CODEX_NATIVE_SEARCH_HOOK_FILENAME = 'native-search-guard.cjs';

export type CodexNativeSearchRequest =
  | {
      action: 'search_paths';
      file_pattern: string;
      path?: string;
      case_sensitive: boolean;
      max_results?: number;
      hidden?: boolean;
    }
  | {
      action: 'search_content';
      pattern: string;
      path?: string;
      glob?: string;
      type?: string;
      case_sensitive: boolean;
      max_results?: number;
      context_lines?: number;
      hidden?: boolean;
    };

type ParsedNativeSearch = {
  argv: string[];
  request: CodexNativeSearchRequest;
  rootPath?: string;
};

const VALUE_FLAGS = new Map<string, 'glob' | 'type' | 'max' | 'context'>([
  ['-g', 'glob'],
  ['--glob', 'glob'],
  ['-t', 'type'],
  ['--type', 'type'],
  ['-m', 'max'],
  ['--max-count', 'max'],
  ['-C', 'context'],
  ['--context', 'context'],
  ['-A', 'context'],
  ['--after-context', 'context'],
  ['-B', 'context'],
  ['--before-context', 'context'],
]);

const PASS_THROUGH_FLAGS = new Set([
  '-n',
  '--line-number',
  '-l',
  '--files-with-matches',
  '-c',
  '--count',
  '-F',
  '--fixed-strings',
  '--no-heading',
  '--with-filename',
  '--color=never',
]);

const CODEX_NATIVE_SEARCH_DEFAULT_IGNORE_GLOBS = [
  '!.git/',
  '!**/coverage-server/**',
  '!**/test-coverage-reports/**',
  '!**/dist/**',
  '!**/dist-dev/**',
  '!**/node_modules/**',
  '!**/.next/**',
  '!**/.turbo/**',
] as const;

const isRgExecutable = (value: string): boolean => {
  const base = path.basename(value).toLowerCase();
  return base === 'rg' || base === 'rg.exe';
};

export const tokenizeCodexNativeSearchCommand = (command: string): string[] | null => {
  if (!command.trim()) return null;
  const tokens: string[] = [];
  let token = '';
  let tokenStarted = false;
  let quote: "'" | '"' | null = null;
  let escaping = false;

  for (let index = 0; index < command.length; index += 1) {
    const char = command[index];
    if (char === '\n' || char === '\r' || char === '\0') return null;
    if (quote) {
      if (char === quote) {
        quote = null;
      } else if (quote === '"' && (char === '`' || (char === '$' && command[index + 1] === '('))) {
        return null;
      } else if (char === '\\' && quote === '"') {
        const next = command[index + 1];
        if (next !== '"' && next !== '\\') return null;
        token += next;
        index += 1;
      } else {
        token += char;
      }
      tokenStarted = true;
      continue;
    }
    if (escaping) {
      if (!/[\\\s'()]/u.test(char)) return null;
      token += char;
      tokenStarted = true;
      escaping = false;
      continue;
    }
    if (char === '\\') {
      escaping = true;
      tokenStarted = true;
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      tokenStarted = true;
      continue;
    }
    if ('$`;&|><(){}#'.includes(char)) return null;
    if (/\s/u.test(char)) {
      if (tokenStarted) {
        tokens.push(token);
        token = '';
        tokenStarted = false;
      }
      continue;
    }
    token += char;
    tokenStarted = true;
  }

  if (quote || escaping) return null;
  if (tokenStarted) tokens.push(token);
  return tokens.length > 0 ? tokens : null;
};

const parseBoundedInteger = (value: string, max: number): number | null => {
  if (!/^\d+$/u.test(value)) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= 0 && parsed <= max ? parsed : null;
};

const escapeFixedSearchPattern = (value: string): string =>
  value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');

export const parseCodexNativeSearchCommand = (command: string): ParsedNativeSearch | null => {
  let argv = tokenizeCodexNativeSearchCommand(command);
  if (
    argv?.length === 3 &&
    ['sh', 'bash', 'zsh'].includes(path.basename(argv[0]).toLowerCase()) &&
    argv[1] === '-c'
  ) {
    argv = tokenizeCodexNativeSearchCommand(argv[2]);
    if (argv) {
      const normalizedArgv = [argv[0]];
      for (let index = 1; index < argv.length; index += 1) {
        const arg = argv[index];
        const next = argv[index + 1];
        if (
          arg === '--glob' &&
          typeof next === 'string' &&
          CODEX_NATIVE_SEARCH_DEFAULT_IGNORE_GLOBS.includes(
            next as (typeof CODEX_NATIVE_SEARCH_DEFAULT_IGNORE_GLOBS)[number]
          )
        ) {
          index += 1;
          continue;
        }
        if (arg === '--max-filesize' && next === '2M') {
          index += 1;
          continue;
        }
        normalizedArgv.push(arg);
      }
      argv = normalizedArgv;
    }
  }
  if (!argv || !isRgExecutable(argv[0])) return null;

  let filesMode = false;
  let caseSensitive = true;
  let fixedStrings = false;
  let hidden = false;
  let glob: string | undefined;
  let fileType: string | undefined;
  let maxResults: number | undefined;
  let contextLines: number | undefined;
  let positionalOnly = false;
  const positionals: string[] = [];

  for (let index = 1; index < argv.length; index += 1) {
    const arg = argv[index];
    if (positionalOnly) {
      positionals.push(arg);
      continue;
    }
    if (arg === '--') {
      positionalOnly = true;
      continue;
    }
    if (arg === '--files') {
      filesMode = true;
      continue;
    }
    if (arg === '-i' || arg === '--ignore-case') {
      caseSensitive = false;
      continue;
    }
    if (arg === '--hidden') {
      hidden = true;
      continue;
    }
    if (arg === '-F' || arg === '--fixed-strings') {
      fixedStrings = true;
      continue;
    }
    if (PASS_THROUGH_FLAGS.has(arg)) continue;

    const equalsMatch = arg.match(
      /^(--glob|--type|--max-count|--context|--after-context|--before-context)=(.*)$/u
    );
    const flag = equalsMatch?.[1] ?? arg;
    const valueKind = VALUE_FLAGS.get(flag);
    if (valueKind) {
      const value = equalsMatch?.[2] ?? argv[index + 1];
      if (value === undefined || (!equalsMatch && value.startsWith('-'))) return null;
      if (!equalsMatch) index += 1;
      if (valueKind === 'glob') {
        if (glob !== undefined || !value) return null;
        glob = value;
      } else if (valueKind === 'type') {
        if (fileType !== undefined || !/^[A-Za-z0-9_+-]+$/u.test(value)) return null;
        fileType = value;
      } else if (valueKind === 'max') {
        const parsed = parseBoundedInteger(value, 1000);
        if (parsed === null) return null;
        maxResults = parsed;
      } else {
        const parsed = parseBoundedInteger(value, 100);
        if (parsed === null) return null;
        contextLines = Math.max(contextLines ?? 0, parsed);
      }
      continue;
    }

    if (arg.startsWith('-')) return null;
    positionals.push(arg);
  }

  if (positionals.length > (filesMode ? 1 : 2)) return null;
  if (filesMode) {
    const rootPath = positionals[0];
    return {
      argv,
      rootPath,
      request: {
        action: 'search_paths',
        file_pattern: glob || '*',
        ...(rootPath ? { path: rootPath } : {}),
        case_sensitive: caseSensitive,
        ...(maxResults !== undefined ? { max_results: maxResults } : {}),
        ...(hidden ? { hidden: true } : {}),
      },
    };
  }

  const pattern = positionals[0];
  if (!pattern) return null;
  const rootPath = positionals[1];
  return {
    argv,
    rootPath,
    request: {
      action: 'search_content',
      pattern: fixedStrings ? escapeFixedSearchPattern(pattern) : pattern,
      ...(rootPath ? { path: rootPath } : {}),
      ...(glob ? { glob } : {}),
      ...(fileType ? { type: fileType } : {}),
      case_sensitive: caseSensitive,
      ...(maxResults !== undefined ? { max_results: maxResults } : {}),
      ...(contextLines !== undefined ? { context_lines: contextLines } : {}),
      ...(hidden ? { hidden: true } : {}),
    },
  };
};

export const resolveCodexNativeSearchBinary = (envPath = process.env.PATH ?? ''): string | null => {
  const executableNames = process.platform === 'win32' ? ['rg.exe', 'rg.cmd', 'rg.bat'] : ['rg'];
  for (const directory of envPath.split(path.delimiter).filter(Boolean)) {
    for (const executableName of executableNames) {
      const candidate = path.resolve(directory, executableName);
      try {
        fs.accessSync(candidate, fs.constants.X_OK);
        return fs.realpathSync(candidate);
      } catch {
        // Continue to the next PATH entry.
      }
    }
  }
  return null;
};

export const isPathInsideRoot = (candidatePath: string, rootPath: string): boolean => {
  const relative = path.relative(rootPath, candidatePath);
  return (
    relative === '' ||
    (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative))
  );
};

export const buildCodexNativeSearchGuardSource = (params: {
  rgPath: string;
  workspacePath: string;
  memoryPath?: string;
}): string =>
  `
'use strict';
const fs = require('fs');
const path = require('path');
const RG_PATH = ${JSON.stringify(params.rgPath)};
const WORKSPACE_PATH = ${JSON.stringify(params.workspacePath)};
const MEMORY_PATH = ${JSON.stringify(params.memoryPath ?? null)};
const deny = reason => process.stdout.write(JSON.stringify({hookSpecificOutput:{hookEventName:'PreToolUse',permissionDecision:'deny',permissionDecisionReason:reason}}));
const allow = command => process.stdout.write(JSON.stringify({hookSpecificOutput:{hookEventName:'PreToolUse',permissionDecision:'allow',updatedInput:{command}}}));
const tokenize = command => {
  const tokens=[]; let token=''; let started=false; let quoteChar=null; let escaping=false;
  for (let i=0;i<command.length;i+=1) {
    const ch=command[i];
    if (ch==='\\n'||ch==='\\r'||ch==='\\0') return null;
    if (quoteChar) {
      if (ch===quoteChar) quoteChar=null;
      else if (quoteChar==='"'&&(ch.charCodeAt(0)===96||(ch==='$'&&command[i+1]==='('))) return null;
      else if (ch==='\\\\'&&quoteChar==='"') { const next=command[i+1]; if (next!=='"'&&next!=='\\\\') return null; token+=next; i+=1; }
      else token+=ch;
      started=true; continue;
    }
    if (escaping) { if (!(ch==='\\\\'||ch==="'"||ch==='('||ch===')'||/\\s/u.test(ch))) return null; token+=ch; started=true; escaping=false; continue; }
    if (ch==='\\\\') { escaping=true; started=true; continue; }
    if (ch==="'"||ch==='"') { quoteChar=ch; started=true; continue; }
    if (ch.charCodeAt(0)===96||'$;&|><(){}#'.includes(ch)) return null;
    if (/\\s/u.test(ch)) { if (started) { tokens.push(token); token=''; started=false; } continue; }
    token+=ch; started=true;
  }
  if (quoteChar||escaping) return null;
  if (started) tokens.push(token);
  return tokens.length ? tokens : null;
};
const valueFlags=new Set(['-g','--glob','-t','--type','-m','--max-count','-C','--context','-A','--after-context','-B','--before-context']);
const passFlags=new Set(['-n','--line-number','-l','--files-with-matches','-c','--count','-F','--fixed-strings','--no-heading','--with-filename','--color=never','--files','-i','--ignore-case','--hidden']);
const defaultIgnoreGlobs=${JSON.stringify(CODEX_NATIVE_SEARCH_DEFAULT_IGNORE_GLOBS)};
const SQ=String.fromCharCode(39); const DQ=String.fromCharCode(34);
const quote = value => SQ + value.split(SQ).join(SQ+DQ+SQ+DQ+SQ) + SQ;
const inside = (candidate, root) => { const rel=path.relative(root,candidate); return rel===''||(!rel.startsWith('..'+path.sep)&&rel!=='..'&&!path.isAbsolute(rel)); };
try {
  const input=JSON.parse(fs.readFileSync(0,'utf8'));
  if (input.tool_name!=='Bash') { deny('Only the Bash hook path is supported.'); process.exit(0); }
  const command=input && input.tool_input && input.tool_input.command;
  if (typeof command!=='string') { deny('Native search requires a string command.'); process.exit(0); }
  const argv=tokenize(command);
  if (!argv || !['rg','rg.exe'].includes(path.basename(argv[0]).toLowerCase())) { deny('Only direct ripgrep repository searches are allowed.'); process.exit(0); }
  let positionalOnly=false; const positionals=[];
  for (let i=1;i<argv.length;i+=1) {
    const arg=argv[i];
    if (positionalOnly) { positionals.push(arg); continue; }
    if (arg==='--') { positionalOnly=true; continue; }
    if (passFlags.has(arg)) continue;
    const match=arg.match(/^(--glob|--type|--max-count|--context|--after-context|--before-context)=(.*)$/u);
    const flag=match ? match[1] : arg;
    if (valueFlags.has(flag)) {
      const value=match ? match[2] : argv[++i];
      if (typeof value!=='string'||!value||(!match&&value.startsWith('-'))) { deny('Native search received an invalid option value.'); process.exit(0); }
      if ((flag==='-m'||flag==='--max-count')&&!/^\\d{1,4}$/u.test(value)) { deny('Native search max-count must be bounded.'); process.exit(0); }
      if (['-C','--context','-A','--after-context','-B','--before-context'].includes(flag)&&!/^\\d{1,3}$/u.test(value)) { deny('Native search context must be bounded.'); process.exit(0); }
      if ((flag==='-t'||flag==='--type')&&!/^[A-Za-z0-9_+-]+$/u.test(value)) { deny('Native search type is invalid.'); process.exit(0); }
      continue;
    }
    if (arg.startsWith('-')) { deny('Native search option is not allowlisted.'); process.exit(0); }
    positionals.push(arg);
  }
  const filesMode=argv.includes('--files');
  if (positionals.length>(filesMode?1:2)||(!filesMode&&positionals.length===0)) { deny('Native search accepts one pattern and at most one repository root.'); process.exit(0); }
  const rootToken=filesMode?positionals[0]:positionals[1];
  const cwd=fs.realpathSync(input.cwd||WORKSPACE_PATH);
  const workspace=fs.realpathSync(WORKSPACE_PATH);
  const roots=[workspace];
  if (MEMORY_PATH) roots.push(fs.realpathSync(MEMORY_PATH));
  const authorized = candidate => roots.some(root => inside(candidate,root));
  if (!authorized(cwd)) { deny('Native search cwd is outside the authorized workspace.'); process.exit(0); }
  if (rootToken) {
    if ([...rootToken].some(ch => '*?[]'.includes(ch))) { deny('Use --glob for file patterns; positional roots must be concrete paths.'); process.exit(0); }
    const resolved=fs.realpathSync(path.resolve(cwd,rootToken));
    if (!authorized(resolved)) { deny('Native search path is outside the authorized workspace.'); process.exit(0); }
  }
  const guardArgs=defaultIgnoreGlobs.flatMap(glob => ['--glob',glob]);
  if (!filesMode) guardArgs.push('--max-filesize','2M');
  allow([RG_PATH,...guardArgs,...argv.slice(1)].map(quote).join(' '));
} catch (error) {
  deny('Native search validation failed closed.');
}
`.trimStart();
