import type { MobileEmployeeExecutionMetadata } from './employeeTool';
import schema from '@aglit-ai/types/schema/mobile-remote-manager-terminal.schema.json';
import { createRuntimeApiClient, RuntimeApiEndpoint, type ToolInput } from '@aglit-ai/types';
import * as ExpoCrypto from 'expo-crypto';
import { buildMobileMcpToolCall } from '../lib/mobileMcpToolCall';
import { performVerifiedMobileDeviceRequest, type NativeDeviceAssetContext } from '../utils/verifiedMobileDeviceRequest';
import { validateNativeInput } from './schemaValidation';

type TerminalInput = {
  action: 'open_terminal' | 'execute_command' | 'read_terminal' | 'close_terminal';
  source_device_id: string;
  source_employee_id: string;
  source_session_id: string;
  window_id?: string;
  command?: string;
};
type Capability = {
  accountId: string;
  accountScopeId: string;
  deviceId: string;
  employeeId: string;
  sessionId: string;
  sessionToken: string;
  identityFingerprint: string;
  serverPublicKey: string;
  signingPublicKey?: string;
  encryptionPublicKey?: string;
  shell: 'posix' | 'powershell' | 'unsupported';
  pending?: { marker: string; tail: string };
  lastExitCode?: number;
  busy: boolean;
};
// A UI switch recreates the employee tool. Retain only this runtime's issued window
// capabilities in module memory, bound to the exact account and verified pairing.
const openedTerminals = new Map<string, Capability>();
const matchesPairing = (entry: Capability, context: NativeDeviceAssetContext): boolean => {
  const session = context.sessions[entry.deviceId];
  // scopeId is a document/UI generation and changes when switching computers.
  // Pairing and account identities are the durable terminal authority.
  return context.accountId === entry.accountId &&
    (context.accountScopeId ?? context.scopeId) === entry.accountScopeId &&
    context.deviceIds.includes(entry.deviceId) && !!session &&
    session.sessionToken === entry.sessionToken &&
    session.verifiedIdentityFingerprint === entry.identityFingerprint &&
    session.serverPublicKey === entry.serverPublicKey &&
    context.signing.publicKeyBase64 === entry.signingPublicKey &&
    context.encryption.publicKeyBase64 === entry.encryptionPublicKey;
};
const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const auditedResponse = (row: Record<string, unknown>): Record<string, unknown> => {
  const fullResponse = record(record(row.fullToolData).response);
  if (Object.keys(fullResponse).length) return fullResponse;
  const value = row.result;
  if (typeof value !== 'string') return record(value);
  if (value.length > 8 * 1024 * 1024) return {};
  try { return record(JSON.parse(value)); } catch { return {}; }
};
const validId = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/.test(value);
const shellDialect = (value: unknown): Capability['shell'] => {
  if (typeof value !== 'string') return 'unsupported';
  const shell = value.toLowerCase();
  if (/(^|[\\/])(pwsh|powershell)(\.exe)?$/.test(shell)) return 'powershell';
  if (/(^|[\\/])(sh|bash|zsh|dash|ksh)(\.exe)?$/.test(shell)) return 'posix';
  return 'unsupported';
};
const quotePosix = (value: string) => `'${value.replace(/'/g, `'"'"'`)}'`;
const quotePowerShell = (value: string) => `'${value.replace(/'/g, "''")}'`;
const newMarker = () => `AGLIT_COMMAND_${Array.from(ExpoCrypto.getRandomBytes(16), byte => byte.toString(16).padStart(2, '0')).join('')}__`;
const wrappedCommand = (command: string, marker: string, shell: Capability['shell']) => {
  const middle = Math.floor(marker.length / 2), left = marker.slice(0, middle), right = marker.slice(middle);
  if (shell === 'powershell') {
    return `$global:LASTEXITCODE = 0; Invoke-Expression ${quotePowerShell(command)}; $__aglit_success = $?; $__aglit_exit = if ($__aglit_success) { 0 } elseif ($LASTEXITCODE -ne 0) { [int]$LASTEXITCODE } else { 1 }; Write-Output ('{0}{1}:{2}' -f ${quotePowerShell(left)},${quotePowerShell(right)},$__aglit_exit)`;
  }
  if (shell === 'posix')
    return `eval ${quotePosix(command)}; command printf '\\n%s%s:%s\\n' ${quotePosix(left)} ${quotePosix(right)} "$?"`;
  throw new Error('This terminal shell does not support verified command completion');
};
const observeCompletion = (entry: Capability, output: string) => {
  const pending = entry.pending;
  if (!pending) return output;
  const combined = pending.tail + output;
  const markerAt = combined.indexOf(pending.marker + ':');
  if (markerAt >= 0) {
    const suffix = combined.slice(markerAt + pending.marker.length + 1);
    const match = /^(-?\d{1,10})(?:\r?\n|$)/.exec(suffix);
    if (match) {
      const code = Number(match[1]);
      if (Number.isSafeInteger(code)) {
        entry.lastExitCode = code;
        entry.pending = undefined;
        return output.replace(`${pending.marker}:${match[1]}`, '');
      }
    }
  }
  pending.tail = combined.slice(-Math.max(128, pending.marker.length + 16));
  return output;
};

