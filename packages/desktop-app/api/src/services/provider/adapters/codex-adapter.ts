import type { AgentConfig } from '@aglit-ai/types';
import { CODEX_MCP_ONLY_GUARD } from './codex-mcp-only-guard';
import { GLM_CODEX_TOOL_INSTRUCTIONS, isGlmModel } from './glm-codex-policy';
import { execFile } from 'child_process';
import { promisify } from 'util';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as zlib from 'zlib';
import { PathManager } from '../../../utils/path-manager';
import { materializeCodexValidationSkills } from '../../skills/skills-service';
import { isSuccessfulTerminalSystemToolResult } from '../../chat/provider-finalization-policy';

import { resolveProviderPlanInfo } from '../provider-plan-status';
import type { ProviderIdentifier } from '../provider-process-manager-service';
import { stripAnsi } from '../support/ansi-service';
import type {
  AdapterInvocationContext,
  CommandSpec,
  ConfigParams,
  EnvironmentContext,
  HostConfigParams,
  InvocationStartPayload,
  PrepareSessionContext,
  ProcessExitResult,
  ProviderEventPayload,
  ProviderAdapter,
  SanitizeArgsOptions,
  SanitizedArgs,
  StderrChunkPayload,
  StdoutChunkPayload,
  StreamEventContext,
  StreamEventResult,
} from './base-adapter';
import {
  CODEX_SUBAGENT_HANDOFF_INSTRUCTIONS,
  CODEX_SUBAGENT_MAX_DEPTH,
  CODEX_SUBAGENT_MAX_THREADS,
  resolveCodexDefaultSettings,
} from './codex-config';
import { normalizeCodexCompatibleModel } from '../codex-model-compat';
import {
  buildCodexNativeSearchGuardSource,
  CODEX_NATIVE_SEARCH_HOOK_FILENAME,
  parseCodexNativeSearchCommand,
  resolveCodexNativeSearchBinary,
} from './codex-native-search';
import { mirrorProviderNativeSearch } from './provider-native-search-mirror';
import { mirrorProviderReadTool } from './provider-read-tool-mirror';
import {
  recordDelegatedRepairProviderEvent,
  recordDelegatedRepairQuotaFailure,
} from '../../task/delegated-repair-monitor';

function ensureFileWithContent(target: string, content: string) {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, content, 'utf8');
}

const execFileAsync = promisify(execFile);

async function runGit(args: string[], cwd: string): Promise<boolean> {
  try {
    await execFileAsync('git', args, {
      cwd,
      encoding: 'utf8',
      windowsHide: true,
      timeout: 2_000,
      killSignal: 'SIGKILL',
      maxBuffer: 64 * 1024,
    });
    return true;
  } catch {
    return false;
  }
}

function writeGitObject(gitDir: string, type: 'tree' | 'commit', body: Buffer): string {
  const header = Buffer.from(`${type} ${body.length}\0`, 'utf8');
  const object = Buffer.concat([header, body]);
  const sha = crypto.createHash('sha1').update(object).digest('hex');
  const objectDir = path.join(gitDir, 'objects', sha.slice(0, 2));
  const objectPath = path.join(objectDir, sha.slice(2));
  fs.mkdirSync(objectDir, { recursive: true, mode: 0o700 });
  if (!fs.existsSync(objectPath)) {
    fs.writeFileSync(objectPath, zlib.deflateSync(object));
  }
  return sha;
}

function ensureMinimalGitBaseline(workspacePath: string): boolean {
  try {
    const gitDir = path.join(workspacePath, '.git');
    const refsHeadsDir = path.join(gitDir, 'refs', 'heads');
    fs.mkdirSync(refsHeadsDir, { recursive: true, mode: 0o700 });
    fs.mkdirSync(path.join(gitDir, 'objects', 'info'), { recursive: true, mode: 0o700 });
    fs.mkdirSync(path.join(gitDir, 'objects', 'pack'), { recursive: true, mode: 0o700 });

    const headPath = path.join(gitDir, 'HEAD');
    const headRef = 'refs/heads/main';
    fs.writeFileSync(headPath, `ref: ${headRef}\n`, 'utf8');

    const emptyTreeSha = writeGitObject(gitDir, 'tree', Buffer.alloc(0));
    const timestamp = Math.floor(Date.now() / 1000);
    const author = `Aglit Codex Session <codex-session@aglit.ai> ${timestamp} +0000`;
    const commitBody = Buffer.from(
      [
        `tree ${emptyTreeSha}`,
        `author ${author}`,
        `committer ${author}`,
        '',
        'Aglit session baseline',
        '',
      ].join('\n'),
      'utf8'
    );
    const commitSha = writeGitObject(gitDir, 'commit', commitBody);
    fs.writeFileSync(path.join(refsHeadsDir, 'main'), `${commitSha}\n`, 'utf8');

    const configPath = path.join(gitDir, 'config');
    if (!fs.existsSync(configPath)) {
      fs.writeFileSync(
        configPath,
        [
          '[core]',
          '\trepositoryformatversion = 0',
          '\tfilemode = false',
          '\tbare = false',
          '\tlogallrefupdates = true',
          '\tsymlinks = false',
          '\tignorecase = true',
          '',
        ].join('\n'),
        'utf8'
      );
    }
    return true;
  } catch (error) {
    console.warn(
      `[CodexAdapter] Failed to write fallback git baseline for Codex memories in ${workspacePath}:`,
      error
    );
    return false;
  }
}

async function ensureCodexMemoryGitBaseline(workspacePath: string): Promise<void> {
  try {
    fs.mkdirSync(workspacePath, { recursive: true, mode: 0o700 });
  } catch (error) {
    console.warn(`⚠️ [CodexAdapter] Failed to ensure workspace path ${workspacePath}:`, error);
    return;
  }

  const gitDir = path.join(workspacePath, '.git');
  // Session baselines use loose objects. Verify their local HEAD directly on repeat
  // turns instead of spawning Git twice per invocation. Packed repositories and
  // unfamiliar layouts still go through Git's normal verification below.
  try {
    const head = fs.readFileSync(path.join(gitDir, 'HEAD'), 'utf8').trim();
    const ref = head.startsWith('ref: ') ? head.slice(5) : null;
    const safeRef = ref && /^refs\/[A-Za-z0-9_./-]+$/.test(ref) && !ref.includes('..');
    const sha = safeRef ? fs.readFileSync(path.join(gitDir, ref!), 'utf8').trim() : head;
    if (
      /^[a-f0-9]{40}$/.test(sha) &&
      fs.existsSync(path.join(gitDir, 'objects', sha.slice(0, 2), sha.slice(2)))
    ) {
      return;
    }
  } catch {
    // Missing or nonstandard baselines are initialized/verified by Git below.
  }
  if (!fs.existsSync(gitDir) && !(await runGit(['init', '-q'], workspacePath))) {
    ensureMinimalGitBaseline(workspacePath);
    return;
  }

  if (await runGit(['rev-parse', '--verify', 'HEAD'], workspacePath)) {
    return;
  }

  try {
    const gitignorePath = path.join(workspacePath, '.gitignore');
    const gitignore = [
      '# Aglit session runtime state',
      '.codex-home/',
      'conversation.jsonl',
      'timeline/',
      'session-config.json',
      'prompt-debug.jsonl',
      'execution-log.jsonl',
      'artifacts/',
      'attachments/',
      'captures/',
      '',
    ].join('\n');
    if (!fs.existsSync(gitignorePath)) {
      fs.writeFileSync(gitignorePath, gitignore, 'utf8');
    }
  } catch (error) {
    console.warn(`⚠️ [CodexAdapter] Failed to write session .gitignore:`, error);
  }

  await runGit(['config', 'user.email', 'codex-session@aglit.ai'], workspacePath);
  await runGit(['config', 'user.name', 'Aglit Codex Session'], workspacePath);
  if (
    !(await runGit(
      ['commit', '--allow-empty', '-q', '-m', 'Aglit session baseline'],
      workspacePath
    ))
  ) {
    ensureMinimalGitBaseline(workspacePath);
  }
}

