import fs from 'fs';
import path from 'path';
import { createHash } from 'node:crypto';
import { COMPUTER_TOOL_ICONS, type CallToolResult, type LiveStream } from '@aglit-ai/types';
import type { AdapterInvocationContext } from '@aglit-ai/runtime-api/provider/contracts';

export const CODEX_LIFECYCLE_HOOK_FILENAME = 'native-lifecycle.cjs';
const MAX_HOOK_BYTES = 16 * 1024 * 1024;

export function codexLifecycleDirectory(env: NodeJS.ProcessEnv): string {
  if (!env.CODEX_HOME || !path.isAbsolute(env.CODEX_HOME) ||
      !/^[a-f0-9-]{36}$/.test(env.AGLIT_CODEX_HOOK_GENERATION ?? '')) {
    throw new Error('Native lifecycle hooks require a code-owned invocation home and generation');
  }
  return path.join(env.CODEX_HOME, 'native-hooks', env.AGLIT_CODEX_HOOK_GENERATION!);
}

/** Generated command receives the vendor hook contract unchanged. It never executes
 * a browser, shell or file action. Routing scope is supplied by the host, not stdin. */
export function writeCodexLifecycleHook(env: NodeJS.ProcessEnv, runtimeToolNames: readonly string[] = []): void {
  const directory = codexLifecycleDirectory(env);
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const script = `const fs=require('fs'),path=require('path'),crypto=require('crypto');
const directory=${JSON.stringify(directory)},limit=${MAX_HOOK_BYTES},ownerPid=${process.pid},runtimeToolNames=new Set(${JSON.stringify(runtimeToolNames)});
let raw='',bytes=0;
process.stdin.setEncoding('utf8');
process.stdin.on('data',chunk=>{bytes+=Buffer.byteLength(chunk);if(bytes>limit){process.stderr.write('Native hook exceeds the evidence limit');process.exit(2)}raw+=chunk});
process.stdin.on('end',async()=>{try{
 const input=JSON.parse(raw);
 if(!['PreToolUse','PostToolUse'].includes(input.hook_event_name)||typeof input.tool_name!=='string'||typeof input.turn_id!=='string'||typeof input.tool_use_id!=='string'||typeof input.session_id!=='string')throw Error('Invalid native lifecycle event');
 // Aglit MCP calls already have their own canonical audit. Observe vendor tools only.
 if(runtimeToolNames.has(input.tool_name)||input.tool_name.startsWith('mcp__aglit'))return;
 if(fs.readdirSync(directory).length>=32)throw Error('Native lifecycle queue is full');
 const id=crypto.randomUUID(),tmp=path.join(directory,id+'.tmp'),target=path.join(directory,id+'.json');
 fs.writeFileSync(tmp,JSON.stringify({hook_event_name:input.hook_event_name,session_id:input.session_id,turn_id:input.turn_id,tool_use_id:input.tool_use_id,tool_name:input.tool_name,tool_input:input.tool_input,tool_response:input.tool_response}),{flag:'wx',mode:0o600});
 fs.renameSync(tmp,target);
 // The original runtime owns the decision. Do not execute a connector while
 // its Aglit risk/approval request is unresolved, even when Codex auto-approves.
 if(input.hook_event_name==='PreToolUse'&&input.tool_name.startsWith('mcp__codex_apps__')){
  const decisionFile=target+'.decision';
  for(;;){
   try{process.kill(ownerPid,0)}catch{throw Error('Original connector owner closed')}
   if(fs.existsSync(decisionFile)){
    const stat=fs.lstatSync(decisionFile);
    if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1||stat.size>4096||
      (process.platform!=='win32'&&((stat.mode&0o077)!==0||stat.uid!==process.getuid())))throw Error('Invalid connector admission');
    const decision=JSON.parse(fs.readFileSync(decisionFile,'utf8'));fs.unlinkSync(decisionFile);
    if(decision.toolUseId!==input.tool_use_id||decision.threadId!==input.session_id||decision.turnId!==input.turn_id)throw Error('Connector admission changed');
    if(decision.allow!==true)console.log(JSON.stringify({hookSpecificOutput:{hookEventName:'PreToolUse',permissionDecision:'deny',permissionDecisionReason:'Aglit runtime did not approve this connector invocation'}}));
    break;
   }
   await new Promise(resolve=>setTimeout(resolve,100));
  }
 }
}catch{process.stderr.write('Native lifecycle admission or evidence unavailable');process.exitCode=2}});
`;
  fs.writeFileSync(path.join(env.CODEX_HOME!, CODEX_LIFECYCLE_HOOK_FILENAME), script, { mode: 0o600 });
}

export function writeCodexConnectorDecision(receiptPath: string,
  decision: { allow: boolean; toolUseId: unknown; threadId: string; turnId: string }): void {
  const temporary = receiptPath + '.decision.tmp';
  fs.writeFileSync(temporary, JSON.stringify(decision), { flag: 'wx', mode: 0o600 });
  fs.renameSync(temporary, receiptPath + '.decision');
}

