import fs from 'fs';
import path from 'path';
import { PathManager } from '../../../utils/path-manager';

/**
 * Read-only native Codex mode. Codex keeps its own `view_image` and shell tools; this
 * PreToolUse guard admits only direct, non-chained read commands and rewrites them to
 * absolute binaries. Writes and every other command stay on the role-checked Aglit tools.
 */
export const CODEX_NATIVE_READ_HOOK_FILENAME = 'native-read-guard.cjs';

const READ_COMMANDS = ['cat', 'head', 'tail', 'sed', 'wc', 'ls', 'nl', 'du'] as const;
const SYSTEM_BIN_DIRECTORIES = ['/bin', '/usr/bin'];

const RG_DEFAULT_IGNORE_GLOBS = [
  '!.git/',
  '!**/node_modules/**',
  '!**/dist/**',
  '!**/dist-dev/**',
  '!**/.next/**',
  '!**/.turbo/**',
  '!**/coverage-server/**',
  '!**/test-coverage-reports/**',
] as const;

const executableIn = (directories: string[], name: string): string | null => {
  for (const directory of directories) {
    const candidate = path.resolve(directory, name);
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      return fs.realpathSync(candidate);
    } catch {
      // Continue to the next directory.
    }
  }
  return null;
};

/** Codex's launcher puts its vendored `codex-path/rg` on PATH; use it when PATH has none. */
const codexVendoredRipgrep = (): string | null => {
  try {
    const openai = path.dirname(path.dirname(path.dirname(PathManager.getCodexCliPath())))
      .replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`);
    for (const pkg of fs.readdirSync(openai).filter(name => name.startsWith('codex-'))) {
      const vendor = path.join(openai, pkg, 'vendor');
      for (const triple of fs.readdirSync(vendor)) {
        const found = executableIn([path.join(vendor, triple, 'codex-path')], 'rg');
        if (found) return found;
      }
    }
  } catch {
    // No vendored ripgrep; rg stays unavailable in the read-only shell.
  }
  return null;
};

export const resolveCodexRipgrepBinary = (envPath = process.env.PATH ?? ''): string | null =>
  executableIn(envPath.split(path.delimiter).filter(Boolean), 'rg') ?? codexVendoredRipgrep();

/** POSIX hosts only: the guard parses POSIX command lines, not PowerShell. */
export const resolveCodexNativeReadBinaries = (): Record<string, string> | null => {
  if (process.platform === 'win32') return null;
  const binaries: Record<string, string> = {};
  for (const name of READ_COMMANDS) {
    const resolved = executableIn(SYSTEM_BIN_DIRECTORIES, name);
    if (!resolved) return null;
    binaries[name] = resolved;
  }
  const rg = resolveCodexRipgrepBinary();
  if (rg) binaries.rg = rg;
  return binaries;
};

export const buildCodexNativeReadGuardSource = (binaries: Record<string, string>): string =>
  `
'use strict';
const fs = require('fs');
const path = require('path');
const BIN = ${JSON.stringify(binaries)};
const RG_IGNORE = ${JSON.stringify(RG_DEFAULT_IGNORE_GLOBS)};
const HINT = 'The native shell is read-only: run one direct rg, cat, head, tail, sed -n, wc, ls, nl or du command (no pipes, redirects, chaining or cd; set workdir instead). Use Aglit tools for anything else.';
const out = value => { process.stdout.write(JSON.stringify({hookSpecificOutput:{hookEventName:'PreToolUse',...value}})); process.exit(0); };
const deny = reason => out({permissionDecision:'deny',permissionDecisionReason:reason || HINT});
const tokenize = command => {
  const tokens=[]; let token=''; let started=false; let quoteChar=null; let escaping=false;
  for (let i=0;i<command.length;i+=1) {
    const ch=command[i];
    if (ch==='\\n'||ch==='\\r'||ch==='\\0') return null;
    if (quoteChar) {
      if (ch===quoteChar) quoteChar=null;
      else if (quoteChar==='"'&&(ch.charCodeAt(0)===96||ch==='$')) return null;
      else if (ch==='\\\\'&&quoteChar==='"') { const next=command[i+1]; if (next!=='"'&&next!=='\\\\') return null; token+=next; i+=1; }
      else token+=ch;
      started=true; continue;
    }
    if (escaping) { if (!(ch==='\\\\'||ch==="'"||ch==='('||ch===')'||/\\s/u.test(ch))) return null; token+=ch; started=true; escaping=false; continue; }
    if (ch==='\\\\') { escaping=true; started=true; continue; }
    if (ch==="'"||ch==='"') { quoteChar=ch; started=true; continue; }
    if (ch.charCodeAt(0)===96||'$;&|><(){}#~'.includes(ch)) return null;
    if (/\\s/u.test(ch)) { if (started) { tokens.push(token); token=''; started=false; } continue; }
    token+=ch; started=true;
  }
  if (quoteChar||escaping) return null;
  if (started) tokens.push(token);
  return tokens.length ? tokens : null;
};
const SQ=String.fromCharCode(39); const DQ=String.fromCharCode(34);
const quote = value => SQ + value.split(SQ).join(SQ+DQ+SQ+DQ+SQ) + SQ;
// Flags each command may take. Operands are file paths and are only ever read.
const FLAGS = {
  cat: /^-[nbsv]+$/u,
  head: /^-(?:[nc]\\d*|\\d+)$/u,
  tail: /^-(?:[nc]\\+?\\d*|\\d+)$/u,
  wc: /^-[lwcm]+$/u,
  ls: /^-[1aAlhRtrSdFp]+$/u,
  nl: /^-(?:b[atn]|n(?:ln|rn|rz)|w\\d+|v\\d+|s)$/u,
  du: /^-(?:[shkmcx]+|d\\d{1,2})$/u,
};
const RG_VALUE = new Set(['-g','--glob','-t','--type','-m','--max-count','-C','--context','-A','--after-context','-B','--before-context']);
const RG_PASS = new Set(['-n','--line-number','-l','--files-with-matches','-c','--count','-F','--fixed-strings','--no-heading','--with-filename','--color=never','--files','-i','--ignore-case','-S','--smart-case','-w','--word-regexp','-v','--invert-match','-o','--only-matching','--hidden','-u','--no-ignore']);
const SED_SCRIPT = /^(?:(?:\\d+|\\$)(?:,(?:\\d+|\\$))?p;?)+$/u;
const checkRg = args => {
  for (let i=0;i<args.length;i+=1) {
    const arg=args[i];
    if (arg==='--') return;
    if (RG_PASS.has(arg) || !arg.startsWith('-')) continue;
    const match=arg.match(/^(--glob|--type|--max-count|--context|--after-context|--before-context)=(.*)$/u);
    const flag=match ? match[1] : arg;
    if (!RG_VALUE.has(flag)) deny('rg option ' + arg + ' is not allowed in the read-only shell.');
    const value=match ? match[2] : args[++i];
    if (typeof value!=='string'||!value) deny('rg option ' + flag + ' needs a value.');
    if (/^-(m|-max-count)$/u.test(flag)&&!/^\\d{1,4}$/u.test(value)) deny('rg --max-count must be a bounded number.');
    if (/^-([CAB]|-(after-|before-)?context)$/u.test(flag)&&!/^\\d{1,3}$/u.test(value)) deny('rg context must be a bounded number.');
  }
};
const check = (name, args) => {
  if (name==='rg') return checkRg(args);
  let operands=0; let only=false;
  for (let i=0;i<args.length;i+=1) {
    const arg=args[i];
    if (only||arg==='-'||!arg.startsWith('-')) { operands+=1; continue; }
    if (arg==='--') { only=true; continue; }
    if (name==='sed') {
      if (i!==0||arg!=='-n'||!SED_SCRIPT.test(args[1]||'')) deny('Only sed -n with line-range print scripts (for example sed -n 10,40p file) is allowed.');
      i+=1; continue;
    }
    if (name==='du'&&arg==='-d') {
      if (!/^\\d{1,2}$/u.test(args[i+1]||'')) deny('du -d needs a depth number.');
      i+=1; continue;
    }
    if ((name==='head'||name==='tail')&&(arg==='-n'||arg==='-c')) {
      if (!/^\\+?\\d+$/u.test(args[i+1]||'')) deny(name + ' ' + arg + ' needs a number.');
      i+=1; continue;
    }
    if (!FLAGS[name].test(arg)) deny(name + ' option ' + arg + ' is not allowed in the read-only shell.');
  }
  if (name==='sed'&&args[0]!=='-n') deny('Only sed -n with line-range print scripts is allowed.');
  // Without a file these read stdin and would wait forever.
  if (name!=='ls'&&name!=='du'&&operands===0) deny(name + ' needs a file path.');
};
try {
  const input=JSON.parse(fs.readFileSync(0,'utf8'));
  const toolInput=input && input.tool_input && typeof input.tool_input==='object' ? input.tool_input : {};
  const key=typeof toolInput.cmd==='string'||Array.isArray(toolInput.cmd) ? 'cmd' : 'command';
  const raw=toolInput[key];
  let argv=Array.isArray(raw) ? (raw.every(item => typeof item==='string') ? raw.slice() : null)
    : typeof raw==='string' ? tokenize(raw) : null;
  if (argv&&argv.length===3&&['sh','bash','zsh'].includes(path.basename(argv[0]))&&['-c','-lc'].includes(argv[1]))
    argv=tokenize(argv[2]);
  if (!argv||!argv.length) deny();
  const name=path.basename(argv[0]).toLowerCase();
  if (!Object.prototype.hasOwnProperty.call(BIN,name)) deny();
  const args=argv.slice(1);
  check(name,args);
  const finalArgv=[BIN[name], ...(name==='rg' ? [...RG_IGNORE.flatMap(glob => ['--glob',glob]), ...(args.includes('--files') ? [] : ['--max-filesize','2M'])] : []), ...args];
  const updated={...toolInput};
  delete updated.sandbox_permissions; delete updated.with_escalated_permissions; delete updated.justification;
  updated[key]=Array.isArray(raw) ? finalArgv : finalArgv.map(quote).join(' ');
  out({permissionDecision:'allow',updatedInput:updated});
} catch (error) {
  deny('Read-only shell validation failed closed.');
}
`.trimStart();
