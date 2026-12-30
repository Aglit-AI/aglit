import { nativeMemoryInstructions } from '@aglit-ai/runtime-api/provider/native-memory-guidance';
import { releaseCodexHistoryHomeLaunch } from '@aglit-ai/runtime-api/provider/codex-history-custody';
import type { CodexRuntimeTools } from './codex-runtime-tools';
import { createNativeCodexAccount } from './codex-model-account';
import { CODEX_IMAGE_TOOL, CODEX_LIFECYCLE_HOOK_FILENAME, writeCodexLifecycleHook } from './codex-native-lifecycle-hooks';
import { spawn } from 'child_process';
import { EventEmitter } from 'events';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { withWindowsHideSpawn } from '../../utils/subprocess';
import type { ProviderInvocationHandle } from '../chat/chat-orchestrator-service';
import type { CodexNativeGuard } from './codex-native-hooks';
import { codexNativeGuardManifest, codexToolMatcherExcluding } from './codex-native-hooks';
import { describeCodexSpawnError, resolveCodexNativeCommand } from './codex-native-command';
import {
  usesCustomerDevelopmentCodexAccount,
} from './customer-development-codex-account';
import { nativeSpawnPathMetadata } from './codex-native-invocation-ownership';
import type { CodexNativeInput, NativeUserMailbox } from './codex-native-invocation-ownership';
import { CodexNativeConversation } from './codex-native-invocation-conversation';

export interface CodexNativeInvocationOptions {
  command: string;
  args: string[];
  env: NodeJS.ProcessEnv;
  cwd: string;
  processDirectory?: string;
  sessionId: string;
  employeeId: string;
  input: CodexNativeInput;
  guard: CodexNativeGuard;
  mailbox: NativeUserMailbox;
  tools: CodexRuntimeTools;
  displayCommand: string;
  cleanupFn: () => Promise<void>;
  terminateFn: (signal?: NodeJS.Signals) => Promise<void>;
  onTurnCompleted?: () => Promise<void>;
  onHistoryBinding?: (threadId: string, rolloutPath?: string) => Promise<void>;
  onProtocolTiming?: (stage: string, elapsedMs: number, detail?: string) => void;

  resident?: boolean;
  assertResidentTurnAuthorized?: () => Promise<void>;
  onNativeClosed?: () => void;
  onResidentIdle?: () => Promise<void>;
  canCloseResident?: () => Promise<boolean>;
}

export interface CodexNativeInvocationHandle extends ProviderInvocationHandle {
  readonly initialTurnSettled: Promise<void>;
  canRetainNative(): boolean;
  reattachNative(options: CodexNativeInvocationOptions): Promise<CodexNativeInvocationHandle>;
  closeNative(): Promise<void>;
}

function nativeTurnChannels() {
  const stdout = new EventEmitter(), stderr = new EventEmitter(), exits = new EventEmitter();
  const buffered: string[] = [];
  let stderrBuffer = '', completed = false;
  let completion = Promise.resolve();
  const turnListeners: Array<() => void | Promise<void>> = [];
  let failure: Error | null = null;
  let ended: {code: number | null; signal: NodeJS.Signals | null} | null = null;
  stdout.on('newListener', event => {
    if (event === 'data' && buffered.length) {
      const lines = buffered.splice(0); setImmediate(() => lines.forEach(line => stdout.emit('data', line)));
    }
  });
  stderr.on('newListener', event => {
    if (event === 'data' && stderrBuffer) {
      const value = stderrBuffer; stderrBuffer = ''; setImmediate(() => stderr.emit('data', value));
    }
  });
  return {
    stdout, stderr,
    emit(event: Record<string, unknown>) {
      const line = JSON.stringify(event) + '\n';
      if (stdout.listenerCount('data')) stdout.emit('data', line); else buffered.push(line);
    },
    writeStderr(value: string) {
      if (stderr.listenerCount('data')) stderr.emit('data', value);
      else stderrBuffer = (stderrBuffer + value).slice(-16 * 1024);
    },
    complete() {
      completed = true;
      // Registration order is lifecycle first, request accounting second. Join
      // both before a different request can adopt this original native owner.
      for (const listener of turnListeners.splice(0)) completion = completion.then(listener);
      return completion;
    },
    onTurn(listener: () => void | Promise<void>) {
      if (completed) completion = completion.then(listener); else turnListeners.push(listener);
    },
    settled() { return completion; },
    release() {
      stdout.removeAllListeners(); stderr.removeAllListeners(); exits.removeAllListeners();
      buffered.length = 0; stderrBuffer = ''; failure = null;
    },
    onExit(listener: (code: number | null, signal: NodeJS.Signals | null) => void) {
      exits.on('exit', listener); if (ended) { const value = ended; setImmediate(() => listener(value.code, value.signal)); }
    },
    error(error: Error) { failure = error; if (exits.listenerCount('error')) exits.emit('error', error); },
    onError(listener: (error: Error) => void) {
      exits.on('error', listener); if (failure) { const value = failure; setImmediate(() => listener(value)); }
    },
    close(code: number | null, signal: NodeJS.Signals | null) {
      ended = {code, signal}; exits.emit('exit', code, signal); stdout.emit('close'); stderr.emit('close');
    },
  };
}