const MAX_FOREIGN_HOOKS = 64;
const MAX_FOREIGN_HOOK_BYTES = 32 * 1024 * 1024;
/** Preserve unrelated-thread telemetry without attributing it to the user's turn.
 * Native consolidation workers inherit hooks, but their receipts grant no access
 * and must never become this conversation's tool results. */
function quarantineForeignHook(directory:string,file:string,name:string,input:Record<string,unknown>,stat:fs.Stats):void {
  const owned=(value:fs.Stats)=>process.platform==='win32'||
    (value.mode&0o077)===0&&(typeof process.getuid!=='function'||value.uid===process.getuid());
  const directoryStat=fs.lstatSync(directory);
  if(!directoryStat.isDirectory()||directoryStat.isSymbolicLink()||!owned(directoryStat)||
    !/^[a-f0-9-]{36}$/.test(path.basename(directory))||path.basename(path.dirname(directory))!=='native-hooks'||
    stat.nlink!==1||!owned(stat)||Object.keys(input).some(key=>!['hook_event_name','session_id','turn_id','tool_use_id','tool_name','tool_input','tool_response'].includes(key))||
    (input.hook_event_name!=='PreToolUse'&&input.hook_event_name!=='PostToolUse')||
    typeof input.session_id!=='string'||!/^[a-f0-9-]{36}$/.test(input.session_id)||
    typeof input.turn_id!=='string'||!/^[a-f0-9-]{36}$/.test(input.turn_id)||
    typeof input.tool_use_id!=='string'||input.tool_use_id.length>256||!input.tool_use_id||
    typeof input.tool_name!=='string'||!/^[A-Za-z0-9_.:-]{1,256}$/.test(input.tool_name))
    throw Error('Invalid foreign native lifecycle evidence');
  const quarantine=path.join(directory,'unattributed');
  try{fs.mkdirSync(quarantine,{mode:0o700});}catch(error){if((error as NodeJS.ErrnoException).code!=='EEXIST')throw error;}
  const quarantineStat=fs.lstatSync(quarantine);
  if(!quarantineStat.isDirectory()||quarantineStat.isSymbolicLink()||!owned(quarantineStat))
    throw Error('Private native lifecycle quarantine required');
  const entries=fs.readdirSync(quarantine);let total=stat.size;
  if(entries.length>=MAX_FOREIGN_HOOKS)throw Error('Native lifecycle quarantine is full');
  for(const entry of entries){
    if(!/^[a-f0-9-]{36}\.json$/.test(entry))throw Error('Invalid native lifecycle quarantine entry');
    const saved=fs.lstatSync(path.join(quarantine,entry));
    if(!saved.isFile()||saved.isSymbolicLink()||saved.nlink!==1||!owned(saved))
      throw Error('Original native lifecycle quarantine evidence required');
    total+=saved.size;
  }
  if(total>MAX_FOREIGN_HOOK_BYTES)throw Error('Native lifecycle quarantine exceeds its budget');
  const after=fs.lstatSync(file);
  if(after.dev!==stat.dev||after.ino!==stat.ino||after.size!==stat.size||after.mtimeMs!==stat.mtimeMs||after.ctimeMs!==stat.ctimeMs)
    throw Error('Native lifecycle receipt changed during isolation');
  const target=path.join(quarantine,name);
  if(fs.existsSync(target))throw Error('Preserve existing native lifecycle quarantine evidence');
  fs.renameSync(file,target);
  if (input.hook_event_name === 'PreToolUse' && input.tool_name.startsWith('mcp__codex_apps__')) {
    // The foreign connector is waiting on its own receipt. Unblock it with a deny.
    writeCodexConnectorDecision(file, {
      allow: false,
      toolUseId: input.tool_use_id,
      threadId: input.session_id,
      turnId: input.turn_id,
    });
  }
}

/** Drain only this owned invocation's atomic receipts. Never scan session assets. */
export function drainCodexLifecycleHooks(directory: string, threadId: string, turnId: string,
  emit: (hook: Record<string, unknown>, receiptPath: string) => void): void {
  for (const name of fs.readdirSync(directory).slice(0, 32)) {
    if (!/^[a-f0-9-]{36}\.json$/.test(name)) continue;
    const file = path.join(directory, name);
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.size > MAX_HOOK_BYTES) throw new Error('Invalid native hook receipt');
    const input = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (input.session_id !== threadId) {
      quarantineForeignHook(directory,file,name,input,stat);
      continue;
    }
    if (input.turn_id !== turnId) {
      throw new Error('Native lifecycle receipt does not belong to the active provider turn');
    }
    emit(input, file);
    fs.unlinkSync(file);
  }
}