export type MobileRemoteManagerTerminal = {
  description: string;
  execute(input: unknown, signal?: AbortSignal, metadata?: MobileEmployeeExecutionMetadata): Promise<Record<string, unknown>>;
};

/** A phone-originated terminal on the selected paired computer, not an SSH client. */
export function createMobileRemoteManagerTerminal(
  getContext: () => NativeDeviceAssetContext,
  ensureSession: (deviceId: string, signal?: AbortSignal) => Promise<void>,
): MobileRemoteManagerTerminal {
  // UI component recreation must not erase a pending approved command's receipt.
  const opened = openedTerminals;
  return {
    description: 'Open a new dedicated terminal on one paired managed source computer, execute a single command, read its saved output, and close it. Use a saved source chat and its exact agent. open_terminal chooses a new server window; never pass an existing terminal ID. execute_command/read_terminal/close_terminal require the window_id returned here for this account and source chat. A submitted command can still be running; read until completion_observed is true. Another command is blocked while its outcome is unknown. A timeout has an unknown outcome, so inspect the source chat before retrying. This uses Aglit terminal authorization and is not native phone SSH. Never read or print credentials. Actions: open_terminal(source_device_id,source_employee_id,source_session_id); execute_command(the source fields,window_id,command); read_terminal(the source fields,window_id); close_terminal(the source fields,window_id). Unknown fields are rejected.',
    async execute(rawInput, signal, metadata) {
      if (signal?.aborted) throw new Error('Remote terminal action stopped');
      validateNativeInput(schema, rawInput);
      const input = rawInput as TerminalInput;
      const initial = getContext();
      if (!initial.accountId || !initial.deviceIds.includes(input.source_device_id))
        throw new Error('Sign in and select an authorized source computer');
      await ensureSession(input.source_device_id, signal);
      const context = getContext();
      if (context.accountId !== initial.accountId || context.scopeId !== initial.scopeId ||
          !context.deviceIds.includes(input.source_device_id) || signal?.aborted)
        throw new Error('Remote terminal account scope changed');
      const source = { deviceId: input.source_device_id, employeeId: input.source_employee_id, sessionId: input.source_session_id };
      const currentContext = () => ({ ...getContext(), ...(signal ? { signal } : {}) });
      const client = createRuntimeApiClient({ baseUrl: context.runtimeBaseUrl, context: 'remote' });
      // A saved chat read establishes the original source. Selectors do not grant access.
      const chat = await performVerifiedMobileDeviceRequest(context.scopeId, source.deviceId, {
        method: 'GET',
        path: client.url(RuntimeApiEndpoint.GET_CHAT, { sessionId: source.sessionId }, {
          query: { deviceId: source.deviceId, employeeId: source.employeeId, includeMessages: false, includeToolExecutions: false },
        }),
      }, currentContext);
      const conversation = record(chat.conversation), chatMetadata = record(chat.chat);
      if (chat.success !== true || !chat.conversation ||
          (conversation.id ?? conversation.sessionId ?? chat.sessionId) !== source.sessionId ||
          (conversation.employeeId ?? chatMetadata.employeeId) !== source.employeeId)
        throw new Error('Original source computer chat is unavailable');

      const call = async (args: Record<string, unknown>, reason: string) => {
        const tool = buildMobileMcpToolCall({
          toolName: 'p1_terminal',
          args: { ...args, ...(metadata?.riskScore !== undefined ? { x_aglit_ai_risk_score: metadata.riskScore } : {}) } as ToolInput<'p1_terminal'> & Record<string, unknown>,
          reason: metadata?.toolReason || reason,
          idPrefix: 'mobile-terminal',
        });
        let response: Record<string, unknown>;
        try {
          response = await performVerifiedMobileDeviceRequest(context.scopeId, source.deviceId, {
            method: 'POST',
            path: client.url(RuntimeApiEndpoint.EXECUTE_TOOL_PUBLIC, {}, {
              query: { deviceId: source.deviceId, employeeId: source.employeeId },
            }),
            body: {
              ...tool,
              context: { employeeId: source.employeeId, sessionId: source.sessionId, userHidden: false },
              _meta: { sessionId: source.sessionId, conversationSessionId: source.sessionId, stream: false, source: 'user' },
            },
            // Type and close may wait for the source computer's normal tool approval.
            timeoutMs: args.action === 'type' || args.action === 'close' ? 120000 : 15000,
          }, currentContext);
        } catch (error) {
          const failure = error as { status?: unknown; diagnostic?: unknown };
          const status = typeof failure.status === 'number' && Number.isInteger(failure.status)
            ? `HTTP ${failure.status}` : 'transport error';
          const diagnostic = typeof failure.diagnostic === 'string' &&
            /^[A-Za-z0-9_$.[\]:,= -]{1,240}$/.test(failure.diagnostic) ? `, ${failure.diagnostic}` : '';
          throw new Error(args.action === 'view'
            ? `Remote terminal read failed (${status}${diagnostic})`
            : `Remote terminal action outcome is unknown (${status}${diagnostic}). Inspect the source chat and terminal before retrying.`);
        }
        if (response.jsonrpc !== '2.0' || response.id !== tool.id || response.error)
          throw new Error('Remote terminal tool response was rejected');
        const result = record(response.result), meta = record(result._meta);
        if (meta.toolId !== 'p1_terminal' || meta.sessionId !== source.sessionId)
          throw new Error('Remote terminal result changed source chat');
        return { result, meta, structured: record(meta.result) };
      };
      const capability = (windowId: string) => {
        const entry = opened.get(windowId);
        if (!entry || !matchesPairing(entry, getContext()) ||
            entry.deviceId !== source.deviceId || entry.employeeId !== source.employeeId || entry.sessionId !== source.sessionId)
          throw new Error('Open a dedicated terminal in this source chat first');
        if (entry.busy) throw new Error('The dedicated terminal already has an action in progress');
        return entry;
      };
      const view = async (windowId: string) => {
        const reply = await call({ action: 'view', windowId }, 'Read the dedicated remote terminal output');
        if (reply.result.isError === true || reply.meta.windowId !== windowId ||
            reply.structured.windowId !== windowId || reply.structured.sessionId !== source.sessionId)
          throw new Error('Dedicated terminal output is unavailable');
        const output = reply.structured.output;
        if (output !== undefined && typeof output !== 'string')
          throw new Error('Invalid dedicated terminal output');
        return {
          output: typeof output === 'string' ? output : '',
          output_unchanged: reply.structured.outputUnchanged === true,
          output_truncated: reply.structured.outputTruncatedForChat === true,
          process_status: typeof reply.structured.processStatus === 'string' ? reply.structured.processStatus : null,
          terminal_status: typeof reply.structured.status === 'string' ? reply.structured.status : null,
          is_process_running: reply.structured.isProcessRunning === true || reply.meta.isProcessRunning === true,
        };
      };
      const auditedTools = async () => {
        const detail = await performVerifiedMobileDeviceRequest(context.scopeId, source.deviceId, {
          method: 'GET',
          path: client.url(RuntimeApiEndpoint.GET_CHAT, { sessionId: source.sessionId }, {
            query: { deviceId: source.deviceId, employeeId: source.employeeId, includeMessages: false,
              includeToolExecutions: true, includeFullToolData: true, toolExecutionLimit: 20 },
          }),
        }, currentContext);
        const conversation = record(detail.conversation), chatMetadata = record(detail.chat);
        if (detail.success !== true || (conversation.id ?? conversation.sessionId ?? detail.sessionId) !== source.sessionId ||
            (conversation.employeeId ?? chatMetadata.employeeId) !== source.employeeId || !Array.isArray(conversation.toolExecutions))
          throw new Error('Original terminal tool history is unavailable');
        return conversation.toolExecutions.map(record);
      };
      // PTY view can lag a completed approved tool. The original chat's audited
      // type result is authoritative when its random marker and window both match.
      const auditPendingCommand = async (windowId: string, entry: Capability) => {
        const marker = entry.pending?.marker;
        if (!marker) return null;
        const middle = Math.floor(marker.length / 2), left = marker.slice(0, middle), right = marker.slice(middle);
        const matches = (await auditedTools()).filter(row => {
          const args = record(row.arguments), metadata = record(row.metadata);
          const sent = typeof args.text === 'string' ? args.text : record(metadata.arguments).text;
          return row.toolName === 'p1_terminal' && args.action === 'type' && args.windowId === windowId &&
            typeof sent === 'string' && sent.includes(left) && sent.includes(right);
        });
        // Native history can project multiple phases for one tool execution. The
        // random marker identifies this command; prefer a completed audited output.
        for (const matched of matches) {
          const response = auditedResponse(matched), meta = record(response._meta), structured = record(meta.result);
          if (meta.toolId === 'p1_terminal' && meta.sessionId === source.sessionId && meta.windowId === windowId &&
              response.isError !== true && typeof structured.output === 'string') {
            const output = observeCompletion(entry, structured.output);
            if (!entry.pending) return { output, output_source: 'original_chat_tool_receipt', approval_pending: false };
          }
        }
        const pending = matches.find(matched => {
          const metadata = record(matched.metadata);
          return metadata.approvalStatus === 'pending' || matched.approvalStatus === 'pending' || matched.status === 'pending';
        });
        return pending ? { output: null, output_source: null, approval_pending: true,
          approval_id: validId(pending.id) ? pending.id : null } : null;
      };
      if (input.action === 'open_terminal') {
        // Revoked accounts and replaced pairings cannot keep a stale local capability.
        for (const [id, entry] of opened) if (!matchesPairing(entry, getContext())) opened.delete(id);
        if ([...opened.values()].filter(entry => entry.accountId === context.accountId).length >= 4)
          throw new Error('Close a dedicated terminal before opening another');
        const reply = await call({ action: 'open', name: 'Mobile manager terminal' }, 'Open a dedicated terminal for this phone chat');
        const windowId = reply.meta.windowId;
        if (reply.result.isError === true || reply.meta.action !== 'open' || !validId(windowId) ||
            reply.structured.windowId !== windowId || reply.structured.sessionId !== source.sessionId ||
            reply.structured.displayName !== 'Mobile manager terminal' || opened.has(windowId))
          throw new Error('Remote terminal open did not return a new dedicated window');
        const shell = shellDialect(reply.structured.shell);
        const pairing = getContext().sessions[source.deviceId];
        if (!pairing?.sessionToken || !pairing.verifiedIdentityFingerprint || !pairing.serverPublicKey)
          throw new Error('Verified source computer pairing changed during terminal open');
        opened.set(windowId, { accountId: context.accountId!, accountScopeId: context.accountScopeId ?? context.scopeId,
          deviceId: source.deviceId, employeeId: source.employeeId, sessionId: source.sessionId,
          sessionToken: pairing.sessionToken, identityFingerprint: pairing.verifiedIdentityFingerprint,
          serverPublicKey: pairing.serverPublicKey, signingPublicKey: context.signing.publicKeyBase64,
          encryptionPublicKey: context.encryption.publicKeyBase64, shell, busy: false });
        return { success: true, source_device_id: source.deviceId, source_employee_id: source.employeeId,
          source_session_id: source.sessionId, window_id: windowId, opened: true,
          command_execution_supported: shell !== 'unsupported' };
      }
      const windowId = input.window_id!;
      const entry = capability(windowId);
      entry.busy = true;
      try {
        if (input.action === 'read_terminal') {
          const state = await view(windowId);
          state.output = observeCompletion(entry, state.output);
          let audited: Awaited<ReturnType<typeof auditPendingCommand>> = null;
          if (entry.pending) try { audited = await auditPendingCommand(windowId, entry); } catch { /* PTY view remains usable. */ }
          return { success: true, source_device_id: source.deviceId, source_session_id: source.sessionId,
            window_id: windowId, ...state,
            ...(audited?.output && !entry.pending ? { output: audited.output, output_source: audited.output_source } : {}),
            approval_pending: audited?.approval_pending === true,
            ...(audited?.approval_pending && audited.approval_id ? { approval_id: audited.approval_id } : {}),
            command_pending: !!entry.pending,
            completion_observed: entry.lastExitCode !== undefined,
            command_exit_code: entry.lastExitCode ?? null,
            command_succeeded: entry.lastExitCode === undefined ? null : entry.lastExitCode === 0 };
        }
        if (input.action === 'close_terminal') {
          const commandOutcomeUnknown = !!entry.pending;
          const reply = await call({ action: 'close', windowId }, 'Close this phone-owned remote terminal');
          if (reply.result.isError === true || reply.meta.windowId !== windowId ||
              reply.meta.sessionClosed !== true || reply.meta.action !== 'close')
            throw new Error('Dedicated terminal closure was not confirmed');
          opened.delete(windowId);
          return { success: true, source_device_id: source.deviceId, source_session_id: source.sessionId,
            window_id: windowId, closed: true, command_outcome_unknown: commandOutcomeUnknown };
        }
        const previous = await view(windowId);
        observeCompletion(entry, previous.output);
        if (entry.pending) try { await auditPendingCommand(windowId, entry); } catch { /* Keep the unknown-outcome guard. */ }
        if (entry.pending) throw new Error('The prior command outcome is unknown; read this terminal until completion or close it');
        if (previous.terminal_status === 'inactive') throw new Error('The dedicated terminal is inactive; close it and open a new one');
        if (previous.is_process_running) throw new Error('Wait for the prior terminal command to finish');
        const marker = newMarker();
        const command = wrappedCommand(input.command!, marker, entry.shell);
        entry.pending = { marker, tail: '' };
        entry.lastExitCode = undefined;
        let reply: Awaited<ReturnType<typeof call>>;
        try {
          reply = await call({ action: 'type', windowId, text: command,
            submit_command: true, interpret_escape_sequences: false }, 'Execute one command in this phone-owned terminal');
        } catch (error) {
          let audited: Awaited<ReturnType<typeof auditPendingCommand>> = null;
          try { audited = await auditPendingCommand(windowId, entry); } catch { /* Preserve unknown outcome. */ }
          if (audited?.output && !entry.pending)
            return { success: true, source_device_id: source.deviceId, source_session_id: source.sessionId,
              window_id: windowId, input_accepted: true, command_pending: false, completion_observed: true,
              command_exit_code: entry.lastExitCode ?? null, command_succeeded: entry.lastExitCode === 0,
              output: audited.output, output_source: audited.output_source };
          if (audited?.approval_pending)
            return { success: true, source_device_id: source.deviceId, source_session_id: source.sessionId,
              window_id: windowId, input_accepted: false, command_pending: true, completion_observed: false,
              command_exit_code: null, command_succeeded: null, approval_pending: true,
              ...(audited.approval_id ? { approval_id: audited.approval_id } : {}),
              next_action: 'Approve the pending tool in the original source chat, then read_terminal' };
          throw error;
        }
        if (reply.meta.inputBlockedDueToRunningCommand === true) entry.pending = undefined;
        if (reply.meta.windowId !== windowId || reply.meta.submitCommand !== true ||
            reply.meta.commandAlreadyRunning === true || reply.meta.inputAppendedNotExecuted === true ||
            reply.result.isError === true)
          throw new Error('Remote command was not confirmed as a new terminal command; inspect the original terminal before retrying');
        if (typeof reply.structured.output === 'string') observeCompletion(entry, reply.structured.output);
        const receipt = () => ({ success: true, source_device_id: source.deviceId, source_session_id: source.sessionId,
          window_id: windowId, input_accepted: true, command_pending: !!entry.pending,
          command_exit_code: entry.lastExitCode ?? null, completion_observed: entry.lastExitCode !== undefined,
          command_succeeded: entry.lastExitCode === undefined ? null : entry.lastExitCode === 0 });
        try {
          const state = await view(windowId);
          state.output = observeCompletion(entry, state.output);
          return { ...receipt(), ...state };
        } catch { return { ...receipt(), output_unavailable: true, next_action: 'read_terminal' }; }
      } finally {
        entry.busy = false;
      }
    },
  };
}
