import * as fs from 'fs';
import * as path from 'path';

import { PathManager } from '../../../utils/path-manager';
import {
  HermesAdapter,
  resolveHermesInferenceEndpoint,
  resolveSessionHermesHome,
  type HermesInferenceEndpoint,
} from '../../provider/adapters/hermes-adapter';
import type { Harness, HarnessCommand, HarnessEvent, HarnessTurnInput } from '../harness';
import { buildHermesStreamJsonCommand } from './stream-json-command';

const NATIVE_SESSION_FILENAME = 'native-session-id';

const readNativeSessionPath = (sessionPath: string): string =>
  path.join(resolveSessionHermesHome(sessionPath), NATIVE_SESSION_FILENAME);

const extractNativeSessionId = (event: Record<string, unknown>): string | null => {
  const direct =
    (typeof event.session_id === 'string' && event.session_id.trim()) ||
    (typeof event.sessionId === 'string' && event.sessionId.trim()) ||
    '';
  if (direct) {
    return direct;
  }
  const nested = event.session;
  if (nested && typeof nested === 'object') {
    const record = nested as Record<string, unknown>;
    const nestedId =
      (typeof record.id === 'string' && record.id.trim()) ||
      (typeof record.session_id === 'string' && record.session_id.trim()) ||
      '';
    if (nestedId) {
      return nestedId;
    }
  }
  return null;
};

export class HermesHarness implements Harness {
  readonly id = 'hermes' as const;
  private readonly adapter = new HermesAdapter();

  prepare(input: HarnessTurnInput): void {
    const env = {
      ...this.adapter.buildEnvironment({
        agentId: input.agentId,
        sessionId: input.sessionId,
        sessionPath: input.sessionPath,
        workingDirectory: input.workingDirectory,
      }),
      ...input.env,
    };
    if (input.model) {
      env.AGLIT_MODEL = input.model;
      env.HERMES_INFERENCE_MODEL = input.model;
    }
    this.adapter.writeConfigToHost({
      agentId: input.agentId,
      sessionId: input.sessionId,
      sessionPath: input.sessionPath,
      mcpStandalonePath: input.mcpStandalonePath,
      appPath: PathManager.getUserDataPath(),
      hostHomeDir: process.env.HOME || '',
      env,
      developerInstructions: input.instructions,
    });
  }

  buildArgs(input: HarnessTurnInput): string[] {
    const prompt = (
      input.prompt ||
      (input.resumeNativeSessionId
        ? 'Continue the current task from the persisted session state.'
        : '')
    ).replace(/\0/g, '');
    const sanitized = this.adapter.sanitizeArgs(
      [
        ...(input.model ? ['--model', input.model] : []),
        '--reasoning',
        input.env.AGLIT_REASONING_EFFORT || 'low',
      ],
      prompt.length > 0 ? prompt : undefined,
      input.resumeNativeSessionId
        ? { hermesResumeSessionId: input.resumeNativeSessionId }
        : { hermesContinueName: input.sessionId }
    );
    let args = sanitized.cliArgs;
    if (input.imagePath) {
      const withImage = this.adapter.attachImage(
        input.imagePath,
        input.imageMimeType || 'image/png',
        { ...sanitized, cliArgs: args }
      );
      args = withImage.cliArgs;
    }
    return args;
  }