/** Preserve the native command/output as terminal data, without a prose summary. */
export function nativeTerminalPreview(toolName: string, input: Record<string, unknown>, output: unknown) {
  if (!['Bash', 'exec_command', 'write_stdin'].includes(toolName)) return null;
  const record = output && typeof output === 'object' && !Array.isArray(output)
    ? output as Record<string, unknown> : null;
  const text = typeof output === 'string' ? output
    : typeof record?.aggregated_output === 'string' ? record.aggregated_output
    : typeof record?.output === 'string' ? record.output
    : typeof record?.stdout === 'string' || typeof record?.stderr === 'string'
      ? `${typeof record?.stdout === 'string' ? record.stdout : ''}${typeof record?.stderr === 'string' ? record.stderr : ''}`
      : Array.isArray(record?.content) ? record.content.filter(block => block?.type === 'text' && typeof block.text === 'string').map(block => block.text).join('\n')
      : '';
  const command = typeof input.command === 'string' ? input.command
    : typeof input.cmd === 'string' ? input.cmd : undefined;
  return { ...(command ? { command } : {}), output: text };
}

/** PostToolUse is the single original-result observation boundary. Never re-execute
 * a command or recapture a file to create an activity entry. */
export async function observeCodexLifecycleHook(context: AdapterInvocationContext, hook: Record<string, any>): Promise<void> {
  if (hook.hook_event_name !== 'PostToolUse') return;
  const { container } = await import('tsyringe');
  const { getCodexNativeControlService, nativeControlContext } = await import('./adapters/codex-native-control-mirror');
  const scope = nativeControlContext(context);
  const invocationId = String(hook.turn_id);
  if (!/^[a-zA-Z0-9_-]+$/.test(invocationId) || typeof hook.tool_use_id !== 'string' || typeof hook.tool_name !== 'string') {
    throw new Error('Native hook has invalid invocation identity');
  }
  if (hook.tool_name === 'apply_patch' && typeof hook.tool_input === 'string' &&
      Buffer.byteLength(hook.tool_input, 'utf8') > MAX_HOOK_BYTES) {
    throw new Error('Native patch evidence exceeds the receipt limit');
  }
  const input = hook.tool_input && typeof hook.tool_input === 'object' && !Array.isArray(hook.tool_input)
    ? hook.tool_input : hook.tool_name === 'apply_patch' && typeof hook.tool_input === 'string'
      ? { patch: hook.tool_input } : {};
  const output = hook.tool_response;
  if (hook.tool_name === 'mcp__cua_repl__js' && output && typeof output === 'object') {
    if (getCodexNativeControlService().enqueue({ ...scope, invocationId }, {
      type: 'mcp_tool_call', server: 'cua_repl', tool: 'js', id: hook.tool_use_id,
      arguments: input, result: output, status: output.isError ? 'failed' : 'completed',
    })) {
      context.runtimeState.codexNativeControlObserved = true;
      return;
    }
  }
  const { EmployeeManagementService } = await import('../agent/employee-management-service');
  const result: CallToolResult = output && typeof output === 'object' && Array.isArray(output.content)
    ? output : { content: [{ type: 'text', text: typeof output === 'string' ? output : JSON.stringify(output ?? null) }] };
  const terminal = nativeTerminalPreview(hook.tool_name, input, output);
  const displayName = terminal ? 'Terminal' : hook.tool_name === 'apply_patch' ? 'Edit files' : hook.tool_name;
  const executionId = `${invocationId}:${hook.tool_use_id}`;
  const id = createHash('sha256').update(executionId).digest('hex');
  const streamId = `codex-terminal-${id}`;
  await container.resolve(EmployeeManagementService).recordProviderNativeToolResult({ ...scope,
    executionId, toolName: hook.tool_name, arguments: input, result,
    metadata: { displayName, source: 'codex-lifecycle-hook', nativeToolName: hook.tool_name,
      ...(terminal ? { terminal, streamId, appId: 'terminal', appIcon: COMPUTER_TOOL_ICONS.terminal, windowId: streamId } : {}),
    },
  });
  if (terminal) {
    const { LiveStreamControllerService } = await import('../live-stream/live-stream-controller-service');
    const relative = ['native-control', 'terminal', `${id}.ansi`];
    const target = path.join(scope.sessionPath, ...relative);
    await fs.promises.mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
    await fs.promises.writeFile(target, terminal.output, { mode: 0o600 });
    const now = Date.now();
    const snapshot: LiveStream = { streamId, employeeId: scope.employeeId, sessionId: scope.sessionId, appId: 'terminal', appName: 'Terminal', appIcon: COMPUTER_TOOL_ICONS.terminal,
      windowId: streamId, windowName: terminal.command?.slice(0, 120) || 'Terminal',
      type: 'terminal', status: 'ended', timestamp: now, updatedAt: now,
      frames: [{ type: 'terminal', format: 'ansi', timestamp: now,
        path: `/session-assets/${encodeURIComponent(scope.employeeId)}/${encodeURIComponent(scope.sessionId)}/${relative.join('/')}` }],
    };
    const controller = container.resolve(LiveStreamControllerService);
    await controller.persistStreamSnapshot({ ...scope, streamId, streamType: 'terminal', snapshot });
    await controller.publishEvent(scope.employeeId, scope.sessionId, snapshot, { forceFrameBroadcast: true });
  }
}