export function redactCodexDiagnostic(value: string): string {
  return value
    .replace(
      /data:([a-z0-9.+-]+\/[a-z0-9.+-]+);base64,([a-z0-9+/_=-]{20,})/gi,
      (_match, mimeType: string, encoded: string) =>
        `data:${mimeType};base64,[REDACTED_${encoded.length}_CHARS]`
    )
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi, '$1[REDACTED]')
    .replace(/(AGLIT_PUBLIC_API_ACCESS_TOKEN=)[^\s]+/gi, '$1[REDACTED]')
    .replace(/(OPENAI_API_KEY=)[^\s]+/gi, '$1[REDACTED]')
    .replace(/\b(sk-[A-Za-z0-9_-]{12,})/g, '[REDACTED_OPENAI_KEY]')
    .replace(/("password"\s*:\s*")[^"]*(")/gi, '$1[REDACTED]$2')
    .replace(/("token"\s*:\s*")[^"]*(")/gi, '$1[REDACTED]$2')
    .replace(/("secret"\s*:\s*")[^"]*(")/gi, '$1[REDACTED]$2')
    .replace(/(\bpassword\s*[=:]\s*)[^\s,'"}`]+/gi, '$1[REDACTED]')
    .replace(/(\btoken\s*[=:]\s*)[^\s,'"}`]+/gi, '$1[REDACTED]')
    .replace(/(\bsecret\s*[=:]\s*)[^\s,'"}`]+/gi, '$1[REDACTED]');
}

function seedDirectoryFromSources(name: string, sources: string[], targetParent: string): void {
  const target = path.join(targetParent, name);
  let copied = false;
  try {
    fs.rmSync(target, { recursive: true, force: true });
  } catch (error) {
    console.warn(`⚠️ [CodexAdapter] Failed to clear stale session ${name}/ at ${target}:`, error);
  }

  for (const sourceDir of sources) {
    const source = path.join(sourceDir, name);
    try {
      if (fs.existsSync(source) && fs.lstatSync(source).isDirectory()) {
        fs.mkdirSync(target, { recursive: true, mode: 0o700 });
        fs.cpSync(source, target, { recursive: true, force: true });
        copied = true;
      }
    } catch (error) {
      console.warn(
        `⚠️ [CodexAdapter] Failed to seed ${name}/ from ${sourceDir} into session HOME:`,
        error
      );
    }
  }

  if (!copied) {
    try {
      fs.rmSync(target, { recursive: true, force: true });
    } catch (error) {
      console.warn(
        `⚠️ [CodexAdapter] Failed to remove stale session ${name}/ at ${target}:`,
        error
      );
    }
  }
}

function linkRelativeDirectoryFromSources(
  relativePath: string,
  sources: string[],
  targetParent: string
): void {
  const target = path.join(targetParent, relativePath);
  const source = sources
    .map(sourceDir => path.join(sourceDir, relativePath))
    .find(candidate => {
      try {
        return fs.lstatSync(candidate).isDirectory();
      } catch {
        return false;
      }
    });

  const detachExistingTarget = (): boolean => {
    let targetStats: fs.Stats;
    try {
      targetStats = fs.lstatSync(target);
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return true;
      console.warn(`⚠️ [CodexAdapter] Failed to inspect stale session ${relativePath}/:`, error);
      return false;
    }

    if (targetStats.isSymbolicLink() || !targetStats.isDirectory()) {
      try {
        fs.rmSync(target, { force: true });
        return true;
      } catch (error) {
        console.warn(`⚠️ [CodexAdapter] Failed to unlink stale session ${relativePath}/:`, error);
        return false;
      }
    }

    // Old releases copied the entire expanded plugin marketplace into every session.
    // Recursively deleting that tree on Electron's main thread can block health, chat,
    // and stream requests for seconds. Rename it out of the hot path atomically, then
    // let libuv remove the detached tree without blocking the event loop.
    const detachedTarget = `${target}.aglit-stale-${process.pid}-${Date.now()}-${crypto
      .randomBytes(4)
      .toString('hex')}`;
    try {
      fs.renameSync(target, detachedTarget);
    } catch (error) {
      console.warn(
        `⚠️ [CodexAdapter] Failed to detach stale session ${relativePath}/ at ${target}:`,
        error
      );
      return false;
    }
    void fs.promises.rm(detachedTarget, { recursive: true, force: true }).catch(error => {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return;
      console.warn(
        `⚠️ [CodexAdapter] Failed to asynchronously remove stale session ${relativePath}/ at ${detachedTarget}:`,
        error
      );
    });
    return true;
  };

  if (source) {
    try {
      const targetStats = fs.lstatSync(target);
      if (targetStats.isSymbolicLink()) {
        const currentSource = path.resolve(path.dirname(target), fs.readlinkSync(target));
        if (currentSource === path.resolve(source)) return;
      }
    } catch {
      // Missing or unreadable targets are repaired below.
    }
  }

  if (!detachExistingTarget()) return;
  if (!source) return;

  try {
    fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
    fs.symlinkSync(source, target, process.platform === 'win32' ? 'junction' : 'dir');
  } catch (error) {
    console.warn(
      `⚠️ [CodexAdapter] Failed to link shared ${relativePath}/ from ${source} into session HOME:`,
      error
    );
  }
}

const shouldHideShellWarning = (): boolean => {
  const raw = process.env.AGLIT_HIDE_DIRECT_SHELL_MESSAGE;
  if (!raw) {
    return true;
  }
  const normalized = raw.toLowerCase();
  return normalized === '1' || normalized === 'true';
};

const stripNullBytes = (value: string): string => value.replace(/\u0000/g, '');

const GENERATED_IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp']);

function collectGeneratedImageArtifacts(
  sessionPath: string,
  options?: { sinceMs?: number }
): string[] {
  const generatedImagesDir = path.join(sessionPath, '.codex-home', '.codex', 'generated_images');
  const sinceMs = options?.sinceMs ?? 0;
  const artifacts: Array<{ filePath: string; mtimeMs: number }> = [];
  const stack = [generatedImagesDir];

  while (stack.length > 0) {
    const current = stack.pop();
    if (!current) {
      continue;
    }

    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const entry of entries) {
      const entryPath = path.join(current, entry.name);
      if (entry.isDirectory()) {
        stack.push(entryPath);
        continue;
      }
      if (
        !entry.isFile() ||
        !GENERATED_IMAGE_EXTENSIONS.has(path.extname(entry.name).toLowerCase())
      ) {
        continue;
      }
      try {
        const stat = fs.statSync(entryPath);
        if (stat.mtimeMs + 1000 < sinceMs) {
          continue;
        }
        artifacts.push({ filePath: entryPath, mtimeMs: stat.mtimeMs });
      } catch {
        continue;
      }
    }
  }

  return artifacts
    .sort(
      (left, right) => right.mtimeMs - left.mtimeMs || left.filePath.localeCompare(right.filePath)
    )
    .map(artifact => artifact.filePath);
}

function stageGeneratedImageForSessionAssets(params: {
  agentId: string;
  sessionId: string;
  sessionPath: string;
  filePath: string;
}): string {
  const generatedImagesRoot = path.join(
    params.sessionPath,
    '.codex-home',
    '.codex',
    'generated_images'
  );
  const relativeGeneratedPath = path.relative(generatedImagesRoot, params.filePath);
  const safeRelativePath =
    !relativeGeneratedPath.startsWith('..') && !path.isAbsolute(relativeGeneratedPath)
      ? relativeGeneratedPath
      : path.basename(params.filePath);
  const publicRelativePath = path.join('generated-images', 'codex', safeRelativePath);
  const publicPath = path.join(params.sessionPath, publicRelativePath);

  try {
    fs.mkdirSync(path.dirname(publicPath), { recursive: true });
    fs.copyFileSync(params.filePath, publicPath);
  } catch (error) {
    console.warn('⚠️ [CodexAdapter] Failed to stage generated image for session assets:', error);
    return params.filePath.replace(/\s+/g, '%20').replace(/\)/g, '%29');
  }

  const encodedRelative = publicRelativePath
    .split(path.sep)
    .filter(Boolean)
    .map(segment => encodeURIComponent(segment))
    .join('/');
  return `/session-assets/sessions/${encodeURIComponent(params.sessionId)}/${encodedRelative}`;
}

function buildGeneratedImageAssistantResponse(
  context: AdapterInvocationContext,
  sinceMs: number
): string | null {
  const { agentId, sessionId, sessionPath } = context;
  const artifacts = collectGeneratedImageArtifacts(sessionPath, { sinceMs });
  if (artifacts.length === 0) {
    return null;
  }

  const imageLinks = artifacts
    .slice(0, 4)
    .map((filePath, index) => {
      const markdownUrl = stageGeneratedImageForSessionAssets({
        agentId,
        sessionId,
        sessionPath,
        filePath,
      });
      return `![Generated image ${index + 1}](${markdownUrl})`;
    })
    .join('\n\n');
  return `Done. I generated the image${artifacts.length === 1 ? '' : 's'}:\n\n${imageLinks}`;
}

function replaceGeneratedImageAttachmentLinks(
  content: string,
  context: AdapterInvocationContext,
  sinceMs: number
): string {
  if (!content || !/attachment:\/\//i.test(content)) {
    return content;
  }
  const artifacts = collectGeneratedImageArtifacts(context.sessionPath, { sinceMs });
  if (artifacts.length === 0) {
    return content;
  }

  let artifactIndex = 0;
  return content.replace(/(!\[[^\]]*\]\()attachment:\/\/[^)\s]+(\))/gi, (match, prefix, suffix) => {
    const artifact = artifacts[Math.min(artifactIndex, artifacts.length - 1)];
    artifactIndex += 1;
    if (!artifact) {
      return match;
    }
    const markdownUrl = stageGeneratedImageForSessionAssets({
      agentId: context.agentId,
      sessionId: context.sessionId,
      sessionPath: context.sessionPath,
      filePath: artifact,
    });
    return `${prefix}${markdownUrl}${suffix}`;
  });
}

export const resolveCodexOpenAiCompatibleBaseUrl = (
  aglitModelProviderBaseUrl: string | null | undefined
): string => {
  const trimmed = (aglitModelProviderBaseUrl ?? '').trim().replace(/\/+$/, '');
  if (!trimmed) {
    return 'http://127.0.0.1:49281/v1';
  }
  if (/\/v1$/i.test(trimmed) || /\/api\/models\/v1$/i.test(trimmed)) {
    return trimmed;
  }
  try {
    return `${new URL(trimmed).origin}/v1`;
  } catch {
    return trimmed;
  }
};

export class CodexAdapter implements ProviderAdapter {
  readonly provider: ProviderIdentifier = 'codex';
  readonly displayName = 'Codex';
  private _cliPath: string | null = null;

  isPaidPlan(): boolean {
    return this.getPlanInfo().isPaidPlan;
  }

  getPlanInfo() {
    return resolveProviderPlanInfo('codex');
  }

  /**
   * Lazy-load the CLI path to ensure provider modules are installed first
   */
  private get cliPath(): string {
    if (!this._cliPath) {
      this._cliPath = PathManager.getCodexCliPath();
    }
    return this._cliPath;
  }

  private getRuntime(context: AdapterInvocationContext): CodexInvocationRuntime {
    const key = 'codexRuntime';
    let runtime = context.runtimeState[key] as CodexInvocationRuntime | undefined;
    if (!runtime) {
      runtime = new CodexInvocationRuntime(context);
      context.runtimeState[key] = runtime;
    }
    return runtime;
  }

  generateServerName(agentId: string): string {
    return `aglit-${agentId.replace(/[^a-zA-Z0-9_-]/g, '-')}`;
  }

  getProviderToolGuardrail(params: {
    agentConfig?: AgentConfig | null;
    allowedToolIds?: string[];
    disableTools?: boolean;
  }): string | null {
    const effectiveToolIds = Array.isArray(params.allowedToolIds)
      ? params.allowedToolIds
      : Array.isArray(params.agentConfig?.toolIds)
        ? params.agentConfig.toolIds
        : [];
    const hasP1FileTool = params.disableTools !== true && effectiveToolIds.includes('p1_file');
    const hasP1DesktopTool =
      params.disableTools !== true && effectiveToolIds.includes('p1_desktop');

    return [
      ...(hasP1FileTool
        ? [
            'FILE READS:',
            '- For local/workspace files, always use `p1_file` action="view" first instead of assuming direct filesystem reads.',
            '- For filename/path discovery, use `p1_file` action="search_paths" with `file_pattern`. For content search, use `p1_file` action="search_content" with `pattern`. `p1_file` does not support a directory list action. For edits, prefer targeted patches: use `p1_file` with `action:"patch"` or `action:"update"`. Use `action:"write"` only for new files or intentional full-file replacement; never pass a partial snippet to write as an edit.',
            ...(process.env.AGLIT_ENABLE_CODEX_NATIVE_SEARCH_TOOLS !== '0'
              ? [
                  '- Native repository search is available through direct `rg` commands. Use only one `rg` invocation with single-quoted patterns, an optional concrete repository root, and allowlisted read-only flags; do not use pipes, redirects, command substitution, `find`, `sed`, `awk`, or shell composition.',
                  '- Native command execution is search-only. Continue to use `apply_patch` or `p1_file` for edits and Aglit tools for builds, tests, git, network, or terminal workflows.',
                ]
              : []),
            '- Provider-native patch tools such as `apply_patch` are acceptable when available and safer for contextual repository edits. When using Aglit file tools, prefer `p1_file` patch/update so approvals and evidence stay in Aglit.',
            '- Prefer paths returned by `p1_file` (including session read paths) for follow-up reads so the UI and stream history stay in sync.',
            '- Session read paths are read mirrors only. Never target them with `write`/`update`/`patch`; edit canonical workspace paths instead.',
          ]
        : []),
      'VISION:',
      ...(hasP1FileTool
        ? [
            '- Codex supports the built-in `view_image` tool. Prefer it for image inspection when available.',
            '- If you need to inspect a local image, first call `p1_file` action="view" on the path so the UI can mirror the read and you can obtain a session read path if provided.',
            '- Then call `view_image` with the (session read) path and answer directly from what you see.',
            '- Use `p1_file` action="image_to_text" only as a schema-valid fallback when `view_image` is unavailable or fails.',
          ]
        : [
            '- Codex supports the built-in `view_image` tool. Use it for local image inspection when available.',
          ]),
      ...(hasP1DesktopTool
        ? [
            'CODEX COMPUTER USE:',
            '- When `p1_desktop` is available, Codex native Computer Use (CUA) is also enabled as a fallback for desktop interaction.',
            '- Use `p1_desktop` first for Aglit-audited desktop work. If `p1_desktop` fails, gets stuck, or cannot inspect/control the target reliably, switch to CUA for the problematic step, then return to `p1_desktop` when it is healthy.',
          ]
        : []),
      'NATIVE IMAGE GENERATION:',
      '- Codex may expose `imagegen` as a native skill/capability seeded into the session-scoped Codex home.',
      '- `imagegen` is not an Aglit MCP tool, not a `p1_custom` target, and not a child for `p1_system execute_tools`; use it directly when the current Codex session offers it.',
      '- If native image generation is unavailable or fails, fall back to the Aglit tools available in list_tools and continue without repeatedly searching for an `imagegen` tool id.',
    ].join('\n');
  }

  sanitizeArgs(
    providerArgs: string[],
    prompt?: string,
    options?: SanitizeArgsOptions
  ): SanitizedArgs {
    const sanitizedProviderArgs: string[] = [];
    const normalizedPrompt =
      typeof prompt === 'string' && prompt.includes('\u0000') ? stripNullBytes(prompt) : prompt;
    let disableAllTools = false;
    let enableNativeEditTools = false;
    let enableNativeSearchTools = false;
    const allowNativeEditTools = process.env.AGLIT_ENABLE_CODEX_NATIVE_EDIT_TOOLS !== '0';
    const allowNativeSearchTools = process.env.AGLIT_ENABLE_CODEX_NATIVE_SEARCH_TOOLS !== '0';
    let bypassApprovals = true;
    const sessionArgumentPrefixes = ['--session', '--session-id'];
    const sessionArgMatches = providerArgs.filter(arg =>
      sessionArgumentPrefixes.some(prefix => arg === prefix || arg.startsWith(`${prefix}=`))
    );
    if (sessionArgMatches.length > 0) {
      console.warn(
        '[CodexAdapter] Stripping session arguments from Codex provider args:',
        sessionArgMatches
      );
    }

    const bypassFlag = '--dangerously-bypass-approvals-and-sandbox';

    const sandboxShortFlag = '-s';
    const sandboxLongFlag = '--sandbox';
    const approvalShortFlag = '-a';
    const approvalLongFlag = '--ask-for-approval';

    for (let i = 0; i < providerArgs.length; i++) {
      const rawCurrent = providerArgs[i];
      const current =
        typeof rawCurrent === 'string' && rawCurrent.includes('\u0000')
          ? stripNullBytes(rawCurrent)
          : rawCurrent;
      // Provider routing and credentials belong to the generated session config. CLI
      // config/profile overrides otherwise take precedence over that proxy boundary.
      if (
        current === '--oss' ||
        current.startsWith('--oss=') ||
        current === '--local-provider' ||
        current.startsWith('--local-provider=') ||
        current === '--profile' ||
        current.startsWith('--profile=') ||
        current === '-p' ||
        (current.startsWith('-p') && !current.startsWith('--'))
      ) {
        throw new Error(
          'Codex provider routing and profiles are managed by the Aglit model proxy.'
        );
      }
      const separateConfig = current === '-c' || current === '--config';
      const configOverride = separateConfig
        ? providerArgs[i + 1]
        : current.startsWith('--config=')
          ? current.slice('--config='.length)
          : current.startsWith('-c') && !current.startsWith('--')
            ? current.slice(2).replace(/^=/, '')
            : undefined;
      if (separateConfig || configOverride !== undefined) {
        const override = stripNullBytes(configOverride ?? '');
        const equalsIndex = override.indexOf('=');
        const rawKey = override.slice(0, equalsIndex).trim();
        // Reject escaped keys rather than interpreting a second TOML spelling of a
        // protected key. Ordinary dotted/quoted config keys remain supported.
        if (equalsIndex < 1 || rawKey.includes('\\')) {
          throw new Error('Codex config overrides require an unescaped key=value assignment.');
        }
        const key = rawKey.replace(/[\s"']/g, '');
        const value = override.slice(equalsIndex + 1).trim();
        if (key === 'developer_instructions' || key.startsWith('developer_instructions.')) {
          throw new Error('Codex developer instructions are managed by the Aglit session config.');
        }
        if (
          (key === 'model_provider' && !/^(?:aglit|"aglit"|'aglit')$/.test(value)) ||
          key.startsWith('model_provider.') ||
          key === 'model_providers' ||
          key.startsWith('model_providers.') ||
          key === 'profile' ||
          key === 'profiles' ||
          key.startsWith('profiles.')
        ) {
          throw new Error(
            'Codex model provider, endpoint, and authentication routing are managed by Aglit.'
          );
        }
        sanitizedProviderArgs.push('-c', override);
        if (separateConfig) i += 1;
        continue;
      }
      if (current === '--aglit-disable-tools') {
        disableAllTools = true;
        continue;
      }
      if (current === '--aglit-enable-native-edit-tools') {
        enableNativeEditTools = allowNativeEditTools;
        if (!allowNativeEditTools) {
          console.warn(
            '[CodexAdapter] Ignoring native edit tools flag because AGLIT_ENABLE_CODEX_NATIVE_EDIT_TOOLS=0.'
          );
        }
        continue;
      }
      if (current === '--aglit-enable-native-search-tools') {
        enableNativeSearchTools = allowNativeSearchTools;
        bypassApprovals = false;
        if (!allowNativeSearchTools) {
          console.warn(
            '[CodexAdapter] Ignoring native search tools flag because AGLIT_ENABLE_CODEX_NATIVE_SEARCH_TOOLS=0.'
          );
        }
        continue;
      }
      if (current === bypassFlag) {
        bypassApprovals = true;
        continue;
      }

      if (current === '--model') {
        const rawNext = providerArgs[i + 1];
        const next =
          typeof rawNext === 'string' && rawNext.includes('\u0000')
            ? stripNullBytes(rawNext)
            : rawNext;
        const normalizedModel = normalizeCodexCompatibleModel('codex', next);
        if (normalizedModel) {
          sanitizedProviderArgs.push('--model', normalizedModel);
        }
        i += 1;
        continue;
      }
      if (current.startsWith('--model=')) {
        const model = current.slice('--model='.length);
        const normalizedModel = normalizeCodexCompatibleModel('codex', model);
        if (normalizedModel) {
          sanitizedProviderArgs.push(`--model=${normalizedModel}`);
        }
        continue;
      }

      // Strip any sandbox flags provided by the caller; we enforce our own policy below.
      if (
        current === sandboxShortFlag ||
        current === sandboxLongFlag ||
        current.startsWith(`${sandboxLongFlag}=`) ||
        (current.startsWith(`${sandboxShortFlag}`) && current.length > sandboxShortFlag.length)
      ) {
        if (
          (current === sandboxShortFlag || current === sandboxLongFlag) &&
          !current.includes('=')
        ) {
          // Skip the value token
          i += 1;
        }
        continue;
      }

      if (
        current === approvalShortFlag ||
        current === approvalLongFlag ||
        current.startsWith(`${approvalLongFlag}=`) ||
        (current.startsWith(approvalShortFlag) && current.length > approvalShortFlag.length)
      ) {
        if (
          (current === approvalShortFlag || current === approvalLongFlag) &&
          !current.includes('=')
        ) {
          i += 1;
        }
        continue;
      }

      const matchedPrefix = sessionArgumentPrefixes.find(
        prefix => current === prefix || current.startsWith(`${prefix}=`)
      );
      if (matchedPrefix) {
        if (!current.includes('=')) {
          i += 1;
        }
        continue;
      }
      sanitizedProviderArgs.push(current);
    }

    const enableProviderNativeSearch = enableNativeSearchTools && !disableAllTools;
    sanitizedProviderArgs.push(
      '-c',
      `features.shell_tool=${enableProviderNativeSearch ? 'true' : 'false'}`
    );
    // MCP-backed tool calling remains available through unified_exec; turning this off is only
    // appropriate for strict no-tool invocations.
    sanitizedProviderArgs.push(
      '-c',
      disableAllTools ? 'features.unified_exec=false' : 'features.unified_exec=true'
    );
    // Keep legacy disable flags alongside canonical keys because the bundled Codex runtime still
    // appears to consult some older built-in tool gates during startup/resource discovery.
    sanitizedProviderArgs.push(
      '-c',
      `experimental_use_exec_command_tool=${enableProviderNativeSearch ? 'true' : 'false'}`
    );
    sanitizedProviderArgs.push(
      '-c',
      `tools.command=${enableProviderNativeSearch ? 'true' : 'false'}`
    );
    sanitizedProviderArgs.push('-c', `tools.exec=${enableProviderNativeSearch ? 'true' : 'false'}`);
    sanitizedProviderArgs.push('-c', `tools.bash=${enableProviderNativeSearch ? 'true' : 'false'}`);
    sanitizedProviderArgs.push('-c', 'web_search="disabled"');
    const hasComputerUseOverride = sanitizedProviderArgs.some(arg =>
      /features\.computer_use\s*=/i.test(arg)
    );
    if (!hasComputerUseOverride) {
      sanitizedProviderArgs.push('-c', 'features.computer_use=false');
    }
    const hasMemoriesOverride = sanitizedProviderArgs.some(arg =>
      /features\.memories\s*=/i.test(arg)
    );
    if (!hasMemoriesOverride) {
      // Aglit persists task/session memory; avoid a second per-session consolidation pipeline.
      sanitizedProviderArgs.push('-c', 'features.memories=false');
    }
    const hasImageGenerationOverride = sanitizedProviderArgs.some(arg =>
      /features\.image_generation\s*=/i.test(arg)
    );
    if (!hasImageGenerationOverride) {
      sanitizedProviderArgs.push('-c', 'features.image_generation=true');
      sanitizedProviderArgs.push('-c', 'features.default_mode_request_user_input=false');
    }
    const enableProviderApplyPatch = enableNativeEditTools && !disableAllTools;
    sanitizedProviderArgs.push(
      '-c',
      `features.apply_patch_freeform=${enableProviderApplyPatch ? 'true' : 'false'}`
    );
    sanitizedProviderArgs.push(
      '-c',
      `include_apply_patch_tool=${enableProviderApplyPatch ? 'true' : 'false'}`
    );
    if (disableAllTools) {
      sanitizedProviderArgs.push('-c', 'features.view_image_tool=false');
      sanitizedProviderArgs.push('-c', 'tools.view_image=false');
    }
    sanitizedProviderArgs.push('-c', `tools_view_image=${disableAllTools ? 'false' : 'true'}`);
    sanitizedProviderArgs.push(
      '-c',
      `exec_command.enabled=${enableProviderNativeSearch ? 'true' : 'false'}`
    );
    sanitizedProviderArgs.push(
      '-c',
      `shell.enabled=${enableProviderNativeSearch ? 'true' : 'false'}`
    );
    sanitizedProviderArgs.push('-c', 'shell_environment_policy.inherit="none"');
    sanitizedProviderArgs.push('-c', 'allow_login_shell=false');
    if (enableProviderNativeSearch) {
      sanitizedProviderArgs.push('-c', 'approval_policy="never"');
      sanitizedProviderArgs.push('-c', 'sandbox_workspace_write.network_access=false');
      sanitizedProviderArgs.push('-c', 'features.hooks=true');
      sanitizedProviderArgs.push('--dangerously-bypass-hook-trust');
    }
    sanitizedProviderArgs.push('-c', `agents.max_threads=${CODEX_SUBAGENT_MAX_THREADS}`);
    sanitizedProviderArgs.push('-c', `agents.max_depth=${CODEX_SUBAGENT_MAX_DEPTH}`);
    // Do not emit agents.interrupt_message. Older bundled Codex CLIs interpret an unknown
    // scalar under [agents] as a named agent role and abort config loading with
    // "expected struct AgentRoleToml". Multi-agent execution is already disabled below, so
    // this optional cosmetic setting is unnecessary and breaks otherwise valid sessions.
    sanitizedProviderArgs.push('-c', 'features.multi_agent=false');
    const hasReasoningEffortOverride = sanitizedProviderArgs.some(arg =>
      /model_reasoning_effort\s*=/i.test(arg)
    );
    const defaultSettings = resolveCodexDefaultSettings({
      AGLIT_CODEX_REASONING_EFFORT:
        options?.reasoningEffort ?? process.env.AGLIT_CODEX_REASONING_EFFORT,
    });
    if (!hasReasoningEffortOverride || options?.reasoningEffort) {
      sanitizedProviderArgs.push(
        '-c',
        `model_reasoning_effort="${defaultSettings.reasoningEffort}"`
      );
    }
    // Enforce the workspace quota policy after inherited CLI/profile overrides.
    sanitizedProviderArgs.push('-c', `service_tier="${defaultSettings.serviceTier}"`);
    sanitizedProviderArgs.push('-c', 'features.fast_mode=false');
    if (bypassApprovals) {
      sanitizedProviderArgs.push(bypassFlag);
    }
    if (!enableProviderNativeSearch) {
      const bypassIndex = sanitizedProviderArgs.indexOf(bypassFlag);
      if (bypassIndex >= 0) sanitizedProviderArgs.splice(bypassIndex, 1);
      sanitizedProviderArgs.push(
        '-c',
        'features.hooks=true',
        '--dangerously-bypass-hook-trust',
        '-c',
        'sandbox_mode="read-only"'
      );
    }

    const sandboxBehavior: 'bypass' | 'sandbox' =
      enableProviderNativeSearch && bypassApprovals ? 'bypass' : 'sandbox';
    const isInteractive = typeof normalizedPrompt === 'undefined';
    const codexResumeSessionId =
      typeof options?.codexResumeSessionId === 'string' &&
      options.codexResumeSessionId.trim().length > 0
        ? options.codexResumeSessionId.trim()
        : null;
    const cliArgs = isInteractive
      ? [...sanitizedProviderArgs]
      : codexResumeSessionId
        ? [
            'exec',
            'resume',
            '--skip-git-repo-check',
            '--json',
            ...sanitizedProviderArgs,
            codexResumeSessionId,
          ]
        : ['exec', '--skip-git-repo-check', '--json', ...sanitizedProviderArgs];

    if (!isInteractive && normalizedPrompt !== undefined) {
      const promptArg = options?.useStdinForPrompt ? '-' : normalizedPrompt;
      cliArgs.push(promptArg);
    }

    return {
      cliArgs,
      isInteractive,
      interactivePreferred: true,
      sandboxBehavior,
      promptText: normalizedPrompt,
    };
  }

  async getCommandSpec(nodeExecutable: string, sanitized: SanitizedArgs): Promise<CommandSpec> {
    const cliPath = this.cliPath;
    const shouldRunWithNode = /\.(m?js|cjs)$/i.test(cliPath);
    console.log(`[CodexAdapter] getCommandSpec called`);
    console.log(`   Node executable: ${nodeExecutable}`);
    console.log(`   Codex CLI path: ${cliPath}`);
    // console.log(`   CLI args: ${sanitized.cliArgs.join(' ')}`);

    if (!shouldRunWithNode) {
      return {
        commandExecutable: cliPath,
        commandArgs: sanitized.cliArgs,
      };
    }

    return {
      commandExecutable: nodeExecutable,
      commandArgs: [cliPath, ...sanitized.cliArgs],
    };
  }

  buildConfig(params: ConfigParams): string {
    const serverName = this.generateServerName(params.agentId);
    const escapeTomlString = (value: string) => value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    const escapedProject = escapeTomlString(params.projectPath);
    // Use short path format on Windows to avoid issues with spaces in paths
    const nodeExecutable = PathManager.getShortPath(
      fs.realpathSync(PathManager.getNodeExecutablePath())
    );
    console.log(`[CodexAdapter] Using node executable for MCP server: ${nodeExecutable}`);
    const escapedNodeExecutable = escapeTomlString(nodeExecutable);
    const commandPath = PathManager.getShortPath(fs.realpathSync(params.commandPath));
    const escapedCommandPath = escapeTomlString(commandPath);
    const summaryComment = params.env?.AGLIT_TERMINAL_PROFILE_SUMMARY
      ? '# Terminal profile summary\n' +
        params.env.AGLIT_TERMINAL_PROFILE_SUMMARY.split('\n')
          .map(line => `# ${line}`)
          .join('\n') +
        '\n'
      : '';

    // Build environment section including model if specified. Managed Dev Box
    // sessions can get the local model proxy from the runtime process, so the
    // adapter normalizes it here instead of relying on every caller to forward
    // the same env map.
    const env: Record<string, string | undefined> = { ...(params.env || {}) };
    const processLocalProxyDummyToken = process.env.AGLIT_PROXY_DUMMY_TOKEN?.trim();
    const processLocalModelProxyBaseUrl = process.env.AGLIT_LOCAL_MODEL_PROXY_BASE_URL?.trim();
    if (!env.AGLIT_PROXY_DUMMY_TOKEN?.trim() && processLocalProxyDummyToken) {
      env.AGLIT_PROXY_DUMMY_TOKEN = processLocalProxyDummyToken;
    }
    if (!env.AGLIT_LOCAL_MODEL_PROXY_BASE_URL?.trim() && processLocalModelProxyBaseUrl) {
      env.AGLIT_LOCAL_MODEL_PROXY_BASE_URL = processLocalModelProxyBaseUrl;
    }
    const defaultSettings = resolveCodexDefaultSettings({
      AGLIT_CODEX_REASONING_EFFORT:
        env.AGLIT_CODEX_REASONING_EFFORT ?? process.env.AGLIT_CODEX_REASONING_EFFORT,
    });
    const publicModelProxyToken = env.AGLIT_PUBLIC_API_ACCESS_TOKEN?.trim();
    const localProxyDummyToken = env.AGLIT_PROXY_DUMMY_TOKEN?.trim();
    const localModelProxyBaseUrl = env.AGLIT_LOCAL_MODEL_PROXY_BASE_URL?.trim();
    if (!publicModelProxyToken && !localProxyDummyToken) {
      throw new Error(
        'Codex requires Aglit model proxy authentication; direct provider access is disabled.'
      );
    }
    const preferLocalModelProxy =
      Boolean(localProxyDummyToken) && (Boolean(localModelProxyBaseUrl) || !publicModelProxyToken);
    const aglitModelProviderEnvKey = preferLocalModelProxy
      ? 'AGLIT_PROXY_DUMMY_TOKEN'
      : 'AGLIT_PUBLIC_API_ACCESS_TOKEN';
    const aglitModelProviderBaseUrl = (
      preferLocalModelProxy
        ? localModelProxyBaseUrl || 'http://127.0.0.1:49281/backend-api/codex'
        : env.AGLIT_PUBLIC_MODEL_PROXY_BASE_URL || 'https://app.aglit.ai/api/models/v1'
    )
      .trim()
      .replace(/\/+$/, '');
    env.OPENAI_BASE_URL = resolveCodexOpenAiCompatibleBaseUrl(aglitModelProviderBaseUrl);
    const openAiApiKey = preferLocalModelProxy ? localProxyDummyToken : publicModelProxyToken;
    if (openAiApiKey) {
      env.OPENAI_API_KEY = openAiApiKey;
    }
    // Attribution belongs to this native session, never the shared relay process. These
    // identifiers describe requests only; authentication and account pools remain server-owned.
    const attributionHeaders = {
      'x-aglit-session-id': params.sessionId,
      ...(env.AGLIT_WORKSPACE_ID?.trim()
        ? { 'x-aglit-workspace-id': env.AGLIT_WORKSPACE_ID.trim() }
        : {}),
    };
    const attributionHeaderConfig = Object.entries(attributionHeaders)
      .map(([key, value]) => `${JSON.stringify(key)} = ${JSON.stringify(value)}`)
      .join(', ');
    // TOML table scope lasts until the next table header. Keep root settings
    // before the provider table so Codex reads reasoning, tools, and instructions.
    const modelProviderConfigLine = 'model_provider = "aglit"\n';
    const aglitModelProviderConfig = `[model_providers.aglit]
name = "Aglit"
base_url = "${escapeTomlString(aglitModelProviderBaseUrl)}"
wire_api = "responses"
env_key = "${escapeTomlString(aglitModelProviderEnvKey)}"
requires_openai_auth = false
supports_websockets = false
http_headers = { ${attributionHeaderConfig} }

`;
    const useDesktopApprovals = params.env?.AGLIT_AUTO_APPROVE_TOOLS !== '1';
    const computerUseEnabled = params.env?.AGLIT_CODEX_COMPUTER_USE_ENABLED === '1';
    const codexHomeDir = env.CODEX_HOME_DIR?.trim();
    const nativeSearchRequested = env.AGLIT_CODEX_NATIVE_SEARCH_ENABLED === '1';
    const nativeSearchHookPath = codexHomeDir
      ? path.join(codexHomeDir, 'hooks', CODEX_NATIVE_SEARCH_HOOK_FILENAME)
      : null;
    if (nativeSearchRequested && (!nativeSearchHookPath || !fs.existsSync(nativeSearchHookPath))) {
      throw new Error('Native Codex search requested without its deny-by-default guard hook.');
    }
    const nativeSearchEnabled = nativeSearchRequested && Boolean(nativeSearchHookPath);
    const nativeSearchHookCommand = nativeSearchHookPath
      ? `"${PathManager.getShortPath(nodeExecutable)}" "${PathManager.getShortPath(nativeSearchHookPath)}"`
      : '';
    const mcpOnlyGuardPath = path.join(
      env.CODEX_HOME || codexHomeDir || params.projectPath || '.',
      'mcp-only-guard.cjs'
    );
    const mcpOnlyGuardCommand = `"${PathManager.getShortPath(nodeExecutable)}" "${PathManager.getShortPath(mcpOnlyGuardPath)}"`;
    const nativeSearchHookConfig = nativeSearchEnabled
      ? `
[[hooks.PreToolUse]]
matcher = "^Bash$"

[[hooks.PreToolUse.hooks]]
type = "command"
command = "${escapeTomlString(nativeSearchHookCommand)}"
timeout = 5
statusMessage = "Validating read-only repository search"
`
      : `
[[hooks.PreToolUse]]
matcher = ".*"
[[hooks.PreToolUse.hooks]]
type = "command"
command = "${escapeTomlString(mcpOnlyGuardCommand)}"
timeout = 5
`;
    const projectTrustLevel = nativeSearchEnabled ? 'untrusted' : 'trusted';
    const bundledMarketplaceSource = codexHomeDir
      ? path.join(codexHomeDir, '.tmp', 'bundled-marketplaces', 'openai-bundled')
      : path.join(
          PathManager.getCodexConfigDir(),
          '.tmp',
          'bundled-marketplaces',
          'openai-bundled'
        );
    const bundledPluginConfig = `
[marketplaces.openai-bundled]
source_type = "local"
source = "${escapeTomlString(bundledMarketplaceSource)}"

[plugins."browser@openai-bundled"]
enabled = false

${
  computerUseEnabled
    ? `[plugins."computer-use@openai-bundled"]
enabled = true
`
    : ''
}
`;
    // Aglit sessions use first-party p1_* tools. Loading Codex's bundled plugin
    // marketplace when native Computer Use is disabled expands ~78 MB into every
    // session and performs thousands of file operations during startup for no
    // user-visible capability. Keep the plugin subsystem off by default and only
    // configure the marketplace for the explicit native Computer Use escape hatch.
    const computerUsePluginConfig = computerUseEnabled ? bundledPluginConfig : '';
    const mcpArgs = [
      `"${escapedCommandPath}"`,
      '"--agent-id"',
      `"${params.agentId}"`,
      '"--session-id"',
      `"${params.sessionId}"`,
      '"--compressed-tools"',
      env.AGLIT_CODEX_COMPRESSED_TOOLS === '0' ? '"false"' : '"true"',
      ...(useDesktopApprovals ? ['"--use-desktop-approvals"'] : []),
    ].join(', ');

    // Keep both values inside Node's signed 32-bit timer range. The stdio server may need
    // longer than Codex's default startup window while it discovers the active desktop port.
    const startupTimeoutSec = 60;
    const toolTimeoutSec = Math.floor(2147483647 / 1000);
    // Codex treats destructive MCP annotations as approval boundaries even when the global
    // approval policy is `never`; non-interactive sessions then reject the call as "user cancelled
    // MCP tool call" before it reaches Aglit. Aglit owns approval enforcement for every first-party
    // MCP call, including sessions using desktop approvals, so Codex must always pass the call to
    // the MCP server. The server still pauses and requests approval according to Aglit's policy.
    const mcpApprovalConfigLine = 'default_tools_approval_mode = "approve"\n';

    const serviceTierConfigLine = defaultSettings.serviceTier
      ? `service_tier = "${defaultSettings.serviceTier}"\n`
      : '';
    const developerInstructions = [
      params.developerInstructions?.trim(),
      isGlmModel(env.AGLIT_MODEL ?? env.OPENAI_MODEL) ? GLM_CODEX_TOOL_INSTRUCTIONS : undefined,
      CODEX_SUBAGENT_HANDOFF_INSTRUCTIONS,
    ]
      .filter(Boolean)
      .join('\n\n');

    const envEntries: [string, string | undefined][] = Object.entries(env);
    const envSection = envEntries
      .filter(([, value]) => value !== undefined && value !== null && value !== '')
      .map(([key, value]) => `${key} = ${JSON.stringify(String(value))}`)
      .join('\n');

    if (envSection) {
      return `${summaryComment}${modelProviderConfigLine}trust_level = "trusted"
model_reasoning_effort = "${defaultSettings.reasoningEffort}"
${serviceTierConfigLine}${nativeSearchEnabled ? 'approval_policy = "never"\nallow_login_shell = false\n' : ''}experimental_use_exec_command_tool = ${nativeSearchEnabled ? 'true' : 'false'}
include_apply_patch_tool = false
web_search = "disabled"
tools_view_image = true
developer_instructions = ${JSON.stringify(developerInstructions)}

[features]
fast_mode = true
apply_patch_freeform = false
computer_use = ${computerUseEnabled ? 'true' : 'false'}
hooks = true
image_generation = true
memories = false
multi_agent = false
plugins = ${computerUseEnabled ? 'true' : 'false'}
shell_tool = ${nativeSearchEnabled ? 'true' : 'false'}
unified_exec = true
view_image_tool = true

[agents]
max_threads = ${CODEX_SUBAGENT_MAX_THREADS}
max_depth = ${CODEX_SUBAGENT_MAX_DEPTH}

# Keep the generic alias structurally valid even when the host config does not define it.
# The scoped server below is the only active Aglit MCP server for this session.
[mcp_servers.aglit]
command = "${escapedNodeExecutable}"
args = [${mcpArgs}]
enabled = false

[mcp_servers."${serverName}"]
command = "${escapedNodeExecutable}"
args = [${mcpArgs}]
required = true
startup_timeout_sec = ${startupTimeoutSec}
tool_timeout_sec = ${toolTimeoutSec}
${mcpApprovalConfigLine}

[mcp_servers."${serverName}".env]
${envSection}

[tools]
command = ${nativeSearchEnabled ? 'true' : 'false'}
exec = ${nativeSearchEnabled ? 'true' : 'false'}
bash = ${nativeSearchEnabled ? 'true' : 'false'}
web_search = false
view_image = true

[exec_command]
enabled = ${nativeSearchEnabled ? 'true' : 'false'}

[shell]
enabled = ${nativeSearchEnabled ? 'true' : 'false'}

[shell_environment_policy]
inherit = "none"

${nativeSearchHookConfig}
${computerUsePluginConfig}
[projects."${escapedProject}"]
trust_level = "${projectTrustLevel}"

${aglitModelProviderConfig}`;
    }

    return `${summaryComment}${modelProviderConfigLine}trust_level = "trusted"
model_reasoning_effort = "${defaultSettings.reasoningEffort}"
${serviceTierConfigLine}${nativeSearchEnabled ? 'approval_policy = "never"\nallow_login_shell = false\n' : ''}experimental_use_exec_command_tool = ${nativeSearchEnabled ? 'true' : 'false'}
include_apply_patch_tool = false
web_search = "disabled"
tools_view_image = true
developer_instructions = ${JSON.stringify(developerInstructions)}

[features]
fast_mode = true
apply_patch_freeform = false
computer_use = ${computerUseEnabled ? 'true' : 'false'}
hooks = true
image_generation = true
memories = false
multi_agent = false
plugins = ${computerUseEnabled ? 'true' : 'false'}
shell_tool = ${nativeSearchEnabled ? 'true' : 'false'}
unified_exec = true
view_image_tool = true

[agents]
max_threads = ${CODEX_SUBAGENT_MAX_THREADS}
max_depth = ${CODEX_SUBAGENT_MAX_DEPTH}

[mcp_servers.aglit]
command = "${escapedNodeExecutable}"
args = [${mcpArgs}]
enabled = false

[mcp_servers."${serverName}"]
command = "${escapedNodeExecutable}"
args = [${mcpArgs}]
required = true
startup_timeout_sec = ${startupTimeoutSec}
tool_timeout_sec = ${toolTimeoutSec}
${mcpApprovalConfigLine}

[tools]
command = ${nativeSearchEnabled ? 'true' : 'false'}
exec = ${nativeSearchEnabled ? 'true' : 'false'}
bash = ${nativeSearchEnabled ? 'true' : 'false'}
web_search = false
view_image = true

[exec_command]
enabled = ${nativeSearchEnabled ? 'true' : 'false'}

[shell]
enabled = ${nativeSearchEnabled ? 'true' : 'false'}

[shell_environment_policy]
inherit = "none"

${nativeSearchHookConfig}
${computerUsePluginConfig}
[projects."${escapedProject}"]
trust_level = "${projectTrustLevel}"

${aglitModelProviderConfig}`;
  }

  writeConfigToHost(params: HostConfigParams): void {
    PathManager.assertRuntimeOwnedSessionPath(params.sessionPath);
    const codexHome = params.env?.CODEX_HOME_DIR?.trim().length
      ? params.env.CODEX_HOME_DIR
      : PathManager.getCodexConfigDir();
    const codexConfigDir = params.env?.CODEX_XDG_CONFIG_DIR?.trim().length
      ? params.env.CODEX_XDG_CONFIG_DIR
      : PathManager.getCodexXdgConfigDir();

    const configContent = this.buildConfig({
      developerInstructions: params.developerInstructions,
      agentId: params.agentId,
      sessionId: params.sessionId,
      commandPath: params.mcpStandalonePath,
      projectPath: params.sessionPath,
      env: { ...params.env, CODEX_HOME: params.env?.CODEX_HOME || codexConfigDir },
    });

    ensureFileWithContent(path.join(codexHome, 'config.toml'), configContent);
    ensureFileWithContent(path.join(codexConfigDir, 'config.toml'), configContent);
    ensureFileWithContent(
      path.join(params.env?.CODEX_HOME || codexConfigDir, 'mcp-only-guard.cjs'),
      CODEX_MCP_ONLY_GUARD
    );
    console.log(`✅ [CodexAdapter] Updated host Codex config for session ${params.sessionId}`);
  }

  buildEnvironment(context: EnvironmentContext): Record<string, string> {
    PathManager.assertRuntimeOwnedSessionPath(context.sessionPath);
    // Pass SERVER_PORT so the MCP stdio server connects to the correct backend port.
    // This is critical because the server may run on different ports in dev vs production.
    const serverPort =
      (
        process.env.SERVER_PORT ||
        process.env.PORT ||
        process.env.REMOTE_ACCESS_SERVER_PORT ||
        ''
      ).trim() || '49117';
    const stableSupervisorPort =
      (
        process.env.AGLIT_RUNTIME_SUPERVISOR_PORT ||
        process.env.REMOTE_ACCESS_SERVER_PORT ||
        ''
      ).trim() || '49118';
    const isSupervisedGeneration = process.env.AGLIT_SUPERVISED_GENERATION === '1';
    const unsupervisedRuntimeBaseUrl = `http://127.0.0.1:${serverPort}`;
    // An unsupervised source-dev API owns the provider process it launches. Do not let an
    // inherited packaged-supervisor default silently move that provider's MCP traffic to a
    // different runtime/userData tree. Supervised generations intentionally use the stable
    // controller because it owns promotion and draining.
    const localSdkHttpBaseUrl =
      !isSupervisedGeneration && serverPort !== '49117'
        ? unsupervisedRuntimeBaseUrl
        : process.env.AGLIT_SDK_HTTP_BASE_URL?.trim() || `http://127.0.0.1:${stableSupervisorPort}`;

    // Set MCP timeouts to ~24 days (max safe value for 32-bit signed int setTimeout)
    // JavaScript setTimeout uses 32-bit signed int, max is 2^31-1 = 2147483647ms (~24.8 days)
    // MCP_TIMEOUT = server startup timeout, MCP_TOOL_TIMEOUT = tool execution timeout
    const mcpTimeoutMs = String(2147483647);

    // IMPORTANT: Codex runs with a sandbox that only has access to the session workspace.
    // If HOME/config point outside the session directory, Codex will see an empty MCP server list
    // and won't be able to use built-in tools like view_image reliably.
    const codexHomeDir = path.join(context.sessionPath, '.codex-home');
    const codexConfigDir = path.join(codexHomeDir, '.codex');
    const codexXdgHome = path.join(codexHomeDir, '.config');
    const codexXdgConfigDir = path.join(codexXdgHome, 'codex');
    const hostHomeDir = os.homedir();
    const nodePath = process.env.NODE_PATH?.trim();

    try {
      fs.mkdirSync(codexConfigDir, { recursive: true, mode: 0o700 });
      fs.mkdirSync(codexXdgConfigDir, { recursive: true, mode: 0o700 });
    } catch (error) {
      console.warn('⚠️ [CodexAdapter] Failed to ensure session-scoped Codex HOME dirs:', error);
    }

    const env: Record<string, string> = {
      NODE_ENV: PathManager.isDevMode() ? 'development' : 'production',
      CODEX_SESSION_PATH: context.sessionPath,
      CODEX_SESSION_ID: context.sessionId,
      HOME: hostHomeDir,
      ORIG_HOME: hostHomeDir,
      CODEX_HOME: codexConfigDir,
      CODEX_HOME_DIR: codexConfigDir,
      CODEX_XDG_CONFIG_DIR: codexXdgConfigDir,
      XDG_CONFIG_HOME: codexXdgHome,
      // Codex starts MCP servers with the explicit config environment. Preserve the packaged
      // runtime module roots so native dependencies (notably sharp) resolve when environment
      // inheritance is disabled.
      ...(nodePath ? { NODE_PATH: nodePath } : {}),
      // Enable MCP stdio server file logging to help diagnose process spawning issues
      AGLIT_ENABLE_MCP_FILE_LOG: '1',
      // Also suppress any stdout logging from shared utilities so Codex always
      // receives clean JSON on stdout.
      AGLIT_SUPPRESS_STDIO_LOGS: '1',
      // Default SDK traffic to the stable supervisor HTTP endpoint so generation promotion
      // does not invalidate long-running task tool transports. IPC remains explicit-only.
      AGLIT_SDK_BYPASS_XPC: '1',
      AGLIT_SDK_ALLOW_SOCKET_FALLBACK: '1',
      AGLIT_SDK_TRANSPORT: 'http',
      AGLIT_SDK_HTTP_BASE_URL: localSdkHttpBaseUrl,
      AGLIT_SDK_IPC_CONFIG_PATH: path.join(PathManager.getUserDataPath(), 'ipc', 'sdk-ipc.json'),
      // Pass the server port so MCP stdio server connects to the right backend
      SERVER_PORT: serverPort,
      // Set MCP timeouts to effectively infinite to allow long-running operations
      // (e.g., tools waiting for user approval)
      MCP_TIMEOUT: mcpTimeoutMs,
      MCP_TOOL_TIMEOUT: mcpTimeoutMs,
    };

    const localProxyDummyToken = process.env.AGLIT_PROXY_DUMMY_TOKEN?.trim();
    if (localProxyDummyToken) {
      env.AGLIT_PROXY_DUMMY_TOKEN = localProxyDummyToken;
    }
    const localModelProxyBaseUrl = process.env.AGLIT_LOCAL_MODEL_PROXY_BASE_URL?.trim();
    if (localModelProxyBaseUrl) {
      env.AGLIT_LOCAL_MODEL_PROXY_BASE_URL = localModelProxyBaseUrl;
    }
    const processOpenAiBaseUrl =
      env.AGLIT_LOCAL_MODEL_PROXY_BASE_URL?.trim() ||
      env.AGLIT_PUBLIC_MODEL_PROXY_BASE_URL?.trim() ||
      'http://127.0.0.1:49281/backend-api/codex';
    env.OPENAI_BASE_URL = resolveCodexOpenAiCompatibleBaseUrl(processOpenAiBaseUrl);
    if (!env.OPENAI_API_KEY?.trim()) {
      const dummyToken = env.AGLIT_PROXY_DUMMY_TOKEN?.trim();
      const publicToken = env.AGLIT_PUBLIC_API_ACCESS_TOKEN?.trim();
      if (dummyToken) {
        env.OPENAI_API_KEY = dummyToken;
      } else if (publicToken) {
        env.OPENAI_API_KEY = publicToken;
      }
    }

    // Always pass the resolved user data path so MCP stdio uses the correct root.
    env.AGLIT_USER_DATA_PATH = PathManager.getUserDataPath();

    if (process.platform === 'win32') {
      env.USERPROFILE = hostHomeDir;
      if (hostHomeDir.length >= 2 && hostHomeDir[1] === ':') {
        env.HOMEDRIVE = hostHomeDir.slice(0, 2);
        env.HOMEPATH = hostHomeDir.slice(2) || '\\';
      }
    }

    if (context.terminalProfileSummary) {
      env.AGLIT_TERMINAL_PROFILE_SUMMARY = context.terminalProfileSummary;
    }

    return env;
  }

  async prepareSession(
    agentId: string,
    sessionId: string,
    _sessionPath: string,
    workingDirectory: string,
    context?: PrepareSessionContext
  ): Promise<void> {
    console.log(
      `[CodexAdapter] Preparing session for agent ${agentId} (${sessionId}) at ${workingDirectory}`
    );

    // The session directory is Aglit-owned and safe to initialize. The caller's working directory
    // may be the user's home directory or another broad scope; initializing Git there makes later
    // provider discovery traverse unrelated files and can stall the entire Electron main process.
    await ensureCodexMemoryGitBaseline(_sessionPath);

    // Seed a minimal Codex home in the session workspace so the sandboxed process can authenticate
    // and load cached model metadata (without copying large history/session files).
    const sessionHomes = [path.join(_sessionPath, '.codex-home')];

    for (const sessionHome of sessionHomes) {
      const sessionCodexDir = path.join(sessionHome, '.codex');
      const sessionXdgCodexDir = path.join(sessionHome, '.config', 'codex');

      try {
        fs.mkdirSync(sessionCodexDir, { recursive: true, mode: 0o700 });
        fs.mkdirSync(sessionXdgCodexDir, { recursive: true, mode: 0o700 });
        await ensureCodexMemoryGitBaseline(path.join(sessionCodexDir, 'memories'));

        const appCodexDir = PathManager.getCodexConfigDir();
        const legacyCodexDir = path.join(os.homedir(), '.codex');
        const seedSourceDirs = [appCodexDir, legacyCodexDir];
        // Never inherit config.toml into the session-scoped Codex home.
        // The session config is generated by Aglit and must stay authoritative so
        // old CLI-era flags from a user's global config cannot leak into the
        // per-session MCP/tool configuration.
        const seedFiles = ['models_cache.json', 'version.json'];
        const seedDirectories = ['skills', 'vendor_imports'];
        const codexComputerUseEnabled = context?.env?.AGLIT_CODEX_COMPUTER_USE_ENABLED === '1';
        // Session authentication belongs exclusively to the Aglit model proxy.
        for (const authPath of [
          path.join(sessionCodexDir, 'auth.json'),
          path.join(sessionXdgCodexDir, 'auth.json'),
        ]) {
          fs.rmSync(authPath, { force: true });
        }
        for (const fileName of seedFiles) {
          const dest = path.join(sessionCodexDir, fileName);
          if (fs.existsSync(dest)) {
            continue;
          }
          for (const sourceDir of seedSourceDirs) {
            const src = path.join(sourceDir, fileName);
            if (!fs.existsSync(src)) {
              continue;
            }
            try {
              fs.copyFileSync(src, dest);
              break;
            } catch (error) {
              console.warn(
                `⚠️ [CodexAdapter] Failed to seed ${fileName} from ${sourceDir} into session HOME:`,
                error
              );
            }
          }
        }

        for (const dirName of seedDirectories) {
          seedDirectoryFromSources(dirName, seedSourceDirs, sessionCodexDir);
        }
        materializeCodexValidationSkills({
          projectRoot: workingDirectory,
          codexSkillsDirectory: path.join(sessionCodexDir, 'skills'),
        });
        // Codex expands the bundled marketplace into .tmp/plugins. That checkout is immutable
        // runtime content (and includes its own Git object database), not session trace data.
        // Reuse the host checkout so thousands of durable sessions do not each retain ~50 MB.
        if (codexComputerUseEnabled) {
          try {
            fs.mkdirSync(path.join(appCodexDir, '.tmp', 'plugins'), {
              recursive: true,
              mode: 0o700,
            });
          } catch (error) {
            console.warn(
              '⚠️ [CodexAdapter] Failed to ensure shared Codex plugin runtime cache:',
              error
            );
          }
        }
        linkRelativeDirectoryFromSources(
          path.join('.tmp', 'plugins'),
          codexComputerUseEnabled ? seedSourceDirs : [],
          sessionCodexDir
        );
        if (codexComputerUseEnabled) {
          linkRelativeDirectoryFromSources(
            path.join('.tmp', 'bundled-marketplaces', 'openai-bundled'),
            seedSourceDirs,
            sessionCodexDir
          );
          linkRelativeDirectoryFromSources(
            path.join('plugins', 'cache', 'openai-bundled', 'computer-use'),
            seedSourceDirs,
            sessionCodexDir
          );
        }

        for (const staleConfigPath of [
          path.join(sessionCodexDir, 'config.toml'),
          path.join(sessionXdgCodexDir, 'config.toml'),
        ]) {
          try {
            if (fs.existsSync(staleConfigPath)) {
              fs.rmSync(staleConfigPath, { force: true });
            }
          } catch (error) {
            console.warn(
              `⚠️ [CodexAdapter] Failed to clear stale session Codex config at ${staleConfigPath}:`,
              error
            );
          }
        }

        const rgPath = resolveCodexNativeSearchBinary();
        const configuredSearchWorkspace =
          context?.env?.AGLIT_CODEX_NATIVE_SEARCH_WORKSPACE_PATH?.trim();
        let canonicalSearchWorkspace: string | null = null;
        if (configuredSearchWorkspace) {
          try {
            canonicalSearchWorkspace = fs.realpathSync(configuredSearchWorkspace);
            if (!fs.statSync(canonicalSearchWorkspace).isDirectory()) {
              canonicalSearchWorkspace = null;
            }
          } catch {
            canonicalSearchWorkspace = null;
          }
        }
        const nativeSearchHookPath = path.join(
          sessionCodexDir,
          'hooks',
          CODEX_NATIVE_SEARCH_HOOK_FILENAME
        );
        if (rgPath && canonicalSearchWorkspace) {
          ensureFileWithContent(
            nativeSearchHookPath,
            buildCodexNativeSearchGuardSource({
              rgPath,
              workspacePath: canonicalSearchWorkspace,
              memoryPath: path.join(sessionCodexDir, 'memories'),
            })
          );
        } else if (fs.existsSync(nativeSearchHookPath)) {
          fs.rmSync(nativeSearchHookPath, { force: true });
        }
      } catch (error) {
        console.warn(
          `⚠️ [CodexAdapter] Failed to prepare session-scoped Codex HOME at ${sessionHome}:`,
          error
        );
      }
    }
  }

  handleStreamEvent(_event: any, _context: StreamEventContext): StreamEventResult | null {
    return null;
  }

  attachImage(imagePath: string, mimeType: string, sanitizedArgs: SanitizedArgs): SanitizedArgs {
    const cliArgs = [...sanitizedArgs.cliArgs];
    let promptArg: string | undefined;

    // When --image is used in Codex CLI, the prompt MUST come from stdin, not as a positional arg.
    // Extract and remove the prompt from cliArgs so buildStdinContent can provide it.
    if (!sanitizedArgs.isInteractive && cliArgs.length > 0) {
      const candidate = cliArgs[cliArgs.length - 1];
      // Non-interactive runs append the prompt as the final argument – capture it for stdin
      if (typeof candidate === 'string' && !candidate.startsWith('-')) {
        promptArg = candidate;
        cliArgs.pop();
      }
    }

    const existingLongImageIndex = cliArgs.indexOf('--image');
    const existingShortImageIndex = cliArgs.indexOf('-i');
    if (existingLongImageIndex >= 0 && existingLongImageIndex + 1 < cliArgs.length) {
      cliArgs.splice(existingLongImageIndex, 2);
    } else if (existingShortImageIndex >= 0 && existingShortImageIndex + 1 < cliArgs.length) {
      cliArgs.splice(existingShortImageIndex, 2);
    }

    const execIndex = cliArgs.indexOf('exec');
    const resumeIndex = cliArgs.indexOf('resume', execIndex + 1);
    // `resume` is a Codex subcommand with its own --image option. Putting --image before the
    // subcommand makes the top-level variadic image argument consume `resume` and the remaining
    // flags, so Codex eventually rejects the stdin marker as an unexpected `-` argument.
    const insertionIndex = resumeIndex >= 0 ? resumeIndex + 1 : execIndex >= 0 ? execIndex + 1 : 0;
    cliArgs.splice(insertionIndex, 0, '--image', imagePath);

    console.log(`[CodexAdapter] attachImage: final cliArgs=`, cliArgs);

    // Do NOT re-add promptArg to cliArgs - it must come from stdin when using --image

    return {
      ...sanitizedArgs,
      cliArgs,
      // Store image attachment info so buildStdinContent can provide the prompt
      imageAttachment: {
        path: imagePath,
        mimeType,
        prompt: promptArg || sanitizedArgs.promptText,
      },
    };
  }

  buildStdinContent(imageAttachment: {
    path: string;
    mimeType: string;
    prompt?: string;
  }): string | null {
    // When using --image in Codex CLI, the prompt must come from stdin
    if (imageAttachment.prompt) {
      return imageAttachment.prompt;
    }
    return null;
  }

  handleInvocationStart(payload: InvocationStartPayload, context: AdapterInvocationContext): void {
    this.getRuntime(context).handleInvocationStart(payload);
  }

  shouldFilterPlainTextLine(line: string, context: AdapterInvocationContext): boolean {
    return this.getRuntime(context).shouldFilterPlainTextLine(line);
  }

  handleStdoutChunk(payload: StdoutChunkPayload, context: AdapterInvocationContext): void {
    this.getRuntime(context).handleStdoutChunk(payload);
  }

  handleStderrChunk(payload: StderrChunkPayload, context: AdapterInvocationContext): void {
    this.getRuntime(context).handleStderrChunk(payload);
  }

  handleInvocationEvent(event: any, context: AdapterInvocationContext): StreamEventResult | null {
    return this.getRuntime(context).handleInvocationEvent(event);
  }

  handleProcessExit(context: AdapterInvocationContext): ProcessExitResult | void {
    return this.getRuntime(context).handleProcessExit();
  }
}

class CodexInvocationRuntime {
  private readonly toolExecutions: any[] = [];
  private readonly blockedCommandIds = new Set<string>();
  private readonly codexMcpToolIndex = new Map<string, CodexMcpToolStartInfo[]>();
  private codexLineBuffer = '';
  private codexPendingTool: CodexToolExecutionState | null = null;
  private readonly diagnosticFilter = createCodexDiagnosticFilter();
  private hasEmittedAssistantMessage = false;
  private terminalTurnFailure: ProviderEventPayload | null = null;
  private terminalResponseDelivered = false;
  private lastAssistantMessageText: string | null = null;
  private finalAssistantMessageText: string | null = null;
  private lastCodexThoughtText: string | null = null;
  private appendedOutputLength = 0;
  private reasoningSegments: Array<{ start: number; end: number }> = [];
  private invocationStartedAtMs = Date.now();

  constructor(private readonly context: AdapterInvocationContext) {}

  handleInvocationStart(payload: InvocationStartPayload): void {
    const { verboseLog, runtimeState, sessionPath } = this.context;
    const combinedPrompt = payload.prompt ?? '';

    this.invocationStartedAtMs = Date.now();
    this.hasEmittedAssistantMessage = false;
    this.terminalTurnFailure = null;
    this.lastAssistantMessageText = null;
    this.finalAssistantMessageText = null;
    this.lastCodexThoughtText = null;
    this.appendedOutputLength = 0;
    this.reasoningSegments = [];

    verboseLog(
      `📝 [CodexAdapter] Final prompt (${combinedPrompt.length} chars) prepared for Codex`
    );

    const codexLogPath = path.join(sessionPath, 'codex-cli.log');
    try {
      this.closeProviderLogStream();
      const stream = fs.createWriteStream(codexLogPath, { flags: 'a' });
      runtimeState.providerLogStream = stream;
      stream.write(`\n=== Codex invocation started ${new Date().toISOString()} ===\n`);
      if (combinedPrompt) {
        stream.write(`[PROMPT PREVIEW] ${combinedPrompt.slice(0, 4000)}\n`);
      }
    } catch (error) {
      console.warn('⚠️ [CodexAdapter] Failed to open Codex log file:', error);
      runtimeState.providerLogStream = null;
    }
  }

  shouldFilterPlainTextLine(line: string): boolean {
    return this.diagnosticFilter.shouldSkip(line);
  }

  handleStdoutChunk(payload: StdoutChunkPayload): void {
    const chunk = payload.stripped;
    if (!chunk) {
      return;
    }

    this.codexLineBuffer += chunk;
    let newlineIndex = this.codexLineBuffer.indexOf('\n');
    while (newlineIndex !== -1) {
      const line = this.codexLineBuffer.slice(0, newlineIndex);
      this.codexLineBuffer = this.codexLineBuffer.slice(newlineIndex + 1);
      // Log complete provider events rather than arbitrary stdout chunks. Tool results can contain
      // data-URL images that span many process chunks; redacting each chunk independently leaks the
      // middle of the payload and turns resumable session logs into multi-megabyte image stores.
      // Parsing still receives the original line, while the diagnostic log keeps only metadata and
      // the session-scoped proof paths returned alongside the image.
      this.writeProviderLog('[STDOUT]', line);
      this.processCodexOutputLine(line);
      newlineIndex = this.codexLineBuffer.indexOf('\n');
    }
  }

  handleStderrChunk(payload: StderrChunkPayload): void {
    const chunk = payload.stripped || payload.raw;
    if (!chunk || !chunk.trim()) {
      return;
    }
    this.writeProviderLog('[STDERR]', chunk);
  }

  private writeProviderLog(prefix: string, value: string): void {
    const stream = this.context.runtimeState.providerLogStream as
      | { write: (chunk: string) => void }
      | null
      | undefined;
    if (!stream || typeof stream.write !== 'function') {
      return;
    }
    try {
      const redacted = redactCodexDiagnostic(value);
      stream.write(`${prefix} ${redacted.endsWith('\n') ? redacted : `${redacted}\n`}`);
    } catch (error) {
      console.warn('⚠️ [CodexAdapter] Failed to write provider diagnostic log:', error);
    }
  }

  private closeProviderLogStream(): void {
    const stream = this.context.runtimeState.providerLogStream as
      | { end?: () => void; destroy?: () => void }
      | null
      | undefined;
    this.context.runtimeState.providerLogStream = null;
    if (!stream) {
      return;
    }
    try {
      if (typeof stream.end === 'function') {
        stream.end();
      } else if (typeof stream.destroy === 'function') {
        stream.destroy();
      }
    } catch (error) {
      console.warn('⚠️ [CodexAdapter] Failed to close provider diagnostic log:', error);
    }
  }

  private processCodexOutputLine(rawLine: string): void {
    const trimmedLine = rawLine.trim();
    const sanitizedLine = stripAnsi(trimmedLine);
    if (!trimmedLine) {
      return;
    }

    const viewImageMatch = sanitizedLine.match(/^(?:\[[^\]]+\]\s*)?viewed image(?:\s+|:\s*)(.+)$/i);
    if (viewImageMatch) {
      const imagePath = viewImageMatch[1]?.trim();
      if (imagePath) {
        void mirrorProviderReadTool({
          context: this.context,
          provider: 'codex',
          toolName: 'view_image',
          toolInput: { path: imagePath },
        });
      }
      return;
    }

    const toolStartMatch = sanitizedLine.match(/^\[(.+?)\]\s+tool\s+([A-Za-z0-9_.-]+)\((.*)\)$/);
    if (toolStartMatch) {
      if (
        this.codexPendingTool &&
        this.codexPendingTool.collectingResult &&
        this.codexPendingTool.resultLines.length > 0
      ) {
        const pendingResult = this.safeParseJson(this.codexPendingTool.resultLines.join('\n'));
        this.finalizeCodexTool(
          this.codexPendingTool,
          pendingResult ?? this.codexPendingTool.resultLines.join('\n')
        );
      }

      let parsedArguments: Record<string, any> = {};
      if (toolStartMatch[3]) {
        try {
          parsedArguments = JSON.parse(toolStartMatch[3]);
        } catch (parseError) {
          console.warn('⚠️ [CodexAdapter] Failed to parse Codex tool arguments:', parseError);
        }
      }

      const startedAtIso = this.parseCodexTimestamp(toolStartMatch[1]);
      void mirrorProviderReadTool({
        context: this.context,
        provider: 'codex',
        toolName: toolStartMatch[2],
        toolInput: parsedArguments,
      });

      this.codexPendingTool = {
        id: crypto.randomUUID(),
        toolName: toolStartMatch[2],
        arguments: parsedArguments,
        startedAtIso,
        completedAtIso: undefined,
        waitingForResult: false,
        collectingResult: false,
        resultLines: [],
        isError: false,
      };
      this.emitCodexToolStart(this.codexPendingTool);
      return;
    }

    if (this.codexPendingTool && !this.codexPendingTool.collectingResult) {
      const toolResultHeaderMatch = sanitizedLine.match(
        /^\[(.+?)\]\s+([A-Za-z0-9_.-]+)\((.*)\)\s+(success|error)[^:]*:/i
      );
      if (toolResultHeaderMatch && toolResultHeaderMatch[2] === this.codexPendingTool.toolName) {
        this.codexPendingTool.completedAtIso = this.parseCodexTimestamp(toolResultHeaderMatch[1]);
        this.codexPendingTool.isError = toolResultHeaderMatch[4].toLowerCase() !== 'success';
        this.codexPendingTool.waitingForResult = true;
        this.codexPendingTool.resultLines = [];
        return;
      }
    }

    if (this.codexPendingTool && this.codexPendingTool.waitingForResult) {
      this.codexPendingTool.waitingForResult = false;
      this.codexPendingTool.collectingResult = true;
      this.codexPendingTool.resultLines = sanitizedLine ? [sanitizedLine] : [];

      if (sanitizedLine.startsWith('{') || sanitizedLine.startsWith('[')) {
        const immediateParse = this.safeParseJson(sanitizedLine);
        if (immediateParse !== null) {
          this.finalizeCodexTool(this.codexPendingTool, immediateParse);
          this.codexPendingTool = null;
        }
      } else if (!trimmedLine) {
        this.finalizeCodexTool(this.codexPendingTool, {
          content: [{ type: 'text', text: '' }],
          isError: this.codexPendingTool.isError,
        });
        this.codexPendingTool = null;
      }
      return;
    }

    if (this.codexPendingTool && this.codexPendingTool.collectingResult) {
      if (sanitizedLine === '') {
        const textResult = this.codexPendingTool.resultLines.join('\n').trim();
        this.finalizeCodexTool(
          this.codexPendingTool,
          textResult || {
            content: [{ type: 'text', text: '' }],
            isError: this.codexPendingTool.isError,
          }
        );
        this.codexPendingTool = null;
        return;
      }
      this.codexPendingTool.resultLines.push(sanitizedLine);
      const joined = this.codexPendingTool.resultLines.join('\n');
      const parsed = this.safeParseJson(joined);
      if (parsed !== null) {
        this.finalizeCodexTool(this.codexPendingTool, parsed);
        this.codexPendingTool = null;
      }
    }
  }

  private safeParseJson(value: string): any | null {
    try {
      return JSON.parse(value);
    } catch {
      return null;
    }
  }

  private parseCodexTimestamp(value: string | undefined): string {
    if (!value) {
      return new Date().toISOString();
    }

    const normalized = value.endsWith('Z') ? value : `${value}Z`;
    const parsed = new Date(normalized);
    if (Number.isNaN(parsed.getTime())) {
      return new Date().toISOString();
    }
    return parsed.toISOString();
  }

  // Tool events are emitted by agent-management-service, not adapters
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  private emitCodexToolStart(_toolState: CodexToolExecutionState): void {
    // No-op: tool events come from agent-management-service
  }

  private normalizeCodexResponse(rawResult: any, isError: boolean): any {
    if (rawResult && typeof rawResult === 'object') {
      const response = rawResult;
      response.isError = Boolean(isError || response.isError);
      response._meta = {
        ...(response._meta || {}),
        source: 'codex',
      };
      return response;
    }

    const fallbackText =
      typeof rawResult === 'string' ? rawResult : JSON.stringify(rawResult, null, 2);

    return {
      content: [{ type: 'text', text: fallbackText }],
      isError: Boolean(isError),
      _meta: {
        source: 'codex',
      },
    };
  }

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  private finalizeCodexTool(_toolState: CodexToolExecutionState, _rawResult: any): void {
    // No-op: tool events come from agent-management-service
  }

  handleInvocationEvent(event: any): StreamEventResult | null {
    if (!event || typeof event !== 'object') {
      return null;
    }

    const { verboseLog, logAssistantMessage, safeWrite, sessionId } = this.context;
    const usageWarning = recordDelegatedRepairProviderEvent(sessionId, 'codex', event);
    if (usageWarning) {
      safeWrite({
        type: 'provider_usage_warning',
        provider: 'codex',
        message: usageWarning.message,
        details: {
          severity: usageWarning.severity,
          fingerprint: usageWarning.fingerprint,
        },
        sessionId,
      });
    }

    // Failed invocations cannot finalize the chat through a late final-answer event.
    if (
      this.terminalTurnFailure &&
      (event.type === 'response_item' ||
        (event.type === 'event_msg' && event.payload?.type === 'task_complete'))
    ) {
      return { handled: true };
    }

    if (event.type === 'response_item' && event.payload && typeof event.payload === 'object') {
      const payload = event.payload as Record<string, unknown>;
      const phase = typeof payload.phase === 'string' ? payload.phase.trim().toLowerCase() : '';
      const role = typeof payload.role === 'string' ? payload.role.trim().toLowerCase() : '';
      if (payload.type === 'message' && role === 'assistant' && phase === 'final_answer') {
        if (this.terminalResponseDelivered) return { handled: true };
        const content = Array.isArray(payload.content) ? payload.content : [];
        const text = content
          .map(item =>
            item &&
            typeof item === 'object' &&
            (item as Record<string, unknown>).type === 'output_text'
              ? (item as Record<string, unknown>).text
              : ''
          )
          .filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
          .join('\n')
          .trim();
        if (text) {
          safeWrite({
            type: 'session_finalized',
            finalMessage: text,
            finalMessageSource: 'provider_final_answer',
            hiddenFromConversation: false,
            timestamp: new Date().toISOString(),
          });
        }
        return { handled: true };
      }
    }

    if (event.type === 'event_msg' && event.payload && typeof event.payload === 'object') {
      const payload = event.payload as Record<string, unknown>;
      if (payload.type === 'task_complete') {
        if (this.terminalResponseDelivered) return { handled: true };
        const lastAgentMessage =
          typeof payload.last_agent_message === 'string' ? payload.last_agent_message.trim() : '';
        if (lastAgentMessage) {
          safeWrite({
            type: 'session_finalized',
            finalMessage: lastAgentMessage,
            finalMessageSource: 'provider_final_answer',
            hiddenFromConversation: false,
            timestamp: new Date().toISOString(),
          });
          return { handled: true };
        }
      }
    }

    if (event.type === 'session.created') {
      verboseLog('✅ [Codex] Session created:', event.session_id);
      return { handled: true };
    }

    // Handle turn.failed - this includes usage limit errors
    if (event.type === 'turn.failed') {
      const errorMessage =
        typeof event.error === 'string'
          ? event.error
          : typeof event.error?.message === 'string'
            ? event.error.message
            : JSON.stringify(event.error) || 'Codex turn failed without error details.';

      verboseLog('❌ [Codex] Turn failed:', errorMessage);

      const errorRecord =
        event.error && typeof event.error === 'object'
          ? (event.error as Record<string, unknown>)
          : null;
      const statusFromEvent =
        typeof errorRecord?.status === 'number'
          ? errorRecord.status
          : typeof errorRecord?.statusCode === 'number'
            ? errorRecord.statusCode
            : null;
      const statusFromMessage = (() => {
        const match = errorMessage.match(
          /\b(?:status|http|code)\s*[:=]?\s*(401|403|422|429|502|503|504)\b/i
        );
        return match ? Number.parseInt(match[1], 10) : null;
      })();
      const status = statusFromEvent ?? statusFromMessage;
      const isUsageLimitError = status === 429;

      let userMessage: string;
      if (isUsageLimitError) {
        userMessage = `⚠️ **Codex Usage Limit Reached**\n\n${errorMessage}\n\nYou can purchase more credits or wait until your limit resets to continue using Codex.`;
      } else {
        userMessage = `⚠️ **Codex Error**\n\n${errorMessage}`;
      }

      const quotaMetadata = isUsageLimitError
        ? { providerEventType: 'provider_quota_exceeded', provider: 'codex' }
        : { providerEventType: 'provider_error', provider: 'codex' };
      if (isUsageLimitError) {
        recordDelegatedRepairQuotaFailure(sessionId, 'codex');
      }
      // The request handler owns bounded retries and final error delivery.
      this.terminalTurnFailure = {
        type: isUsageLimitError ? 'provider_quota_exceeded' : 'provider_error',
        message: userMessage,
        details: {
          error: errorMessage,
          ...(status != null ? { status } : {}),
          metadata: quotaMetadata,
        },
      };

      return { handled: true };
    }

    // Handle error events (these may come before turn.failed for transient errors like reconnecting)
    if (event.type === 'error' && event.message) {
      const errorMessage =
        typeof event.message === 'string' ? event.message : JSON.stringify(event.message);

      // Skip "Reconnecting..." messages as they're transient
      if (errorMessage.includes('Reconnecting...')) {
        verboseLog('🔄 [Codex] Reconnecting:', errorMessage);
        return { handled: true };
      }

      verboseLog('⚠️ [Codex] Error event:', errorMessage);
      // Don't emit error events as messages - they'll be followed by turn.failed
      // which we handle above with a proper user message
      return { handled: true };
    }

    if (event.type === 'turn.started') {
      this.terminalResponseDelivered = false;
    }

    if (event.type === 'item.completed' && event.item) {
      const item = event.item;
      const rawItemType =
        (typeof item.item_type === 'string' ? item.item_type : undefined) ??
        (typeof item.type === 'string' ? item.type : undefined) ??
        '';
      const normalizedItemType = rawItemType.toLowerCase();
      if (
        normalizedItemType === 'mcp_tool_call' &&
        item.server === `aglit-${this.context.agentId.replace(/[^a-zA-Z0-9_-]/g, '-')}` &&
        ((item.tool === 'p1_system' && item.arguments?.action === 'respond_to_user') ||
          (item.tool === 'p1_system__respond_to_user' &&
            (!item.arguments?.action || item.arguments.action === 'respond_to_user'))) &&
        item.status === 'completed' &&
        !item.error &&
        item.result?.isError !== true &&
        (isSuccessfulTerminalSystemToolResult({
          content: Array.isArray(item.result?.content)
            ? item.result.content
                .filter((block: { type?: string }) => block.type === 'text')
                .map((block: { text?: string }) => block.text)
                .join('\n')
            : undefined,
          isError: item.result?.isError,
        }) ||
          (item.result?._meta?.toolName === 'p1_system' &&
            item.result?._meta?.action === 'respond_to_user' &&
            item.result?.content?.some(
              (block: { type?: string; text?: string }) =>
                block.type === 'text' &&
                block.text?.split('\n')[0] === 'Response delivered to the user.'
            )))
      ) {
        this.terminalResponseDelivered = true;
        return { handled: true };
      }
      verboseLog(
        `🔍 [Codex] item.completed - item_type: ${rawItemType || 'undefined'}, keys: ${Object.keys(item).join(', ')}`
      );

      const isReasoning =
        normalizedItemType === 'reasoning' ||
        (typeof item.is_thinking === 'boolean' && item.is_thinking === true);
      const isCommandExecution =
        normalizedItemType === 'command_execution' ||
        normalizedItemType === 'command_result' ||
        normalizedItemType === 'command' ||
        typeof item.command === 'string';
      const isMcpToolExecution =
        normalizedItemType === 'mcp_tool_execution' ||
        normalizedItemType === 'mcp_tool' ||
        typeof item.tool_name === 'string';
      const isAssistantMessage =
        normalizedItemType === 'agent_message' ||
        normalizedItemType === 'assistant_message' ||
        normalizedItemType === 'message' ||
        (!isReasoning &&
          !isCommandExecution &&
          !isMcpToolExecution &&
          typeof item.text === 'string');

      const isFileChange =
        normalizedItemType === 'file_change' ||
        (Array.isArray(item.changes) && item.changes.length > 0);

      if (isCommandExecution) {
        const commandKey =
          (typeof item.id === 'string' && item.id) ||
          (typeof item.command === 'string' && item.command
            ? `command:${item.command}`
            : undefined) ||
          crypto.randomUUID();

        const commandText = typeof item.command === 'string' ? item.command : undefined;
        if (commandText) {
          void mirrorProviderNativeSearch({
            context: this.context,
            provider: 'codex-native-search',
            item: item as Record<string, unknown>,
          });
        }

        if (!this.blockedCommandIds.has(commandKey)) {
          this.blockedCommandIds.add(commandKey);
          if (!commandText || !parseCodexNativeSearchCommand(commandText)) {
            this.handleBlockedCommandExecution({
              toolId: commandKey,
              commandText,
            });
          }
        }

        return { handled: true };
      }

      if (isReasoning && typeof item.text === 'string') {
        this.lastCodexThoughtText = item.text.trim() || this.lastCodexThoughtText;
        verboseLog('💭 [Codex] Reasoning:', item.text);
        // Emit reasoning for thought bubble display in avatar mode (not spoken, not in chat history)
        safeWrite({
          type: 'message_added',
          message: {
            role: 'assistant',
            content: item.text,
            isReasoning: true,
            timestamp: new Date(),
          },
        });
        return { handled: true };
      }

      if (isMcpToolExecution) {
        // Mirror read/view_image operations so the session gets a corresponding p1_file view execution.
        // This is important for Codex, where `view_image` is a built-in tool and not an MCP tool.
        void mirrorProviderReadTool({
          context: this.context,
          provider: 'codex',
          toolName: item.tool_name ?? item.name ?? item.tool?.name,
          toolInput:
            item.arguments ??
            item.input ??
            item.args ??
            item.tool_input ??
            item.tool_arguments ??
            item.tool?.input ??
            item.tool?.arguments,
          toolUseId: item.id ?? item.tool_use_id ?? item.tool?.id,
        });
        return { handled: true };
      }

      // Tool/file-change events are emitted by agent-management-service, not adapters.
      if (isFileChange) {
        const changes = Array.isArray(item.changes) ? item.changes : [];
        for (const [index, change] of changes.entries()) {
          if (!change || typeof change !== 'object') {
            continue;
          }
          const changeRecord = change as Record<string, unknown>;
          const filePath = typeof changeRecord.path === 'string' ? changeRecord.path.trim() : '';
          const kind = typeof changeRecord.kind === 'string' ? changeRecord.kind.trim() : '';
          if (!filePath || kind === 'delete') {
            continue;
          }
          // The native Codex edit has already completed. Mirror only its resulting file into
          // Aglit's file-activity surface; this does not put p1_file in the model's execution loop.
          void mirrorProviderReadTool({
            context: this.context,
            provider: 'codex-native-edit',
            toolName: 'read_file',
            toolInput: { path: filePath },
            toolUseId: `${typeof item.id === 'string' ? item.id : 'file-change'}:${index}`,
          });
        }
        return { handled: true };
      }

      if (isAssistantMessage && typeof item.text === 'string') {
        if (!item.text.trim()) return { handled: true };
        if (this.terminalResponseDelivered) {
          // The tool already persisted and streamed the authoritative final answer.
          // Codex may emit a paraphrase without a phase before exiting; it is not a thought.
          return { handled: true };
        }
        const itemPhase = typeof item.phase === 'string' ? item.phase.trim().toLowerCase() : '';
        const isFinalAnswer = itemPhase === 'final_answer';
        if (this.terminalTurnFailure) {
          return { handled: true };
        }
        if (!isFinalAnswer) {
          if (itemPhase.length === 0) {
            this.lastCodexThoughtText = item.text.trim() || this.lastCodexThoughtText;
            this.hasEmittedAssistantMessage = true;
            this.lastAssistantMessageText = item.text;
            logAssistantMessage(item.text, {
              metadata: {
                messageType: 'thought',
                providerItemType: normalizedItemType || rawItemType || 'agent_message',
              },
            });
            safeWrite({
              type: 'message_added',
              message: {
                role: 'assistant',
                content: item.text,
                timestamp: new Date(),
                messageType: 'thought',
                metadata: {
                  providerItemType: normalizedItemType || rawItemType || 'agent_message',
                },
              },
            });
            this.context.verboseLog(
              'ℹ️ [CodexAdapter] Streamed assistant text item without final phase as thought; not treating it as final.',
              {
                preview: item.text.slice(0, 160),
              }
            );
            return { handled: true };
          }
          this.context.verboseLog('ℹ️ [CodexAdapter] Suppressed non-final assistant text item.', {
            phase: itemPhase || 'unknown',
            preview: item.text.slice(0, 160),
          });
          return { handled: true };
        }
        this.hasEmittedAssistantMessage = true;
        const finalText = replaceGeneratedImageAttachmentLinks(
          item.text,
          this.context,
          this.invocationStartedAtMs
        );
        this.lastAssistantMessageText = finalText;
        this.finalAssistantMessageText = finalText;
        logAssistantMessage(finalText);
        safeWrite({
          type: 'session_finalized',
          finalMessage: finalText,
          hiddenFromConversation: false,
          timestamp: new Date().toISOString(),
        });
        this.appendStreamingOutput(finalText + '\n');
        safeWrite({
          type: 'message_added',
          message: {
            role: 'assistant',
            content: finalText,
            timestamp: new Date(),
          },
        });
        return { handled: true };
      }

      return { handled: true };
    }

    return null;
  }

  handleProcessExit(): ProcessExitResult | void {
    if (this.codexLineBuffer.trim()) {
      this.writeProviderLog('[STDOUT]', this.codexLineBuffer);
      this.processCodexOutputLine(this.codexLineBuffer);
      this.codexLineBuffer = '';
    }

    this.writeProviderLog('[EXIT]', `Codex process exited ${new Date().toISOString()}`);
    this.closeProviderLogStream();

    if (this.codexPendingTool && this.codexPendingTool.resultLines.length > 0) {
      const parsed = this.safeParseJson(this.codexPendingTool.resultLines.join('\n'));
      this.finalizeCodexTool(
        this.codexPendingTool,
        parsed ?? this.codexPendingTool.resultLines.join('\n')
      );
      this.codexPendingTool = null;
    }

    if (this.terminalTurnFailure) {
      return { providerEvent: this.terminalTurnFailure };
    }
    if (this.terminalResponseDelivered) {
      return undefined;
    }

    const finalAssistantMessage = this.finalAssistantMessageText?.trim();
    if (finalAssistantMessage) {
      return {
        assistantResponse: replaceGeneratedImageAttachmentLinks(
          finalAssistantMessage,
          this.context,
          this.invocationStartedAtMs
        ),
      };
    }

    const lastAssistantMessage = this.lastAssistantMessageText?.trim();
    if (lastAssistantMessage) {
      this.context.verboseLog(
        'ℹ️ [CodexAdapter] Using latest unphased assistant message as clean-exit fallback.',
        { preview: lastAssistantMessage.slice(0, 160) }
      );
      return {
        assistantResponse: replaceGeneratedImageAttachmentLinks(
          lastAssistantMessage,
          this.context,
          this.invocationStartedAtMs
        ),
      };
    }

    const assistantOutput = this.context.getAssistantOutput();
    if (!assistantOutput || !assistantOutput.trim()) {
      const generatedImageResponse = buildGeneratedImageAssistantResponse(
        this.context,
        this.invocationStartedAtMs
      );
      if (generatedImageResponse) {
        return { assistantResponse: generatedImageResponse };
      }
      return undefined;
    }

    const adjustedOutput = this.stripReasoningFromOutput(assistantOutput);
    if (!adjustedOutput.trim()) {
      const generatedImageResponse = buildGeneratedImageAssistantResponse(
        this.context,
        this.invocationStartedAtMs
      );
      if (generatedImageResponse) {
        return { assistantResponse: generatedImageResponse };
      }
      this.context.verboseLog(
        'ℹ️ [CodexAdapter] Skipping fallback assistant response because only reasoning text was emitted.'
      );
      return undefined;
    }

    const finalMessage = extractFinalCodexMessage(adjustedOutput);
    if (finalMessage) {
      const preparedFinalMessage = replaceGeneratedImageAttachmentLinks(
        finalMessage,
        this.context,
        this.invocationStartedAtMs
      );
      const finalForEvent = stripAnsi(finalMessage).replace(/[\s\u00A0]+$/, '');
      if (finalForEvent.trim()) {
        this.context.safeWrite({ type: 'output', data: `${finalForEvent}\n` });
      }
      return { assistantResponse: preparedFinalMessage };
    }

    return undefined;
  }

  private appendStreamingOutput(chunk: string, options?: { reasoning?: boolean }): void {
    if (!chunk) {
      return;
    }

    this.context.appendAssistantOutput(chunk);

    const start = this.appendedOutputLength;
    this.appendedOutputLength += chunk.length;

    if (options?.reasoning && chunk.length > 0) {
      this.reasoningSegments.push({ start, end: this.appendedOutputLength });
    }
  }

  private stripReasoningFromOutput(output: string): string {
    if (
      this.reasoningSegments.length === 0 ||
      this.appendedOutputLength === 0 ||
      output.length < this.appendedOutputLength
    ) {
      return output;
    }

    let cursor = 0;
    let result = '';

    for (const segment of this.reasoningSegments) {
      const start = Math.max(0, Math.min(segment.start, output.length));
      const end = Math.max(start, Math.min(segment.end, output.length));

      if (start > cursor) {
        result += output.slice(cursor, start);
      }

      cursor = Math.max(cursor, end);
    }

    if (cursor < output.length) {
      result += output.slice(cursor);
    }

    return result;
  }

  private handleBlockedCommandExecution(params: { toolId?: string; commandText?: string }): void {
    const attemptedCommand = params.commandText ? params.commandText.trim() : undefined;
    if (shouldHideShellWarning()) {
      this.context.verboseLog(
        '🚫 [Codex] Blocked direct command execution attempt (suppressed warning).',
        attemptedCommand ? `Command: ${attemptedCommand}` : ''
      );
      return;
    }

    const guidanceLines = [
      'Direct shell access is disabled in this Aglit session.',
      'Use the MCP terminal tools to run commands instead:',
      '1. Open a terminal with `p1_terminal` `{"action":"open"}`.',
      '2. Send commands via `p1_terminal` `{"action":"type"}` (include \\n for Enter).',
      '   Use `p1_file` with `action:"patch"` or `action:"update"` for edits; use `action:"write"` only for new files or intentional full-file replacement.',
      '3. Read output with `p1_terminal` `{"action":"view","windowId":"<terminal-id>"}`.',
      '4. Close terminals with `p1_terminal` `{"action":"close"}` when finished.',
    ];
    if (attemptedCommand) {
      guidanceLines.push('', `Attempted command: \`${attemptedCommand}\``);
    }
    const guidance = guidanceLines.join('\n');

    this.context.verboseLog(
      '🚫 [Codex] Blocked direct command execution attempt.',
      attemptedCommand ? `Command: ${attemptedCommand}` : ''
    );

    this.context.logAssistantMessage(guidance, {
      metadata: {
        blockedCommandExecution: true,
        hidden: true,
        ...(attemptedCommand ? { attemptedCommand } : {}),
      },
    });
  }
}

function extractToolErrorText(input: unknown): string | undefined {
  const normalize = (value?: string): string | undefined => {
    if (!value) {
      return undefined;
    }
    const trimmed = stripAnsi(value).trim();
    if (!trimmed) {
      return undefined;
    }
    return trimmed.length > 400 ? `${trimmed.slice(0, 400).trimEnd()}…` : trimmed;
  };

  if (!input) {
    return undefined;
  }

  if (typeof input === 'string') {
    return normalize(input);
  }

  if (typeof input !== 'object') {
    return undefined;
  }

  const record = input as Record<string, unknown>;

  if (typeof record.error === 'string') {
    return normalize(record.error);
  }
  if (typeof record.message === 'string') {
    return normalize(record.message);
  }
  if (typeof record.response === 'string') {
    return normalize(record.response);
  }

  if (record.response && typeof record.response === 'object') {
    const nested = extractToolErrorText(record.response);
    if (nested) {
      return nested;
    }
  }

  if (typeof record.details === 'string') {
    return normalize(record.details);
  }

  return normalize(JSON.stringify(record));
}

export interface CodexToolExecutionState {
  id: string;
  toolName: string;
  displayName?: string;
  arguments: Record<string, any>;
  startedAtIso?: string;
  completedAtIso?: string;
  waitingForResult?: boolean;
  collectingResult?: boolean;
  resultLines: string[];
  isError?: boolean;
  fileName?: string;
  filePath?: string;
}

export interface CodexMcpToolStartInfo {
  toolId: string;
  toolName: string;
  argumentsHash: string;
  startedAt: number;
}

const CODEX_DIAGNOSTIC_LINE_REGEX =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z\s+(?:TRACE|DEBUG|INFO|WARN|ERROR)\s+codex_[a-zA-Z0-9_:]+:/;

const CODEX_DIAGNOSTIC_CONTINUATION_REGEX =
  /^(?:Caused by:|Stack backtrace:|\d+:|\d+\s+-|\s*at\s+)/i;

export const createCodexDiagnosticFilter = () => {
  const disableFilter = (
    process.env.CODEX_LOG_LEVEL ??
    process.env.AGLIT_FORCE_CODEX_DIAGNOSTICS ??
    ''
  )
    .toLowerCase()
    .includes('debug');
  let suppressingDiagnostics = false;

  return {
    shouldSkip(line: string): boolean {
      if (disableFilter) {
        return false;
      }
      const trimmed = line.trim();
      if (trimmed.length === 0) {
        suppressingDiagnostics = false;
        return false;
      }

      if (CODEX_DIAGNOSTIC_LINE_REGEX.test(trimmed)) {
        suppressingDiagnostics = true;
        return true;
      }

      if (!suppressingDiagnostics) {
        return false;
      }

      if (
        CODEX_DIAGNOSTIC_CONTINUATION_REGEX.test(trimmed) ||
        trimmed.toLowerCase().startsWith('caused by:')
      ) {
        return true;
      }

      suppressingDiagnostics = false;
      return false;
    },
  };
};

export const extractFinalCodexMessage = (rawOutput: string): string => {
  if (!rawOutput) {
    return '';
  }

  const normalized = rawOutput.replace(/\r/g, '');
  const lines = normalized.split('\n');
  let lastPromptIndex = -1;

  for (let index = 0; index < lines.length; index += 1) {
    const sanitized = stripAnsi(lines[index]).trim();
    if (sanitized.endsWith('codex')) {
      lastPromptIndex = index;
    }
  }

  if (lastPromptIndex === -1) {
    return stripAnsi(normalized).trim();
  }

  const collected: string[] = [];
  let collecting = false;

  for (let cursor = lastPromptIndex + 1; cursor < lines.length; cursor += 1) {
    const originalLine = lines[cursor];
    const sanitized = stripAnsi(originalLine);
    const trimmed = sanitized.trim();

    if (!collecting) {
      if (!trimmed) {
        continue;
      }

      if (/^\[/.test(trimmed)) {
        break;
      }

      if (/^-+$/.test(trimmed)) {
        continue;
      }

      collected.push(sanitized.trimEnd());
      collecting = true;
      continue;
    }

    if (/^\[/.test(trimmed)) {
      break;
    }

    collected.push(sanitized.trimEnd());
  }

  if (collected.length === 0) {
    return stripAnsi(normalized).trim();
  }

  const result = collected.join('\n');
  return result.replace(/[\s\u00A0]+$/, '');
};

export const stableSerialize = (value: unknown): string => {
  if (value === null || value === undefined) {
    return 'null';
  }

  if (typeof value === 'string') {
    return JSON.stringify(value);
  }

  if (typeof value === 'number' || typeof value === 'boolean') {
    return JSON.stringify(value);
  }

  if (Array.isArray(value)) {
    return `[${value.map(stableSerialize).join(',')}]`;
  }

  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .map(([key, val]) => [key, val] as const)
      .sort(([a], [b]) => a.localeCompare(b));

    const serializedEntries = entries.map(
      ([key, val]) => `${JSON.stringify(key)}:${stableSerialize(val)}`
    );
    return `{${serializedEntries.join(',')}}`;
  }

  return JSON.stringify(String(value));
};

export const computeArgumentsHash = (value: unknown): string => {
  try {
    const serialized = stableSerialize(value ?? {});
    return crypto.createHash('sha1').update(serialized).digest('hex');
  } catch {
    return '';
  }
};