  buildCommand(input: HarnessTurnInput): HarnessCommand {
    const env = this.adapter.buildEnvironment({
      sessionPath: input.sessionPath,
      sessionId: input.sessionId,
      agentId: input.agentId,
      workingDirectory: input.workingDirectory,
    });
    const merged = { ...env, ...input.env };
    merged.HERMES_EPHEMERAL_SYSTEM_PROMPT = [
      input.instructions?.trim(),
      'For visible reasoning, progress updates, and tool reasons, describe the action and its purpose in plain language. Do not mention tool IDs, MCP names, schemas, or internal routing unless the user asks for implementation details. For example, say "Preparing to reply" rather than "Loading p1_system schema", and "Checking open terminals" rather than "Calling p1_terminal". Keep exact tool names and parameter names in tool calls.',
      'Every Aglit MCP call requires x_aglit_ai_tool_reason: include a short description of why the action helps the user. Preserve this field when using tool_call or execute_tools. Never omit it.',
      'Workspace instructions use short capability names such as p1_system. These are not Hermes callable names. Use the exact MCP name listed in the tool catalog; never pass a short capability name to tool_call or invoke it directly. For deferred tools, obtain the schema with tool_describe using its exact catalog name, then use that same name in tool_call. Reuse schemas already obtained in this session.',
      'Use only parameters advertised by the retrieved schema. Do not invent optional fields. Reuse known resource IDs instead of listing resources again. When an execution result already includes the actual output needed to verify the request, use that evidence without a redundant read.',
      ['manager', 'executor', 'auditor', 'final_response'].includes(
        input.env.AGLIT_LONG_HORIZON_ROLE || ''
      )
        ? 'Use Aglit MCP tools for all execution. This is an internal LongHorizon episode: do not call respond_to_user or request_clarification; return the required role report. Manager spoken acknowledgement and factual progress through p1_system action="speak" are permitted communication, not task execution. When the agent contract requires initial acknowledgement, do that before planning; schema discovery needed to call speak is permitted. Never claim unaudited completion.'
        : 'Use Aglit MCP tools for all execution. Finish the request with p1_system action="respond_to_user" after the work is complete. Provider prose alone does not deliver a reply. Retrieve the reply capability schema together with any other schemas needed for the request in one tool_describe call. Once the work is verified, invoke respond_to_user as your next action; do not end the turn with a prose-only final answer. If a concrete user answer is required, use p1_system action="request_clarification".',
    ]
      .filter(Boolean)
      .join('\n\n');
    const endpoint = resolveHermesInferenceEndpoint(merged);
    if (endpoint) {
      merged.OPENAI_BASE_URL = endpoint.requestUrl;
      if (endpoint.usesDeviceSigning) merged.AGLIT_HERMES_SIGNED_GATEWAY = '1';
      merged.OPENAI_API_KEY = endpoint.token;
    }
    return {
      ...buildHermesStreamJsonCommand(PathManager.getHermesCliPath(), this.buildArgs(input)),
      cwd: input.workingDirectory,
      env: merged,
    };
  }

  parseLine(line: string): HarnessEvent | null {
    const trimmed = line.trim();
    if (!trimmed.startsWith('{')) {
      return null;
    }
    let event: Record<string, unknown>;
    try {
      event = JSON.parse(trimmed) as Record<string, unknown>;
    } catch {
      return null;
    }
    const type = typeof event.type === 'string' ? event.type : '';
    const nativeSessionId = extractNativeSessionId(event);
    if (nativeSessionId && (type === 'system' || type === 'session')) {
      return { type: 'session', nativeSessionId };
    }
    if (
      type === 'model_route' &&
      typeof event.model === 'string' &&
      typeof event.provider === 'string'
    ) {
      return { type: 'model_route', model: event.model, provider: event.provider };
    }
    if (type === 'reasoning') {
      return typeof event.text === 'string' && event.text
        ? { type: 'reasoning', text: event.text }
        : null;
    }
    if (type === 'tool_result') {
      return { type: 'tool_result', isError: event.is_error === true };
    }
    if (type === 'text') {
      const text =
        typeof event.text === 'string'
          ? event.text
          : typeof event.data === 'string'
            ? event.data
            : '';
      return text ? { type: 'text', text } : null;
    }
    if (type === 'tool_use' || type === 'tool_call' || type === 'mcp_tool' || type === 'tool') {
      return {
        type: 'tool',
        name:
          typeof event.name === 'string'
            ? event.name
            : typeof event.tool_name === 'string'
              ? event.tool_name
              : undefined,
        input: event.input ?? event.arguments ?? event.args,
        id: typeof event.id === 'string' ? event.id : undefined,
      };
    }
    if (type === 'result') {
      if (event.error || (typeof event.exit_code === 'number' && event.exit_code !== 0)) {
        const message = typeof event.error === 'string' ? event.error : JSON.stringify(event.error);
        return { type: 'error', message: message || `Hermes exited with code ${event.exit_code}` };
      }
      const text = typeof event.text === 'string' ? event.text : '';
      return text ? { type: 'text', text } : { type: 'done' };
    }
    if (type === 'error') {
      const message =
        typeof event.message === 'string' ? event.message : JSON.stringify(event.message ?? event);
      return { type: 'error', message };
    }
    return nativeSessionId ? { type: 'session', nativeSessionId } : null;
  }

  readPersistedNativeSessionId(sessionPath: string): string | null {
    try {
      const value = fs.readFileSync(readNativeSessionPath(sessionPath), 'utf8').trim();
      return value || null;
    } catch {
      return null;
    }
  }

  persistNativeSessionId(sessionPath: string, nativeSessionId: string): void {
    const trimmed = nativeSessionId.trim();
    if (!trimmed) {
      return;
    }
    const target = readNativeSessionPath(sessionPath);
    fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
    fs.writeFileSync(target, `${trimmed}\n`, { encoding: 'utf8', mode: 0o600 });
  }
}

export const describeHermesEndpoint = (
  env?: Record<string, string | undefined>
): HermesInferenceEndpoint | null => resolveHermesInferenceEndpoint(env);
