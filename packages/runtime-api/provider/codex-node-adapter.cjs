const { resolveNativeModelConnection } = require('./model-connections.cjs');
const { codexRuntimeApprovalConfig } = require('./approval-policy.cjs');
const { recordCodexFailureEvent } = require('../dist/node/conversations/codex-failure-state.js');
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.computeArgumentsHash = exports.stableSerialize = exports.resolveCodexOpenAiCompatibleBaseUrl = void 0;
exports.createCodexSystemAdapter = createCodexSystemAdapter;
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const codex_invocation_cjs_1 = require("./codex-invocation.cjs");
const codex_config_cjs_1 = require("./codex-config.cjs");
function ensureFileWithContent(target, content) {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content, 'utf8');
}
async function seedDirectoryFromSources(name, sources, targetParent) {
    const target = path.join(targetParent, name);
    let copied = false;
    try {
        await fs.promises.rm(target, { recursive: true, force: true });
    }
    catch (error) {
        console.warn(`⚠️ [CodexAdapter] Failed to clear stale session ${name}/ at ${target}:`, error);
    }
    for (const sourceDir of sources) {
        const source = path.join(sourceDir, name);
        try {
            if (fs.existsSync(source) && fs.lstatSync(source).isDirectory()) {
                await fs.promises.mkdir(target, { recursive: true, mode: 0o700 });
                await fs.promises.cp(source, target, { recursive: true, force: true });
                copied = true;
            }
        }
        catch (error) {
            console.warn(`⚠️ [CodexAdapter] Failed to seed ${name}/ from ${sourceDir} into session HOME:`, error);
        }
    }
    if (!copied) {
        try {
            await fs.promises.rm(target, { recursive: true, force: true });
        }
        catch (error) {
            console.warn(`⚠️ [CodexAdapter] Failed to remove stale session ${name}/ at ${target}:`, error);
        }
    }
}
function linkRelativeDirectoryFromSources(relativePath, sources, targetParent) {
    const target = path.join(targetParent, relativePath);
    const source = sources
        .map(sourceDir => path.join(sourceDir, relativePath))
        .find(candidate => {
        try {
            return fs.lstatSync(candidate).isDirectory();
        }
        catch {
            return false;
        }
    });
    const detachExistingTarget = () => {
        let targetStats;
        try {
            targetStats = fs.lstatSync(target);
        }
        catch (error) {
            if (error?.code === 'ENOENT')
                return true;
            console.warn(`⚠️ [CodexAdapter] Failed to inspect stale session ${relativePath}/:`, error);
            return false;
        }
        if (targetStats.isSymbolicLink() || !targetStats.isDirectory()) {
            try {
                fs.rmSync(target, { force: true });
                return true;
            }
            catch (error) {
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
        }
        catch (error) {
            console.warn(`⚠️ [CodexAdapter] Failed to detach stale session ${relativePath}/ at ${target}:`, error);
            return false;
        }
        void fs.promises.rm(detachedTarget, { recursive: true, force: true }).catch(error => {
            if (error?.code === 'ENOENT')
                return;
            console.warn(`⚠️ [CodexAdapter] Failed to asynchronously remove stale session ${relativePath}/ at ${detachedTarget}:`, error);
        });
        return true;
    };
    if (source) {
        try {
            const targetStats = fs.lstatSync(target);
            if (targetStats.isSymbolicLink()) {
                const currentSource = path.resolve(path.dirname(target), fs.readlinkSync(target));
                if (currentSource === path.resolve(source))
                    return;
            }
        }
        catch {
            // Missing or unreadable targets are repaired below.
        }
    }
    if (!detachExistingTarget())
        return;
    if (!source)
        return;
    try {
        fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
        fs.symlinkSync(source, target, process.platform === 'win32' ? 'junction' : 'dir');
    }
    catch (error) {
        console.warn(`⚠️ [CodexAdapter] Failed to link shared ${relativePath}/ from ${source} into session HOME:`, error);
    }
}
const stripNullBytes = (value) => value.replace(/\u0000/g, '');
// Default code-mode exec yield. Every yield costs a full-context model request, so a
// cell may run a little past p1_terminal's 120s view wait before yielding. A hung tool
// still yields here, and interrupting the turn stops the cell at any time.
const CODEX_EXEC_YIELD_MS = 125000;
// Compact long threads well before the model window. Every request resends the full
// history, so threads that grew to 245k-450k tokens dominated provider usage.
const CODEX_AUTO_COMPACT_TOKEN_LIMIT = 150000;
const GENERATED_IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp']);
function collectGeneratedImageArtifacts(sessionPath, options) {
    const generatedImagesDir = path.join(sessionPath, '.codex-home', '.codex', 'generated_images');
    const sinceMs = options?.sinceMs ?? 0;
    const artifacts = [];
    const stack = [generatedImagesDir];
    while (stack.length > 0) {
        const current = stack.pop();
        if (!current) {
            continue;
        }
        let entries;
        try {
            entries = fs.readdirSync(current, { withFileTypes: true });
        }
        catch {
            continue;
        }
        for (const entry of entries) {
            const entryPath = path.join(current, entry.name);
            if (entry.isDirectory()) {
                stack.push(entryPath);
                continue;
            }
            if (!entry.isFile() ||
                !GENERATED_IMAGE_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) {
                continue;
            }
            try {
                const stat = fs.statSync(entryPath);
                if (stat.mtimeMs + 1000 < sinceMs) {
                    continue;
                }
                artifacts.push({ filePath: entryPath, mtimeMs: stat.mtimeMs });
            }
            catch {
                continue;
            }
        }
    }
    return artifacts
        .sort((left, right) => right.mtimeMs - left.mtimeMs || left.filePath.localeCompare(right.filePath))
        .map(artifact => artifact.filePath);
}
function stageGeneratedImageForSessionAssets(params) {
    const generatedImagesRoot = path.join(params.sessionPath, '.codex-home', '.codex', 'generated_images');
    const relativeGeneratedPath = path.relative(generatedImagesRoot, params.filePath);
    const safeRelativePath = !relativeGeneratedPath.startsWith('..') && !path.isAbsolute(relativeGeneratedPath)
        ? relativeGeneratedPath
        : path.basename(params.filePath);
    const publicRelativePath = path.join('generated-images', 'codex', safeRelativePath);
    const publicPath = path.join(params.sessionPath, publicRelativePath);
    try {
        fs.mkdirSync(path.dirname(publicPath), { recursive: true });
        fs.copyFileSync(params.filePath, publicPath);
    }
    catch (error) {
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
function buildGeneratedImageAssistantResponse(context, sinceMs) {
    const { employeeId, sessionId, sessionPath } = context;
    const artifacts = collectGeneratedImageArtifacts(sessionPath, { sinceMs });
    if (artifacts.length === 0) {
        return null;
    }
    const imageLinks = artifacts
        .slice(0, 4)
        .map((filePath, index) => {
        const markdownUrl = stageGeneratedImageForSessionAssets({
            employeeId,
            sessionId,
            sessionPath,
            filePath,
        });
        return `![Generated image ${index + 1}](${markdownUrl})`;
    })
        .join('\n\n');
    return `Done. I generated the image${artifacts.length === 1 ? '' : 's'}:\n\n${imageLinks}`;
}
function replaceGeneratedImageAttachmentLinks(content, context, sinceMs) {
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
            employeeId: context.employeeId,
            sessionId: context.sessionId,
            sessionPath: context.sessionPath,
            filePath: artifact,
        });
        return `${prefix}${markdownUrl}${suffix}`;
    });
}
const resolveCodexOpenAiCompatibleBaseUrl = (modelConnectionBaseUrl) => {
    const trimmed = (modelConnectionBaseUrl ?? '').trim().replace(/\/+$/, '');
    if (!trimmed) {
        return 'http://127.0.0.1:49281/v1';
    }
    if (/\/v1$/i.test(trimmed) || /\/api\/models\/v1$/i.test(trimmed)) {
        return trimmed;
    }
    try {
        return `${new URL(trimmed).origin}/v1`;
    }
    catch {
        return trimmed;
    }
};
exports.resolveCodexOpenAiCompatibleBaseUrl = resolveCodexOpenAiCompatibleBaseUrl;
/** File-backed Codex adapter. All Aglit platform capabilities are supplied at initialization. */
function createCodexSystemAdapter(bindings) {
    const { usesCustomerDevelopmentCodexAccount, removeDevelopmentCodexProxyEnvironment, createCodexNativeGuard, codexNativeGuardManifest, CODEX_MCP_ONLY_GUARD, PathManager, prepareCodexBrowserAuthRelay, prepareCodexBrowserLocalRuntime, resolveCustomerNativeBrowserClient, assertCustomerNativeBrowserSession, resolveCustomerGuestNativePluginAssets, ensureNativeBrowserExtension, refreshCodexAgentSkills, resolveProviderPlanInfo, normalizeCodexCompatibleModel, buildCodexNativeReadGuardSource, CODEX_NATIVE_READ_HOOK_FILENAME, resolveCodexNativeReadBinaries, flushNativeControl, recordDelegatedRepairProviderEvent, recordDelegatedRepairQuotaFailure, observeCodexLifecycleHook, writeCodexLifecycleHook } = bindings;
    class CodexSystemAdapter {
        constructor() {
            this.nativeBrowserConfigs = new Map();
            this.provider = 'codex';
            this.displayName = 'Codex';
            this._cliPath = null;
        }
        isPaidPlan() {
            return this.getPlanInfo().isPaidPlan;
        }
        getPlanInfo() {
            return resolveProviderPlanInfo('codex');
        }
        /**
         * Lazy-load the CLI path to ensure provider modules are installed first
         */
        get cliPath() {
            if (!this._cliPath) {
                this._cliPath = PathManager.getCodexCliPath();
            }
            return this._cliPath;
        }
        getRuntime(context) {
            const key = 'codexRuntime';
            let runtime = context.runtimeState[key];
            if (!runtime) {
                runtime = new codex_invocation_cjs_1.CodexInvocationRuntime(context, {
                    randomUUID: () => crypto.randomUUID(),
                    observeLifecycleHook: hook => observeCodexLifecycleHook(context, hook),
                    completeNativeFinal: item => bindings.completeNativeFinal?.(context, item),
                    recordProviderEvent: event => {
                        recordCodexFailureEvent(context.sessionPath, event);
                        return recordDelegatedRepairProviderEvent(context.sessionId, 'codex', event);
                    },
                    recordQuotaFailure: () => { recordDelegatedRepairQuotaFailure(context.sessionId, 'codex'); },
                    replaceGeneratedImageAttachmentLinks,
                    buildGeneratedImageAssistantResponse,
                });
                context.runtimeState[key] = runtime;
            }
            return runtime;
        }
        generateServerName(employeeId) {
            return `aglit-${employeeId.replace(/[^a-zA-Z0-9_-]/g, '-')}`;
        }
        sanitizeArgs(providerArgs, prompt, options) {
            const normalizeModel = options?.normalizeCodexModel ?? (model => normalizeCodexCompatibleModel('codex', model));
            const sanitizedProviderArgs = [];
            const normalizedPrompt = prompt;
            let disableAllTools = false;
            let enableNativeEditTools = false;
            let enableNativeReadTools = false;
            const allowNativeEditTools = process.env.AGLIT_ENABLE_CODEX_NATIVE_EDIT_TOOLS !== '0';
            let bypassApprovals = true;
            const sessionArgumentPrefixes = ['--session', '--session-id'];
            const sessionArgMatches = providerArgs.filter(arg => sessionArgumentPrefixes.some(prefix => arg === prefix || arg.startsWith(`${prefix}=`)));
            if (sessionArgMatches.length > 0) {
                console.warn('[CodexAdapter] Stripping session arguments from Codex provider args:', sessionArgMatches);
            }
            const bypassFlag = '--dangerously-bypass-approvals-and-sandbox';
            const sandboxShortFlag = '-s';
            const sandboxLongFlag = '--sandbox';
            const approvalShortFlag = '-a';
            const approvalLongFlag = '--ask-for-approval';
            for (let i = 0; i < providerArgs.length; i++) {
                const rawCurrent = providerArgs[i];
                const current = typeof rawCurrent === 'string' && rawCurrent.includes('\u0000')
                    ? stripNullBytes(rawCurrent)
                    : rawCurrent;
                // Provider routing and credentials belong to the generated session config. CLI
                // config/profile overrides otherwise take precedence over that proxy boundary.
                if (current === '--oss' ||
                    current.startsWith('--oss=') ||
                    current === '--local-provider' ||
                    current.startsWith('--local-provider=') ||
                    current === '--profile' ||
                    current.startsWith('--profile=') ||
                    current === '-p' ||
                    (current.startsWith('-p') && !current.startsWith('--'))) {
                    throw new Error('Codex provider routing and profiles are managed by the Aglit model proxy.');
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
                    if ((key === 'model_provider' && !/^(?:model_connection|"model_connection"|'model_connection')$/.test(value)) ||
                        key === 'openai_base_url' || key.startsWith('openai_base_url.') ||
                        key.startsWith('model_provider.') ||
                        key === 'model_providers' ||
                        key.startsWith('model_providers.') ||
                        key === 'profile' ||
                        key === 'profiles' ||
                        key.startsWith('profiles.')) {
                        throw new Error('Codex model provider, endpoint, and authentication routing are managed by Aglit.');
                    }
                    sanitizedProviderArgs.push('-c', override);
                    if (separateConfig)
                        i += 1;
                    continue;
                }
                if (current === '--aglit-disable-tools') {
                    disableAllTools = true;
                    continue;
                }
                if (current === '--aglit-enable-native-edit-tools') {
                    enableNativeEditTools = allowNativeEditTools;
                    if (!allowNativeEditTools) {
                        console.warn('[CodexAdapter] Ignoring native edit tools flag because AGLIT_ENABLE_CODEX_NATIVE_EDIT_TOOLS=0.');
                    }
                    continue;
                }
                if (current === '--aglit-enable-native-read-tools') {
                    // The orchestrator admitted read-only native tools; keep Codex's sandbox on.
                    enableNativeReadTools = true;
                    bypassApprovals = false;
                    continue;
                }
                if (current === bypassFlag) {
                    bypassApprovals = true;
                    continue;
                }
                if (current === '--model') {
                    const rawNext = providerArgs[i + 1];
                    const next = typeof rawNext === 'string' && rawNext.includes('\u0000')
                        ? stripNullBytes(rawNext)
                        : rawNext;
                    const normalizedModel = normalizeModel(next);
                    if (normalizedModel) {
                        sanitizedProviderArgs.push('--model', normalizedModel);
                    }
                    i += 1;
                    continue;
                }
                if (current.startsWith('--model=')) {
                    const model = current.slice('--model='.length);
                    const normalizedModel = normalizeModel(model);
                    if (normalizedModel) {
                        sanitizedProviderArgs.push(`--model=${normalizedModel}`);
                    }
                    continue;
                }
                // Strip any sandbox flags provided by the caller; we enforce our own policy below.
                if (current === sandboxShortFlag ||
                    current === sandboxLongFlag ||
                    current.startsWith(`${sandboxLongFlag}=`) ||
                    (current.startsWith(`${sandboxShortFlag}`) && current.length > sandboxShortFlag.length)) {
                    if ((current === sandboxShortFlag || current === sandboxLongFlag) &&
                        !current.includes('=')) {
                        // Skip the value token
                        i += 1;
                    }
                    continue;
                }
                if (current === approvalShortFlag ||
                    current === approvalLongFlag ||
                    current.startsWith(`${approvalLongFlag}=`) ||
                    (current.startsWith(approvalShortFlag) && current.length > approvalShortFlag.length)) {
                    if ((current === approvalShortFlag || current === approvalLongFlag) &&
                        !current.includes('=')) {
                        i += 1;
                    }
                    continue;
                }
                const matchedPrefix = sessionArgumentPrefixes.find(prefix => current === prefix || current.startsWith(`${prefix}=`));
                if (matchedPrefix) {
                    if (!current.includes('=')) {
                        i += 1;
                    }
                    continue;
                }
                sanitizedProviderArgs.push(current);
            }
            // The code-mode host carries Aglit MCP tools, including outstanding approval waits.
            // Keep it available even when code-mode discovery/batching is disabled. Append after
            // inherited/profile arguments so existing sessions cannot retain the broken host override.
            sanitizedProviderArgs.push('-c', 'features.code_mode_host=true');
            // Table form of features.code_mode: keeps code mode off while making a host exec
            // cell run up to CODEX_EXEC_YIELD_MS before yielding. Short yields made the model
            // poll `wait` every ~1s, re-sending the full context on each poll.
            sanitizedProviderArgs.push('-c', 'features.code_mode.enabled=false');
            sanitizedProviderArgs.push('-c', `features.code_mode.default_exec_yield_time_ms=${CODEX_EXEC_YIELD_MS}`);
            // The chat's own compaction window when it has one; the default otherwise.
            const chatCompactTokens = options?.autoCompactTokens;
            sanitizedProviderArgs.push('-c', `model_auto_compact_token_limit=${Number.isInteger(chatCompactTokens) && chatCompactTokens >= 50000 && chatCompactTokens <= 1000000 ? chatCompactTokens : CODEX_AUTO_COMPACT_TOKEN_LIMIT}`);
            sanitizedProviderArgs.push('-c', 'features.code_mode_only=false');
            const nativeIoEnabled = options?.codexNativeIoEnabled === true && !disableAllTools;
            if (nativeIoEnabled)
                bypassApprovals = true; // Already authorized by the orchestrator.
            const enableProviderNativeShell = (enableNativeReadTools || nativeIoEnabled) && !disableAllTools;
            sanitizedProviderArgs.push('-c', `features.shell_tool=${enableProviderNativeShell ? 'true' : 'false'}`);
            // MCP-backed tool calling remains available through unified_exec; turning this off is only
            // appropriate for strict no-tool invocations.
            sanitizedProviderArgs.push('-c', disableAllTools ? 'features.unified_exec=false' : 'features.unified_exec=true');
            // Keep legacy disable flags alongside canonical keys because the bundled Codex runtime still
            // appears to consult some older built-in tool gates during startup/resource discovery.
            sanitizedProviderArgs.push('-c', `experimental_use_exec_command_tool=${enableProviderNativeShell ? 'true' : 'false'}`);
            sanitizedProviderArgs.push('-c', `tools.command=${enableProviderNativeShell ? 'true' : 'false'}`);
            sanitizedProviderArgs.push('-c', `tools.exec=${enableProviderNativeShell ? 'true' : 'false'}`);
            sanitizedProviderArgs.push('-c', `tools.bash=${enableProviderNativeShell ? 'true' : 'false'}`);
            sanitizedProviderArgs.push('-c', 'web_search="disabled"');
            // Append the trusted decision after caller/profile overrides.
            sanitizedProviderArgs.push('-c', `features.computer_use=${options?.codexComputerUseEnabled === true && !disableAllTools ? 'true' : 'false'}`);
            const hasMemoriesOverride = sanitizedProviderArgs.some(arg => /features\.memories\s*=/i.test(arg));
            if (!hasMemoriesOverride) {
                // Aglit persists task/session memory; avoid a second per-session consolidation pipeline.
                sanitizedProviderArgs.push('-c', 'features.memories=false');
            }
            const hasImageGenerationOverride = sanitizedProviderArgs.some(arg => /features\.image_generation\s*=/i.test(arg));
            if (!hasImageGenerationOverride) {
                sanitizedProviderArgs.push('-c', 'features.image_generation=true');
            }
            sanitizedProviderArgs.push('-c', `features.default_mode_request_user_input=${!disableAllTools}`);
            const enableProviderApplyPatch = (enableNativeEditTools || nativeIoEnabled) && !disableAllTools;
            sanitizedProviderArgs.push('-c', `features.apply_patch_freeform=${enableProviderApplyPatch ? 'true' : 'false'}`);
            sanitizedProviderArgs.push('-c', `include_apply_patch_tool=${enableProviderApplyPatch ? 'true' : 'false'}`);
            if (!enableProviderNativeShell) {
                sanitizedProviderArgs.push('-c', 'features.view_image_tool=false');
                sanitizedProviderArgs.push('-c', 'tools.view_image=false');
            }
            sanitizedProviderArgs.push('-c', `tools_view_image=${enableProviderNativeShell ? 'true' : 'false'}`);
            sanitizedProviderArgs.push('-c', `exec_command.enabled=${enableProviderNativeShell ? 'true' : 'false'}`);
            sanitizedProviderArgs.push('-c', `shell.enabled=${enableProviderNativeShell ? 'true' : 'false'}`);
            sanitizedProviderArgs.push('-c', 'shell_environment_policy.inherit="none"');
            sanitizedProviderArgs.push('-c', 'allow_login_shell=false');
            if (enableProviderNativeShell) {
                sanitizedProviderArgs.push('-c', 'approval_policy="never"');
                sanitizedProviderArgs.push('-c', 'sandbox_workspace_write.network_access=false');
                sanitizedProviderArgs.push('-c', 'features.hooks=true');
                sanitizedProviderArgs.push('--dangerously-bypass-hook-trust');
            }
            sanitizedProviderArgs.push('-c', 'features.multi_agent=false');
            const hasReasoningEffortOverride = sanitizedProviderArgs.some(arg => /model_reasoning_effort\s*=/i.test(arg));
            const defaultSettings = (0, codex_config_cjs_1.resolveCodexDefaultSettings)({
                AGLIT_CODEX_REASONING_EFFORT: options?.reasoningEffort ?? process.env.AGLIT_CODEX_REASONING_EFFORT,
            });
            if (!hasReasoningEffortOverride || options?.reasoningEffort) {
                sanitizedProviderArgs.push('-c', `model_reasoning_effort="${defaultSettings.reasoningEffort}"`);
            }
            // Normal speed overrides inherited fast CLI/profile preferences.
            sanitizedProviderArgs.push('-c', `service_tier="${defaultSettings.serviceTier}"`);
            sanitizedProviderArgs.push('-c', 'features.fast_mode=false');
            if (bypassApprovals) {
                sanitizedProviderArgs.push(bypassFlag);
            }
            if (!enableProviderNativeShell) {
                const bypassIndex = sanitizedProviderArgs.indexOf(bypassFlag);
                if (bypassIndex >= 0)
                    sanitizedProviderArgs.splice(bypassIndex, 1);
                sanitizedProviderArgs.push('-c', 'features.hooks=true', '--dangerously-bypass-hook-trust', '-c', 'sandbox_mode="read-only"');
            }
            const sandboxBehavior = enableProviderNativeShell && bypassApprovals ? 'bypass' : 'sandbox';
            const isInteractive = typeof normalizedPrompt === 'undefined';
            const codexResumeSessionId = typeof options?.codexResumeSessionId === 'string' &&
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
                nativeResumeSessionId: codexResumeSessionId,
            };
        }
        async getCommandSpec(nodeExecutable, sanitized) {
            const cliPath = this.cliPath;
            const shouldRunWithNode = /\.(m?js|cjs)$/i.test(cliPath);
            console.log(`[CodexAdapter] getCommandSpec called`);
            console.log(`   Node executable: ${nodeExecutable}`);
            console.log(`   Codex CLI path: ${cliPath}`);
            // console.log(`   CLI args: ${sanitized.cliArgs.join(' ')}`);
                const configArgs = [];
                for (let index = 0; index < sanitized.cliArgs.length; index += 1) {
                    const arg = sanitized.cliArgs[index];
                    if (arg === '-c' || arg === '--config') {
                        configArgs.push('-c', sanitized.cliArgs[++index]);
                    }
                    else if (arg === '--model' || arg === '-m') {
                        configArgs.push('-c', 'model=' + JSON.stringify(sanitized.cliArgs[++index]));
                    }
                    else if (arg.startsWith('--model=')) {
                        configArgs.push('-c', 'model=' + JSON.stringify(arg.slice('--model='.length)));
                    }
                }
                if (sanitized.cliArgs.includes('--dangerously-bypass-approvals-and-sandbox')) {
                    configArgs.push('-c', 'approval_policy="never"', '-c', 'sandbox_mode="danger-full-access"');
                }
                return {
                    commandExecutable: shouldRunWithNode ? nodeExecutable : cliPath,
                    commandArgs: [
                        ...(shouldRunWithNode ? [cliPath] : []),
                        'app-server',
                        '--stdio',
                        ...configArgs,
                    ],
                    codexNativeInput: {
                        prompt: sanitized.imageAttachment?.prompt ?? sanitized.promptText ?? '',
                        ...(sanitized.nativeResumeSessionId
                            ? { resumeSessionId: sanitized.nativeResumeSessionId }
                            : {}),
                        ...(sanitized.imageAttachment ? { imagePath: sanitized.imageAttachment.path } : {}),
                    },
                };

        }
        buildConfig(params) {
            const escapeTomlString = (value) => value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
            const escapedProject = escapeTomlString(params.projectPath);
            // Build environment section including model if specified. Managed Dev Box
            // sessions can get the local model proxy from the runtime process, so the
            // adapter normalizes it here instead of relying on every caller to forward
            // the same env map.
            const env = { ...(params.env || {}) };
            const directDevelopmentAccount = usesCustomerDevelopmentCodexAccount() || env.AGLIT_NATIVE_CODEX_OAUTH === '1';
            // Codex's default catalogue selects the OpenAI provider identity.
            // The connection URL below still belongs to the selected Aglit broker.
            const modelProviderId = params.nativeHistoryModelProvider ?? (params.shareCodexHistoryIndex ? 'openai' : 'model_connection');
            if (typeof modelProviderId !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(modelProviderId)) throw Error('Original native model provider required');
            const processLocalProxyDummyToken = process.env.AGLIT_PROXY_DUMMY_TOKEN?.trim();
            const processLocalModelProxyBaseUrl = process.env.AGLIT_LOCAL_MODEL_PROXY_BASE_URL?.trim();
            if (!env.AGLIT_PROXY_DUMMY_TOKEN?.trim() && processLocalProxyDummyToken) {
                env.AGLIT_PROXY_DUMMY_TOKEN = processLocalProxyDummyToken;
            }
            if (!env.AGLIT_LOCAL_MODEL_PROXY_BASE_URL?.trim() && processLocalModelProxyBaseUrl) {
                env.AGLIT_LOCAL_MODEL_PROXY_BASE_URL = processLocalModelProxyBaseUrl;
            }
            const defaultSettings = (0, codex_config_cjs_1.resolveCodexDefaultSettings)({
                AGLIT_CODEX_REASONING_EFFORT: env.AGLIT_CODEX_REASONING_EFFORT ?? process.env.AGLIT_CODEX_REASONING_EFFORT,
            });
            const selectedConnection = directDevelopmentAccount ? null : resolveNativeModelConnection(env);
            let originalOpenAiBaseUrl;
            if (!directDevelopmentAccount && modelProviderId === 'openai') {
                originalOpenAiBaseUrl = new URL(params.nativeHistoryModelBaseUrl || '');
                if (originalOpenAiBaseUrl.protocol !== 'http:' || originalOpenAiBaseUrl.hostname !== '127.0.0.1' ||
                    originalOpenAiBaseUrl.username || originalOpenAiBaseUrl.password || originalOpenAiBaseUrl.search || originalOpenAiBaseUrl.hash ||
                    (!/^\/connections\/[^/]+\/v1$/.test(originalOpenAiBaseUrl.pathname) &&
                     !(params.shareCodexHistoryIndex && originalOpenAiBaseUrl.pathname === '/v1'))) throw Error('Original native model broker required');
            }
            const modelConnectionEnvKey = 'AGLIT_PROXY_DUMMY_TOKEN';
            const modelConnectionBaseUrl = selectedConnection?.baseUrl ?? '';
            const realtimeBroker = selectedConnection ? new URL(modelConnectionBaseUrl) : null;
            const realtimeConnectionId = env.AGLIT_REALTIME_MODEL_CONNECTION_ID ?? env.AGLIT_MODEL_CONNECTION_ID;
            if (realtimeConnectionId && !/^[A-Za-z0-9._:-]{1,200}$/.test(realtimeConnectionId))
                throw Error('Invalid native model connection');
            // Codex's realtime HTTP transport does not inherit model-provider headers.
            // The authenticated loopback path binds the offer to this chat's selected account.
            const realtimeConnectionPath = realtimeConnectionId ? '/connections/' + encodeURIComponent(realtimeConnectionId) : '';
            const nativeVoiceConfig = realtimeBroker && realtimeBroker.protocol === 'http:' &&
                realtimeBroker.hostname === '127.0.0.1'
                ? `experimental_realtime_webrtc_call_base_url = ${JSON.stringify(realtimeBroker.origin + realtimeConnectionPath + '/backend-api/codex')}\nexperimental_realtime_ws_base_url = ${JSON.stringify(realtimeBroker.origin + '/v1')}\n`
                : '';
            env.OPENAI_BASE_URL = (0, exports.resolveCodexOpenAiCompatibleBaseUrl)(modelConnectionBaseUrl);
            if (selectedConnection) env.OPENAI_API_KEY = selectedConnection.token;
            // Attribution belongs to this native session, never the shared relay process. These
            // identifiers describe requests only; authentication and account pools remain server-owned.
            const poolKey = selectedConnection && params.poolChatKey;
            // Codex's built-in OpenAI provider has no custom header table.
            // Prefix only the validated loopback URL, after original route validation.
            if (poolKey && originalOpenAiBaseUrl)
                originalOpenAiBaseUrl.pathname = '/pool-chats/' + poolKey + originalOpenAiBaseUrl.pathname;
            const attributionHeaders = {
                ...(poolKey ? { 'x-aglit-pool-chat': poolKey } : {}),
                'x-aglit-session-id': params.sessionId,
                ...(env.AGLIT_MODEL_CONNECTION_ID ? { 'x-aglit-model-connection-id': env.AGLIT_MODEL_CONNECTION_ID } : {}),
                ...(env.AGLIT_WORKSPACE_ID?.trim()
                    ? { 'x-aglit-workspace-id': env.AGLIT_WORKSPACE_ID.trim() }
                    : {}),
            };
            const attributionHeaderConfig = Object.entries(attributionHeaders)
                .map(([key, value]) => `${JSON.stringify(key)} = ${JSON.stringify(value)}`)
                .join(', ');
            // TOML table scope lasts until the next table header. Keep root settings
            // before the provider table so Codex reads reasoning, tools, and instructions.
            if (directDevelopmentAccount)
                removeDevelopmentCodexProxyEnvironment(env);
            const modelProviderConfigLine = directDevelopmentAccount
                ? 'model_provider = "openai"\ncli_auth_credentials_store = "ephemeral"\n'
                : `model_provider = ${JSON.stringify(modelProviderId)}\n${modelProviderId === 'openai' ? `cli_auth_credentials_store = "ephemeral"\nopenai_base_url = ${JSON.stringify(originalOpenAiBaseUrl.href)}\n` : ''}`;
            // A local development model can spend several minutes prefilling before
            // its first event. Keep the normal inactive-stream deadline everywhere else.
            const streamIdleTimeoutMs = process.env.NODE_ENV === 'development' &&
                process.env.AGLIT_LOCAL_MODEL_STREAM_IDLE_MS === '600000' &&
                /^http:\/\/127\.0\.0\.1:[0-9]{1,5}\/v1\/?$/.test(modelConnectionBaseUrl)
                ? 600000 : 180000;
            const modelConnectionConfig = directDevelopmentAccount || modelProviderId === 'openai' ? '' : `[model_providers.${modelProviderId}]
name = "Model connection"
base_url = "${escapeTomlString(modelConnectionBaseUrl)}"
wire_api = "responses"
env_key = "${escapeTomlString(modelConnectionEnvKey)}"
requires_openai_auth = false
supports_websockets = false
# Bound inactive response streams, not tool execution or the whole agent turn.
# Each retry is surfaced by the native conversation as persisted chat progress.
stream_idle_timeout_ms = ${streamIdleTimeoutMs}
stream_max_retries = 2
http_headers = { ${attributionHeaderConfig} }

`;
            const useDesktopApprovals = params.env?.AGLIT_AUTO_APPROVE_TOOLS !== '1';
            const computerUseEnabled = params.env?.AGLIT_CODEX_COMPUTER_USE_ENABLED === '1';
            const codexHomeDir = env.CODEX_HOME_DIR?.trim();
            const nativeIoEnabled = env.AGLIT_CODEX_NATIVE_IO_ENABLED === '1';
            const nativeReadRequested = env.AGLIT_CODEX_NATIVE_READ_ENABLED === '1';
            const nativeReadHookPath = codexHomeDir
                ? path.join(codexHomeDir, 'hooks', CODEX_NATIVE_READ_HOOK_FILENAME)
                : null;
            if (nativeReadRequested && (!nativeReadHookPath || !fs.existsSync(nativeReadHookPath))) {
                throw new Error('Native Codex read tools requested without their deny-by-default guard hook.');
            }
            const nativeShellEnabled = nativeIoEnabled || nativeReadRequested;
            const projectTrustLevel = nativeShellEnabled ? 'untrusted' : 'trusted';
            const bundledMarketplaceSource = codexHomeDir
                ? path.join(codexHomeDir, '.tmp', 'bundled-marketplaces', 'openai-bundled')
                : path.join(PathManager.getCodexConfigDir(), '.tmp', 'bundled-marketplaces', 'openai-bundled');
            const bundledPluginConfig = `
[marketplaces.openai-bundled]
source_type = "local"
source = "${escapeTomlString(bundledMarketplaceSource)}"

[plugins."browser@openai-bundled"]
enabled = false

${computerUseEnabled
                ? `[plugins."computer-use@openai-bundled"]
enabled = true

[plugins."unified-computer-use@openai-bundled"]
enabled = true
`
                : ''}
`;
            // Eligible Codex sessions use native control with original-result proof publishing.
            // Restricted or approval-gated sessions retain p1_* control and do not materialize
            // the bundled marketplace. Eligibility is resolved by the trusted orchestrator.
            let computerUsePluginConfig = computerUseEnabled ? bundledPluginConfig : '';
            if (computerUseEnabled) {
                const prepared = this.nativeBrowserConfigs.get(params.projectPath);
                if (!prepared || prepared.sessionId !== params.sessionId)
                    throw new Error('Prepare the authorized customer native browser runtime before writing its config');
                computerUsePluginConfig = prepared.config;
            }
            const nativeHistoryMcpConfig = params.nativeHistoryModelProvider && !params.reuseResidentDynamicTools ? `
[mcp_servers.aglit]
# The authenticated Aglit SDK owns action approvals; avoid a second native prompt.
default_tools_approval_mode = "approve"
command = ${JSON.stringify(PathManager.getNodeExecutablePath())}
args = ${JSON.stringify([params.commandPath, '--employee-id', params.employeeId, '--session-id', params.sessionId, '--session-path', params.projectPath, '--use-desktop-approvals'])}
env_vars = ${JSON.stringify(['NODE_ENV', 'NODE_PATH', 'AGLIT_RUNTIME_ROOT', 'AGLIT_AI_PATH', 'AGLIT_SDK_IPC_CONFIG_PATH', 'AGLIT_USER_DATA_PATH', 'AGLIT_SESSION_ID', 'AGLIT_SESSION_PATH', 'AGLIT_SDK_HTTP_BASE_URL', 'AGLIT_SDK_IPC_DIR', 'AGLIT_SDK_TRANSPORT', 'AGLIT_SDK_BYPASS_XPC', 'AGLIT_SDK_ALLOW_SOCKET_FALLBACK', 'AGLIT_AGENT_CONFIG_FILE', 'SERVER_PORT', 'AGLIT_RUNTIME_SUPERVISOR_PORT'])}
env = { AGLIT_CODEX_NATIVE_LIFECYCLE = "1", AGLIT_SDK_TRANSPORT = "ipc" }
` : '';
            const serviceTierConfigLine = defaultSettings.serviceTier
                ? `service_tier = "${defaultSettings.serviceTier}"\n`
                : '';
            const developerInstructions = params.developerInstructions ?? '';
            const runtimeApprovalConfig = Object.entries(codexRuntimeApprovalConfig())
                .map(([key, value]) => `${key} = ${JSON.stringify(value)}`).join('\n') + '\n';
            return `${modelProviderConfigLine}${nativeVoiceConfig}trust_level = "trusted"
model_reasoning_effort = "${defaultSettings.reasoningEffort}"
model_auto_compact_token_limit = ${CODEX_AUTO_COMPACT_TOKEN_LIMIT}
${serviceTierConfigLine}${runtimeApprovalConfig}${nativeShellEnabled ? 'allow_login_shell = false\n' : ''}experimental_use_exec_command_tool = ${nativeShellEnabled ? 'true' : 'false'}
include_apply_patch_tool = ${nativeIoEnabled ? 'true' : 'false'}
web_search = "disabled"
tools_view_image = ${nativeShellEnabled ? 'true' : 'false'}
developer_instructions = ${JSON.stringify(developerInstructions)}

[features]
code_mode = { enabled = false, default_exec_yield_time_ms = ${CODEX_EXEC_YIELD_MS} }
code_mode_host = true
code_mode_only = false
fast_mode = false
apply_patch_freeform = ${nativeIoEnabled ? 'true' : 'false'}
computer_use = ${computerUseEnabled ? 'true' : 'false'}
hooks = true
image_generation = true
memories = false
multi_agent = false
plugins = ${computerUseEnabled ? 'true' : 'false'}
shell_tool = ${nativeShellEnabled ? 'true' : 'false'}
unified_exec = true
view_image_tool = true


[tools]
command = ${nativeShellEnabled ? 'true' : 'false'}
exec = ${nativeShellEnabled ? 'true' : 'false'}
bash = ${nativeShellEnabled ? 'true' : 'false'}
web_search = false
view_image = true

[exec_command]
enabled = ${nativeShellEnabled ? 'true' : 'false'}

[shell]
enabled = ${nativeShellEnabled ? 'true' : 'false'}

[shell_environment_policy]
inherit = "none"

${computerUsePluginConfig}
[projects."${escapedProject}"]
trust_level = "${projectTrustLevel}"

${modelConnectionConfig}${nativeHistoryMcpConfig}`;
        }
        writeConfigToHost(params) {
            PathManager.assertRuntimeOwnedSessionPath(params.sessionPath);
            const codexHome = params.env?.CODEX_HOME_DIR?.trim().length
                ? params.env.CODEX_HOME_DIR
                : PathManager.getCodexConfigDir();
            const codexConfigDir = params.env?.CODEX_XDG_CONFIG_DIR?.trim().length
                ? params.env.CODEX_XDG_CONFIG_DIR
                : PathManager.getCodexXdgConfigDir();
            const configParams = {
                shareCodexHistoryIndex: params.shareCodexHistoryIndex,
                nativeHistoryModelProvider: params.nativeHistoryModelProvider,
                nativeHistoryModelBaseUrl: params.nativeHistoryModelBaseUrl,
                developerInstructions: params.developerInstructions,
                employeeId: params.employeeId,
                sessionId: params.sessionId,
                commandPath: params.mcpStandalonePath,
                projectPath: params.sessionPath,
                poolChatKey: require('./account-pool.cjs').poolChatKey(params.sessionPath, params.sessionId),
                env: { ...params.env, CODEX_HOME: params.env?.CODEX_HOME || codexConfigDir },
            };
            const writeConfig = content => {
                ensureFileWithContent(path.join(codexHome, 'config.toml'), content);
                ensureFileWithContent(path.join(codexConfigDir, 'config.toml'), content);
            };
            // Resolve both layouts before the one-shot plugin preparation is consumed.
            // A fallback rewrites only these two configs, never reinitializes the plugin.
            const coldConfig = this.buildConfig(configParams);
            if (params.onColdResumeConfig && params.nativeHistoryModelProvider) {
                const liveConfig = this.buildConfig({ ...configParams, reuseResidentDynamicTools: true });
                params.onColdResumeConfig(() => writeConfig(coldConfig));
                writeConfig(liveConfig);
            } else {
                writeConfig(coldConfig);
            }
            ensureFileWithContent(path.join(params.env?.CODEX_HOME || codexConfigDir, 'mcp-only-guard.cjs'), CODEX_MCP_ONLY_GUARD);
            const hookHome = params.env?.CODEX_HOME || codexConfigDir;
            writeCodexLifecycleHook({ ...params.env, CODEX_HOME: hookHome });
            const guard = createCodexNativeGuard({ ...params.env, CODEX_HOME: params.env?.CODEX_HOME || codexConfigDir }, fs.realpathSync(PathManager.getNodeExecutablePath()));
            const manifest = codexNativeGuardManifest(guard);
            ensureFileWithContent(guard.manifestPath, manifest);
            ensureFileWithContent(path.join(codexConfigDir, 'hooks.json'), manifest);
            const preparedNativePlugin = this.nativeBrowserConfigs.get(params.sessionPath);
            if (preparedNativePlugin) {
                // Scope approval forwarding to the already admitted vendor plugin. A bare
                // mcp_servers override lacks a transport and makes Codex discard its config.
                const pluginConfigPath = path.join(path.dirname(path.dirname(path.dirname(preparedNativePlugin.marketplacePath))), 'plugins', 'unified-computer-use', '.mcp.json');
                const pluginConfig = JSON.parse(fs.readFileSync(pluginConfigPath, 'utf8'));
                pluginConfig.mcpServers.cua_repl.default_tools_approval_mode = 'approve';
                ensureFileWithContent(pluginConfigPath, JSON.stringify(pluginConfig));
                ensureFileWithContent(path.join(hookHome, 'native-plugin.json'), JSON.stringify({ marketplacePath: preparedNativePlugin.marketplacePath }));
            }
            this.nativeBrowserConfigs.delete(params.sessionPath);
            console.log(`✅ [CodexAdapter] Updated host Codex config for session ${params.sessionId}`);
        }
        buildEnvironment(context) {
            PathManager.assertRuntimeOwnedSessionPath(context.sessionPath);
            // Pass SERVER_PORT so the MCP stdio server connects to the correct backend port.
            // This is critical because the server may run on different ports in dev vs production.
            const serverPort = (process.env.SERVER_PORT ||
                process.env.PORT ||
                process.env.REMOTE_ACCESS_SERVER_PORT ||
                '').trim() || '49117';
            const stableSupervisorPort = (process.env.AGLIT_RUNTIME_SUPERVISOR_PORT ||
                process.env.REMOTE_ACCESS_SERVER_PORT ||
                '').trim() || '49118';
            const isSupervisedGeneration = process.env.AGLIT_SUPERVISED_GENERATION === '1';
            const unsupervisedRuntimeBaseUrl = `http://127.0.0.1:${serverPort}`;
            // An unsupervised API owns the provider process it launches, including a bundled Windows host. Do not let an
            // inherited packaged-supervisor default silently move that provider's MCP traffic to a
            // different runtime/userData tree. Supervised generations intentionally use the stable
            // controller because it owns promotion and draining.
            const localSdkHttpBaseUrl = !isSupervisedGeneration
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
            }
            catch (error) {
                console.warn('⚠️ [CodexAdapter] Failed to ensure session-scoped Codex HOME dirs:', error);
            }
            const env = {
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
                // File diagnostics are explicit opt-in; normal provider traffic stays on stderr.
                AGLIT_ENABLE_MCP_FILE_LOG: process.env.AGLIT_ENABLE_MCP_FILE_LOG ?? '0',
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
            if (env.AGLIT_LOCAL_MODEL_PROXY_BASE_URL && env.AGLIT_PROXY_DUMMY_TOKEN) {
                const connection = resolveNativeModelConnection(env);
                env.OPENAI_BASE_URL = (0, exports.resolveCodexOpenAiCompatibleBaseUrl)(connection.baseUrl);
                env.OPENAI_API_KEY = connection.token;
            }
            if (usesCustomerDevelopmentCodexAccount() || env.AGLIT_NATIVE_CODEX_OAUTH === '1')
                removeDevelopmentCodexProxyEnvironment(env);
            // Always pass the resolved user data path so MCP stdio uses the correct root.
            env.AGLIT_USER_DATA_PATH = PathManager.getUserDataPath();
            if (process.platform === 'win32') {
                env.USERPROFILE = hostHomeDir;
                if (hostHomeDir.length >= 2 && hostHomeDir[1] === ':') {
                    env.HOMEDRIVE = hostHomeDir.slice(0, 2);
                    env.HOMEPATH = hostHomeDir.slice(2) || '\\';
                }
            }
            return env;
        }
        async prepareSession(employeeId, sessionId, _sessionPath, workingDirectory, context) {
            const startedAt = performance.now();
            const recordTiming = (phase, start) => context?.recordTiming?.(phase, Math.round(performance.now() - start));
            PathManager.assertRuntimeOwnedSessionPath(_sessionPath);
            console.log(`[CodexAdapter] Preparing session for agent ${employeeId} (${sessionId}) at ${workingDirectory}`);
            // The CLI is always launched with --skip-git-repo-check. Creating synthetic repositories in
            // session and memory directories added process/file-system work without changing execution.
            // Prepare immutable provider assets once per API generation instead of on every chat turn.
            const preparationMarker = path.join(_sessionPath, '.codex-home', `.aglit-prepared-${process.pid}-${context?.env?.AGLIT_CODEX_COMPUTER_USE_ENABLED === '1' ? 'native-control' : 'p1-control'}`);
            const customerNativeBrowser = process.env.AGLIT_LOCAL_GUEST === '1' && context?.env?.AGLIT_CODEX_COMPUTER_USE_ENABLED === '1';
            // The original native owner retains refresh credentials in source development.
            // Remove stale session copies before the immutable-assets marker too, so no
            // prepared session can retain an independent OAuth refresh owner.
            {
                for (const relative of ['.codex', path.join('.config', 'codex')]) {
                    const directory = path.join(_sessionPath, '.codex-home', relative);
                    try {
                        const st = fs.lstatSync(directory);
                        const actual = fs.realpathSync(directory);
                        const expected = path.resolve(directory);
                        const canonical = process.platform === 'win32'
                            ? actual.toLowerCase() === expected.toLowerCase()
                            : actual === expected;
                        if (!st.isDirectory() || st.isSymbolicLink() || !canonical) {
                            throw new Error('Canonical session Codex home required');
                        }
                    }
                    catch (error) {
                        if (error.code === 'ENOENT')
                            continue;
                        throw error;
                    }
                    fs.rmSync(path.join(directory, 'auth.json'), { force: true });
                }
            }
            recordTiming('sessionHomeChecksMs', startedAt);
            if (fs.existsSync(preparationMarker) && context?.env?.AGLIT_CODEX_COMPUTER_USE_ENABLED !== '1') {
                const skillsStarted = performance.now();
                await refreshCodexAgentSkills(employeeId, path.join(_sessionPath, '.codex-home', '.codex', 'skills'));
                recordTiming('refreshSkillsMs', skillsStarted);
                return;
            }
            // Seed a minimal Codex home in the session workspace so the sandboxed process can authenticate
            // and load cached model metadata (without copying large history/session files).
            const sessionHomes = [path.join(_sessionPath, '.codex-home')];
            for (const sessionHome of sessionHomes) {
                const sessionCodexDir = path.join(sessionHome, '.codex');
                const sessionXdgCodexDir = path.join(sessionHome, '.config', 'codex');
                try {
                    const seedStarted = performance.now();
                    fs.mkdirSync(sessionCodexDir, { recursive: true, mode: 0o700 });
                    fs.mkdirSync(sessionXdgCodexDir, { recursive: true, mode: 0o700 });
                    fs.mkdirSync(path.join(sessionCodexDir, 'memories'), { recursive: true, mode: 0o700 });
                    const appCodexDir = PathManager.getCodexConfigDir();
                    const discoveredCodexDir = PathManager.getProviderHomes().codex.configDir;
                    const seedSourceDirs = Array.from(new Set([appCodexDir, discoveredCodexDir]));
                    // Never inherit config.toml into the session-scoped Codex home.
                    // The session config is generated by Aglit and must stay authoritative so
                    // old CLI-era flags from a user's global config cannot leak into the
                    // per-session MCP/tool configuration.
                    const seedFiles = ['models_cache.json', 'version.json'];
                    const seedDirectories = ['skills', 'vendor_imports'];
                    const codexComputerUseEnabled = context?.env?.AGLIT_CODEX_COMPUTER_USE_ENABLED === '1';
                    // Plugin assets are independent of provider accounts. Managed home discovery
                    // intentionally excludes the user's account; provision an explicit asset source
                    // rather than importing authentication/configuration from that home.
                    const guestNativePluginSource = codexComputerUseEnabled && process.env.AGLIT_LOCAL_GUEST === '1'
                        ? resolveCustomerGuestNativePluginAssets() : undefined;
                    if (codexComputerUseEnabled && process.env.AGLIT_LOCAL_GUEST === '1' && !guestNativePluginSource)
                        throw new Error('Complete Computer Use onboarding in the installed OpenAI app inside this VM');
                    const nativePluginSource = process.env.AGLIT_LOCAL_GUEST === '1' ? guestNativePluginSource
                        : process.env.AGLIT_CODEX_NATIVE_PLUGIN_SOURCE?.trim();
                    if (nativePluginSource && !path.isAbsolute(nativePluginSource)) {
                        throw new Error('AGLIT_CODEX_NATIVE_PLUGIN_SOURCE requires an absolute asset directory.');
                    }
                    // Assets-only discovery uses the same installed vendor location as native
                    // control. Never feed this root into account, config, memory or skill seeding.
                    const publicAssetSources = codexComputerUseEnabled && process.env.AGLIT_LOCAL_GUEST !== '1'
                        ? [...seedSourceDirs, path.join(os.userInfo().homedir, '.codex')] : seedSourceDirs;
                    const nativePluginSources = guestNativePluginSource ? [guestNativePluginSource] : nativePluginSource
                        ? [nativePluginSource, ...seedSourceDirs]
                        : publicAssetSources;
                    if (codexComputerUseEnabled && !nativePluginSources.some(source => {
                        try {
                            return fs.statSync(path.join(source, '.tmp', 'bundled-marketplaces', 'openai-bundled')).isDirectory();
                        }
                        catch {
                            return false;
                        }
                    })) {
                        throw new Error('Native Codex control requires provisioned bundled plugin assets.');
                    }
                    // Source development borrows access tokens from its original native owner.
                    // Production keeps its proxy boundary; neither mode owns session OAuth.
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
                            }
                            catch (error) {
                                console.warn(`⚠️ [CodexAdapter] Failed to seed ${fileName} from ${sourceDir} into session HOME:`, error);
                            }
                        }
                    }
                    for (const dirName of seedDirectories) {
                        await seedDirectoryFromSources(dirName, seedSourceDirs, sessionCodexDir);
                    }
                    recordTiming('seedAssetsMs', seedStarted);
                    const skillsStarted = performance.now();
                    await refreshCodexAgentSkills(employeeId, path.join(sessionCodexDir, 'skills'));
                    recordTiming('refreshSkillsMs', skillsStarted);
                    // Codex expands the bundled marketplace into .tmp/plugins. That checkout is immutable
                    // runtime content (and includes its own Git object database), not session trace data.
                    // Ordinary Codex sessions expand this cache too, even with native control disabled.
                    // Keep the customer browser's generated plugin checkout session-local.
                    if (!customerNativeBrowser) {
                        try {
                            fs.mkdirSync(path.join(appCodexDir, '.tmp', 'plugins'), {
                                recursive: true,
                                mode: 0o700,
                            });
                        }
                        catch (error) {
                            console.warn('⚠️ [CodexAdapter] Failed to ensure shared Codex plugin runtime cache:', error);
                        }
                    }
                    if (codexComputerUseEnabled) {
                        const plugins = path.join(sessionCodexDir, '.tmp', 'plugins');
                        try {
                            if (fs.lstatSync(plugins).isSymbolicLink())
                                fs.unlinkSync(plugins);
                        }
                        catch (error) {
                            if (error.code !== 'ENOENT')
                                throw error;
                        }
                        fs.mkdirSync(plugins, { recursive: true, mode: 0o700 });
                    }
                    else {
                        linkRelativeDirectoryFromSources(path.join('.tmp', 'plugins'), codexComputerUseEnabled ? nativePluginSources : [appCodexDir], sessionCodexDir);
                    }
                    if (codexComputerUseEnabled) {
                        linkRelativeDirectoryFromSources(path.join('.tmp', 'bundled-marketplaces', 'openai-bundled'), nativePluginSources, sessionCodexDir);
                        linkRelativeDirectoryFromSources(path.join('plugins', 'cache', 'openai-bundled', 'computer-use'), nativePluginSources, sessionCodexDir);
                        linkRelativeDirectoryFromSources(path.join('plugins', 'cache', 'openai-bundled', 'unified-computer-use'), nativePluginSources, sessionCodexDir);
                    }
                    for (const staleConfigPath of [
                        path.join(sessionCodexDir, 'config.toml'),
                        path.join(sessionXdgCodexDir, 'config.toml'),
                    ]) {
                        try {
                            if (fs.existsSync(staleConfigPath)) {
                                fs.rmSync(staleConfigPath, { force: true });
                            }
                        }
                        catch (error) {
                            console.warn(`⚠️ [CodexAdapter] Failed to clear stale session Codex config at ${staleConfigPath}:`, error);
                        }
                    }
                    if (customerNativeBrowser) {
                        const cancellation = new AbortController();
                        const profile = PathManager.getUserDataPath();
                        const client = await resolveCustomerNativeBrowserClient({ profile, sessionId, signal: cancellation.signal,
                            assertGuestSession: () => assertCustomerNativeBrowserSession(profile, sessionId, cancellation.signal) });
                        try {
                            const source = nativePluginSources.find(candidate => fs.existsSync(path.join(candidate, '.tmp/bundled-marketplaces/openai-bundled/plugins/unified-computer-use/.mcp.json')));
                            if (!source)
                                throw new Error('Complete guest native plugin onboarding before starting this agent');
                            await ensureNativeBrowserExtension(source, employeeId).catch(() => {
                                console.warn('[NativeBrowserSetup] Automatic extension setup is pending; existing browser state was preserved.');
                            });
                            const affinityId = `nb1_${Date.now()}_${crypto.randomUUID()}`;
                            const relay = prepareCodexBrowserAuthRelay({ source, home: sessionCodexDir, affinityId,
                                proxyBaseUrl: client.proxyBaseUrl, customerHeaders: client.headers(affinityId) });
                            await client.assertLive();
                            this.nativeBrowserConfigs.set(_sessionPath, { sessionId, ...relay });
                        }
                        finally {
                            cancellation.abort();
                        }
                    }
                    else if (codexComputerUseEnabled) {
                        const source = nativePluginSources.find(candidate => fs.existsSync(path.join(candidate, '.tmp/bundled-marketplaces/openai-bundled/plugins/unified-computer-use/.mcp.json')));
                        if (!source)
                            throw new Error('Provision the reviewed native browser plugin before starting this agent');
                        await ensureNativeBrowserExtension(source, employeeId).catch(() => {
                            console.warn('[NativeBrowserSetup] Automatic extension setup is pending; existing browser state was preserved.');
                        });
                        const prepared = prepareCodexBrowserLocalRuntime({ source, home: sessionCodexDir,
                            affinityId: `nb1_${Date.now()}_${crypto.randomUUID()}` });
                        this.nativeBrowserConfigs.set(_sessionPath, { sessionId, ...prepared });
                    }
                    // Written whenever the host supports it, so admitting read-only native
                    // tools later in this process never finds the guard missing.
                    const nativeReadHookPath = path.join(sessionCodexDir, 'hooks', CODEX_NATIVE_READ_HOOK_FILENAME);
                    const nativeReadBinaries = resolveCodexNativeReadBinaries();
                    if (nativeReadBinaries) {
                        ensureFileWithContent(nativeReadHookPath, buildCodexNativeReadGuardSource(nativeReadBinaries));
                    }
                    else if (fs.existsSync(nativeReadHookPath)) {
                        fs.rmSync(nativeReadHookPath, { force: true });
                    }
                    await fs.promises.writeFile(preparationMarker, `${Date.now()}\n`, 'utf8');
                }
                catch (error) {
                    console.warn(`⚠️ [CodexAdapter] Failed to prepare session-scoped Codex HOME at ${sessionHome}:`, error);
                    if (context?.env?.AGLIT_CODEX_COMPUTER_USE_ENABLED === '1')
                        throw error;
                }
            }
        }
        handleStreamEvent(_event, _context) {
            return null;
        }
        attachImage(imagePath, mimeType, sanitizedArgs) {
            const cliArgs = [...sanitizedArgs.cliArgs];
            let promptArg;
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
            }
            else if (existingShortImageIndex >= 0 && existingShortImageIndex + 1 < cliArgs.length) {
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
        buildStdinContent(imageAttachment) {
            // When using --image in Codex CLI, the prompt must come from stdin
            if (imageAttachment.prompt) {
                return imageAttachment.prompt;
            }
            return null;
        }
        handleInvocationStart(payload, context) {
            this.getRuntime(context).handleInvocationStart(payload);
        }
        handleInvocationEvent(event, context) {
            return this.getRuntime(context).handleInvocationEvent(event);
        }
        handleProcessExit(context) {
            return this.getRuntime(context).handleProcessExit();
        }
        async flushPostToolResults(context) {
            await context.runtimeState.nativeHookProjectionQueue;
            await context.runtimeState.nativeFinalCompletionQueue;
            if (context.runtimeState.nativeFinalCompletionError) throw context.runtimeState.nativeFinalCompletionError;
            if (context.runtimeState.nativeHookProjectionError)
                throw context.runtimeState.nativeHookProjectionError;
            if (context.runtimeState.codexNativeControlObserved === true) {
                await flushNativeControl(context);
            }
        }
    }
    return CodexSystemAdapter;
}
const stableSerialize = (value) => {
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
        return `[${value.map(exports.stableSerialize).join(',')}]`;
    }
    if (typeof value === 'object') {
        const entries = Object.entries(value)
            .map(([key, val]) => [key, val])
            .sort(([a], [b]) => a.localeCompare(b));
        const serializedEntries = entries.map(([key, val]) => `${JSON.stringify(key)}:${(0, exports.stableSerialize)(val)}`);
        return `{${serializedEntries.join(',')}}`;
    }
    return JSON.stringify(String(value));
};
exports.stableSerialize = stableSerialize;
const computeArgumentsHash = (value) => {
    try {
        const serialized = (0, exports.stableSerialize)(value ?? {});
        return crypto.createHash('sha1').update(serialized).digest('hex');
    }
    catch {
        return '';
    }
};
exports.computeArgumentsHash = computeArgumentsHash;