/** Only a new invocation that actually selected the accepted native harness retires legacy model tools. */
function nativeMemoryOptions(options:CodexNativeInvocationOptions):CodexNativeInvocationOptions {
  const tools=options.tools;
  return {...options,input:{...options.input,
    developerInstructions:nativeMemoryInstructions(options.input.developerInstructions),
    coldDeveloperInstructions:nativeMemoryInstructions(options.input.coldDeveloperInstructions)},
    tools:{...tools,definitions:tools.definitions.map(namespace=>({...namespace,
      tools:namespace.tools.filter(tool=>tool.name!=='p1_memory')})),
      execute:(...args:Parameters<CodexRuntimeTools['execute']>)=>{
        if(args[0]==='p1_memory')return Promise.reject(Error('Use the native memories tools in this conversation'));
        return tools.execute(...args);
      }}};
}

export const spawnCodexNativeInvocation = (initialOptions: CodexNativeInvocationOptions): CodexNativeInvocationHandle => {
  let options = initialOptions;
  const resident = initialOptions.resident, lifetimeCleanup = initialOptions.cleanupFn, onNativeClosed = initialOptions.onNativeClosed;

  let turn = nativeTurnChannels();
  let reattached = false, terminating = false;
  const newAdmission = () => {
    let resolve!: () => void, reject!: (error: Error) => void;
    const promise = new Promise<void>((yes, no) => { resolve = yes; reject = no; });
    void promise.catch(() => {});
    return {promise, resolve, reject};
  };
  let admission = newAdmission();
  let failed = false;
  let closed: {code: number | null; signal: NodeJS.Signals | null} | null = null;
  let cleaned = false;
  const cleanup = async () => { if (!cleaned) { cleaned = true; await lifetimeCleanup(); } };
  // thread/start can allocate a path before the first user turn creates the rollout.
  let settleInitialTurn!: () => void;
  const initialTurnSettled = new Promise<void>(resolve => { settleInitialTurn = resolve; });
  if (initialOptions.input.resumeSessionId) settleInitialTurn();
  const emit = (event: Record<string, unknown>) => {
    if (event.type === 'turn.started') settleInitialTurn();
    turn.emit(event);
  };
  const nativeCommand = resolveCodexNativeCommand(options.command, options.args, options.env);
  // A receipt-verified owned build is adopted only for future invocations.
  // Stock binaries and already-running conversations retain their original host.
  nativeCommand.env = { ...nativeCommand.env };
  delete nativeCommand.env.AGLIT_CODEX_FEDERATED_MEMORY;
  delete nativeCommand.env.AGLIT_CODEX_NATIVE_MEMORY_TOOLS;
  let memoryHarness = false;
  if (options.tools.nativeMemoryBackend && nativeCommand.env.CODEX_MANAGED_PACKAGE_ROOT) {
    const harness = options.tools.nativeMemoryHarness;
    if (harness) {
      nativeCommand.command = harness.command;
      nativeCommand.env.AGLIT_CODEX_FEDERATED_MEMORY = '1';
      // This accepted owned harness supersedes the stock adapter's legacy
      // memories=false override. Keep upstream root-session eligibility, leases
      // and generation rules; never change the user's global Codex config.
      nativeCommand.args.push('-c','features.memories=true',
        '-c','memories.generate_memories=true','-c','memories.use_memories=true',
        '-c','memories.dedicated_tools=true');
      memoryHarness = true;
    }
  }
  if(memoryHarness){
    options=nativeMemoryOptions(options);
    nativeCommand.env.AGLIT_CODEX_NATIVE_MEMORY_TOOLS='1';
    // This deny-only marker reaches only this invocation's existing owned MCP
    // server. Do not create or modify any other MCP/global configuration.
    const config=fs.readFileSync(path.join(nativeCommand.env.CODEX_HOME!,'config.toml'),'utf8');
    if(/^\[mcp_servers\.aglit\]\s*$/m.test(config))
      nativeCommand.args.push('-c','mcp_servers.aglit.env.AGLIT_CODEX_NATIVE_MEMORY_TOOLS="1"');
  }
  const originalGuard = options.guard;
  const unboundManifest = codexNativeGuardManifest(originalGuard);
  const lifecyclePath = path.join(nativeCommand.env.CODEX_HOME!, CODEX_LIFECYCLE_HOOK_FILENAME);
  const unboundLifecycle = fs.readFileSync(lifecyclePath);
  // The native hook protocol also concatenates namespace and function names.
  // Enumerate exact registered aliases; a shared prefix grants no authority.
  nativeCommand.env.AGLIT_CODEX_DYNAMIC_TOOL_NAMES = JSON.stringify(options.tools.definitions
    .flatMap(namespace => namespace.tools.flatMap(tool => [tool.name,
      `${namespace.name}.${tool.name}`, `${namespace.name}__${tool.name}`, `${namespace.name}${tool.name}`])));
  if (memoryHarness) {
    const aliases = JSON.parse(nativeCommand.env.AGLIT_CODEX_DYNAMIC_TOOL_NAMES) as string[];
    for (const name of ['search', 'read', 'list', 'add_ad_hoc_note']) {
      aliases.push('memories.' + name, 'memories__' + name, 'memories' + name);
    }
    nativeCommand.env.AGLIT_CODEX_DYNAMIC_TOOL_NAMES = JSON.stringify(aliases);
  }
  writeCodexLifecycleHook(nativeCommand.env, JSON.parse(nativeCommand.env.AGLIT_CODEX_DYNAMIC_TOOL_NAMES));
  const boundLifecycle = fs.readFileSync(lifecyclePath);
  // Hook environments can be empty. Bind the exact host-owned registration and
  // audit location into the trusted command, preserving shell inherit=none.
  const guardPolicy = Buffer.from(JSON.stringify({
    // Admit the exact extension name to the lifecycle approval hook. Keep it
    // out of the MCP list above so the hook cannot skip the runtime decision.
    tools: [...JSON.parse(nativeCommand.env.AGLIT_CODEX_DYNAMIC_TOOL_NAMES),
      ...(nativeCommand.env.AGLIT_CODEX_IMAGE_GENERATION_ENABLED === '1' ? [CODEX_IMAGE_TOOL] : [])],
    nativeIoEnabled: nativeCommand.env.AGLIT_CODEX_NATIVE_IO_ENABLED === '1',
    nativeReadEnabled: nativeCommand.env.AGLIT_CODEX_NATIVE_READ_ENABLED === '1',
    home: nativeCommand.env.CODEX_HOME,
  })).toString('base64url');
  // Codex reports a registered tool to hooks by its bare name, or by namespace and
  // name joined with no separator. Both hooks return at once for exactly these
  // names, so on Windows, where each hook costs a shell and a Node start, the
  // matcher leaves them out. Every other tool still runs both hooks.
  const toolMatcher = process.platform === 'win32'
    ? codexToolMatcherExcluding([
      ...options.tools.definitions.flatMap(namespace => namespace.tools.flatMap(tool => [tool.name, `${namespace.name}${tool.name}`])),
      ...(memoryHarness ? ['search', 'read', 'list', 'add_ad_hoc_note'].map(name => 'memories' + name) : []),
    ].filter(name => (JSON.parse(nativeCommand.env.AGLIT_CODEX_DYNAMIC_TOOL_NAMES!) as string[]).includes(name)))
    : undefined;
  options = { ...options, guard: { ...options.guard,
    command: `${options.guard.command} ${guardPolicy}`, ...(toolMatcher ? { toolMatcher } : {}) } };
  const boundManifest = codexNativeGuardManifest(options.guard);
  fs.writeFileSync(options.guard.manifestPath, boundManifest);
  let accountReader: ReturnType<typeof createNativeCodexAccount> | undefined;
  const nativeAccount = options.env.AGLIT_NATIVE_CODEX_OAUTH === '1'
    ? { tokens: async () => {
      const reader = await (accountReader ??= createNativeCodexAccount(options.sessionId,
        options.env.AGLIT_MODEL_CONNECTION_ID!, options.env.AGLIT_NATIVE_CODEX_MODEL!).catch(error => {
        accountReader = undefined;
        throw error;
      }));
      return reader.tokens();
    } } : undefined;
  if (nativeAccount) {
    // Native ChatGPT authentication owns inference. No proxy key or endpoint is inherited.
    for (const key of ['OPENAI_BASE_URL', 'OPENAI_API_KEY', 'AGLIT_LOCAL_MODEL_PROXY_BASE_URL',
      'AGLIT_PUBLIC_MODEL_PROXY_BASE_URL', 'AGLIT_PUBLIC_API_ACCESS_TOKEN', 'AGLIT_PROXY_DUMMY_TOKEN']) delete nativeCommand.env[key];
  }
  let child: ReturnType<typeof spawn>;
  const processDirectory = options.processDirectory ?? options.cwd;
  try {
    child = spawn(
      nativeCommand.command,
      nativeCommand.args,
      withWindowsHideSpawn({
        cwd: processDirectory,
        env: nativeCommand.env,
        stdio: ['pipe', 'pipe', 'pipe'],
        detached: process.platform !== 'win32',
      })
    );
  } catch (error) {
    try {
      const failure = error as NodeJS.ErrnoException;
      console.error('[CodexNativeSpawnFailure]', JSON.stringify({
        code: typeof failure?.code === 'string' ? failure.code : null,
        syscall: typeof failure?.syscall === 'string' ? failure.syscall : null,
        executable: nativeSpawnPathMetadata(nativeCommand.command),
        cwd: nativeSpawnPathMetadata(processDirectory),
      }));
    } catch {
      // Diagnostics must never replace the original launch error.
    }
    throw error instanceof Error ? describeCodexSpawnError(error, nativeCommand.command, processDirectory) : error;
  }
  const nativeStdin = child.stdin;
  const nativeStdout = child.stdout;
  const nativeStderr = child.stderr;
  if (!nativeStdin || !nativeStdout || !nativeStderr) {
    child.kill('SIGTERM');
    void cleanup();
    throw new Error('Codex native protocol requires piped stdio');
  }
  // A chat's builds, checks and searches inherit this priority, so they yield to the
  // app serving the device and its UI instead of competing with them. Idle CPU is
  // still theirs. AGLIT_CHAT_WORKER_NICE=0 keeps normal priority.
  const workerNice = Number.parseInt(process.env.AGLIT_CHAT_WORKER_NICE ?? '0', 10);
  if (child.pid && Number.isInteger(workerNice) && workerNice > 0) {
    try { os.setPriority(child.pid, Math.min(workerNice, 19)); } catch { /* Priority is advisory. */ }
  }
  const terminate = (signal: NodeJS.Signals = 'SIGTERM') => {
    if (process.platform !== 'win32' && child.pid) {
      try {
        process.kill(-child.pid, signal);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
      }
    } else child.kill(signal);
  };
  let buffer = '';
  let stdoutChars = 0, stderrChars = 0, stdoutLines = 0;
  const conversation = new CodexNativeConversation({
    waitForTurnAccounting: () => turn.settled(),
    sessionId: options.sessionId,
    employeeId: options.employeeId,
    codexHome: typeof nativeCommand.env.CODEX_HOME === 'string' ? nativeCommand.env.CODEX_HOME : undefined,
    historyHome: nativeCommand.env.AGLIT_CODEX_HISTORY_HOME ?? nativeCommand.env.CODEX_SQLITE_HOME ?? nativeCommand.env.CODEX_HOME,
    cwd: options.cwd,
    localGuardDirectory: process.platform === 'win32' ? options.processDirectory : undefined,
    guard: options.guard,
    nativeControlEnabled: options.env.AGLIT_CODEX_COMPUTER_USE_ENABLED === '1',
    nativeMemoryTools: memoryHarness,
    input: options.input,
    nativeAccount,
    modelConnectionApiKey: !nativeAccount && options.input.nativeModelProvider === 'openai' && !usesCustomerDevelopmentCodexAccount()
      ? nativeCommand.env.AGLIT_PROXY_DUMMY_TOKEN : undefined,
    mailbox: options.mailbox,
    tools: options.tools,
    onTurnCompleted: () => options.onTurnCompleted?.() ?? Promise.resolve(),
    onHistoryBinding: (threadId, rolloutPath) => options.onHistoryBinding?.(threadId, rolloutPath) ?? Promise.resolve(),
    resident,
    beforeTurnSubmission: () => resident ? admission.promise : Promise.resolve(),
    memoryTemplate: memoryHarness && options.tools.nativeMemoryOwnerBinding ? { ...nativeCommand, cwd: options.cwd, ownerBinding: options.tools.nativeMemoryOwnerBinding } : undefined,
    startupDiagnostics: () => ({ childPid: child.pid ?? null, stdoutChars, stderrChars, stdoutLines, bufferedStdoutChars: buffer.length, stdinDestroyed: nativeStdin.destroyed, childClosed: closed !== null }),
    protocolTiming: (method, elapsedMs, detail) => {
      try { options.onProtocolTiming?.(method, elapsedMs, detail); }
      catch { /* Timing observation cannot change native delivery. */ }
      const line = JSON.stringify({ type: 'native.protocol_timing', timestamp: new Date().toISOString(), method, elapsedMs }) + '\n';
      turn.writeStderr(line);
    },
    mcpStartupTiming: (status, elapsedMs) => {
      const line = JSON.stringify({ type: 'native.mcp_startup_timing', timestamp: new Date().toISOString(), status, elapsedMs }) + '\n';
      turn.writeStderr(line);
    },
    write: message => {
      if (nativeStdin.destroyed) throw new Error('Codex native stdin is closed');
      nativeStdin.write(JSON.stringify(message) + '\n');
    },
    emit,
    finish: (isFailed, released) => {
      failed ||= isFailed;
      // Transfer still waits for the original child close before exporting history.
      if (isFailed || released) terminate();
      else if (resident && conversation.retainsNativeProcess()) {
        options.onProtocolTiming?.('resident-end', 0, conversation.isResidentIdle() ? 'idle' : 'busy');
        const completedTurn = turn, completedOptions = options;
        void completedTurn.complete().then(() => {
          if (turn === completedTurn && conversation.isResidentIdle()) return completedOptions.onResidentIdle?.();
        }).catch(error => { failed = true; turn.error(error); conversation.stop(); terminate(); });
      }
      else nativeStdin.end();
    },
  });
  // Pipe errors are emitted asynchronously and are not child-process errors.
  // Keep them scoped to this connection rather than an uncaught host exception.
  nativeStdin.on('error', error => {
    if (closed) return;
    conversation.stop();
    failed = true;
    turn.error(error);
    terminate();
  });
  // Node can resume paused pipes when the child exits. Discard unbound output
  // in that case and when draining a cancelled Windows launch.
  let outputAdmitted = process.platform !== 'win32';
  nativeStdout.setEncoding('utf8');
  nativeStdout.on('data', chunk => {
    if (!outputAdmitted) return;
    stdoutChars += chunk.length;
    buffer += chunk;
    let index: number;
    while ((index = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, index);
      buffer = buffer.slice(index + 1);
      if (!line.trim()) continue;
      stdoutLines += 1;
      try {
        conversation.receive(JSON.parse(line));
      } catch {
        emit({
          type: 'turn.failed',
          error: { message: 'Invalid Codex native protocol event' },
        });
        failed = true;
        terminate();
      }
    }
  });
  nativeStderr.setEncoding('utf8');
  nativeStderr.on('data', chunk => {
    stderrChars += chunk.length;
    turn.writeStderr(chunk);
  });
  child.on('error', error => {
    conversation.stop();
    turn.error(child.pid === undefined ? describeCodexSpawnError(error, nativeCommand.command, processDirectory) : error);
  });
  child.on('close', (code, signal) => {
    admission.reject(new Error('Original native process closed before turn admission'));
    conversation.stop();
    try {
      conversation.nativeProcessClosed(code, signal);
    } catch (error) {
      // Keep unreadable/unretired state fail-closed; never suppress process cleanup.
      emit({
        type: 'native.pending_mcp_generation_retirement_failed',
        error: { message: error instanceof Error ? error.message : String(error) },
      });
    }
    terminate();
    closed = { code: failed ? 1 : code, signal: failed ? null : signal };
    releaseCodexHistoryHomeLaunch(nativeCommand.env.CODEX_HOME);
    turn.close(closed.code, closed.signal);
    void cleanup();
    settleInitialTurn();
    onNativeClosed?.();
  });
  child.once('spawn', () => {
    void (async () => {
      const originalChildIsLive = () => !closed && child.exitCode === null && child.signalCode === null;
      if (process.platform === 'win32') {
        const pid = child.pid;
        if (!originalChildIsLive()) return;
        if (!pid) throw new Error('Missing Windows native child process');
        // Buffer at the pipe, with backpressure. No native event, tool call or
        // account request can be handled before the normal ownership checks.
        nativeStdout.pause();
        try {
          await conversation.start({
            bind: () => conversation.bindNativeChild(pid, nativeCommand.command, originalChildIsLive),
            isLive: originalChildIsLive,
            resumeOutput: () => { outputAdmitted = true; nativeStdout.resume(); },
          });
        } finally {
          // Also drain a failed or cancelled launch so the child can close.
          if (nativeStdout.isPaused()) nativeStdout.resume();
        }
        return;
      }
      if (child.pid) await conversation.bindNativeChild(child.pid, nativeCommand.command, originalChildIsLive);
      // No input is submitted after the original process exited, even before stdio close.
      if (originalChildIsLive()) await conversation.start();
    })().catch(error => {
      conversation.stop();
      failed = true;
      turn.error(error);
      terminate();
    });
  });
  const originalClosed = new Promise<void>(resolve => child.once('close', () => resolve()));
  const makeHandle = (): CodexNativeInvocationHandle => {
    const channels = turn;
    return {
      initialTurnSettled,
      provider: 'codex', stdout: channels.stdout, stderr: channels.stderr,
      onExit: listener => channels.onExit(listener), onError: listener => channels.onError(listener),
      onTurnCompleted: listener => channels.onTurn(listener),
      isResidentIdle: () => conversation.isResidentIdle(),
      canRetainNative: () => conversation.canRetain(),
      kill: async signal => { terminating = true; conversation.stop(); terminate(signal); await options.terminateFn(signal); },
      activateResidentTurn: resident ? async () => {
        await options.assertResidentTurnAuthorized?.();
        admission.resolve();
        if (reattached) await conversation.activateReattachment();
      } : undefined,
      cleanup, pid: child.pid, displayCommand: options.displayCommand, requiresContainer: false,
      closeNative: async () => {
        if (!terminating && !closed && options.canCloseResident && !await options.canCloseResident())
          throw new Error('Original native owner retains active work');
        terminating = true;
        conversation.beginResidentClose();
        await turn.settled();
        conversation.stop(); terminate();
        await options.terminateFn();
        let timer: NodeJS.Timeout | undefined;
        try { await Promise.race([originalClosed, new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => reject(new Error('Original native process closure unconfirmed')), 10_000);
        })]); } finally { if (timer) clearTimeout(timer); }
      },
      reattachNative: async next => {
        if(memoryHarness)next=nativeMemoryOptions(next);
        await turn.settled();
        if (!conversation.canRetain()) throw new Error('Original native owner is not idle');
        // The ordinary config writer stages an unbound guard for a new process.
        // Reuse must restore this original child's exact registered policy, not
        // drop its arguments or reset its lifecycle catalogue to an empty set.
        if (next.guard.manifestPath !== originalGuard.manifestPath ||
            next.guard.lifecycleDirectory !== originalGuard.lifecycleDirectory ||
            codexNativeGuardManifest(next.guard) !== unboundManifest)
          throw new Error('Changed developer policy requires a new native process');
        const stagedManifest = fs.readFileSync(originalGuard.manifestPath, 'utf8');
        const stagedLifecycle = fs.readFileSync(lifecyclePath);
        if (![unboundManifest, boundManifest].includes(stagedManifest) ||
            !stagedLifecycle.equals(unboundLifecycle) && !stagedLifecycle.equals(boundLifecycle))
          throw new Error('Changed developer policy requires a new native process');
        fs.writeFileSync(originalGuard.manifestPath, boundManifest);
        fs.writeFileSync(lifecyclePath, boundLifecycle);
        // Rejected proof must retain the previous owner's teardown authority and
        // completed channels; the next request's handle does not exist yet.
        await conversation.reattach(next.input);
        turn.release();
        options = next;
        reattached = true;
        admission = newAdmission();
        turn = nativeTurnChannels();
        const handle = makeHandle();
        return handle;
      },
    };
  };
  return makeHandle();
};

export { synthesizeOwnedCodexSpeech, hasOwnedCodexHistoryOwner, acquireOwnedCodexHistoryLease, inspectActiveCustomerCodexNativeRuntime, prepareNewNativeVoiceOwner, answerOwnedCodexVoice, stopOwnedCodexVoice, isOwnedResidentCodexProcess, idleResidentCodexHookGeneration, waitForCodexToolBoundary } from './codex-native-invocation-ownership';

export type { NativeUserMailbox, CodexNativeInput, ActiveCustomerNativeCatalog } from './codex-native-invocation-ownership';

export { CodexNativeConversation } from './codex-native-invocation-conversation';
