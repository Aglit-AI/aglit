import { MOBILE_PROJECT_DRIVE } from './folderSyncStorage';
import { paginateFromNewest, projectToolExecutionsForChat } from '@aglit-ai/runtime-api/provider/conversation-history';
import { NativeModules } from 'react-native';
import { browseNativeProjectDirectory } from './nativeProjectDirectory';
import {mobileAccountServerController} from './accountServer';
import { describeMobileSshAccess } from './mobileSsh';
import { createSessionEventsSseLifecycle } from '@aglit-ai/runtime-api/provider/session-store';
import { DEFAULT_AGENT_EXAMPLE_PHRASES, getToolSchema, normalizeProviderReasoningEffort, type ProviderModelSettings } from '@aglit-ai/types';
import { isPipelineDeviceId } from '@aglit-ai/types/pipeline-native-execution';
import { RUNTIME_API_ROUTE_DEFS, type ExecuteOnDeviceComputerToolInput, type OnDeviceComputerToolResult } from '@aglit-ai/types/generated/runtime-api-types';
import type { PrivateNativeRuntimeBridge, PrivateNativeRuntimeRequest, PrivateNativeRuntimeResponse } from '../../host-setup-shared/src/contracts/private-native-runtime';
import type { NativeTaskStore } from './taskStore';
import { NativeSessionStore } from './sessionStore';
import { readMobileLocalAccountId, readMobileChatModelSelection } from './mobileModelSelection';

type Schema = Record<string, unknown>;
type RuntimeOptions = {
  sessions: NativeSessionStore;
  chatAttachments?: ReturnType<typeof import('./nativeChatAttachments').createNativeChatAttachments>;
  accountNamespace?: string;
  tasks?: NativeTaskStore;
  employeeTool?: import('./employeeTool').MobileEmployeeTool;
  computer?: { providerStatus(): Promise<boolean>; modelSettings(): { useModelProxy: boolean; connectionId: string | null }; pendingProjects(): Promise<Array<{name:string;path:string}>>; promotePendingProject(path:string,groupId:string,assertCurrent?:()=>void): Promise<void>; prepareProjectImport(source: string): Promise<(target: string, assertCurrent?: () => void) => Promise<void>>; projectDirectories(teamId?: string, includeHidden?: boolean, onIncomplete?: () => void): Promise<Array<{id:string;name:string;path:string;enabled:boolean}>>; state(): unknown; desktopState(): unknown; executeTool(input: ExecuteOnDeviceComputerToolInput, signal?: AbortSignal): Promise<OnDeviceComputerToolResult> };
  projectsChanged?(): void;
  updateMemory?(input: { name: string; text: string; expectedText: string }): Promise<void>;
  memories?(): Promise<import('@aglit-ai/types').RuntimeApi.GetAgentCodexMemoriesOutput>;
  sharedMemories?(input:{memory_query?:string;memory_path?:string}):Promise<unknown>;
  models?(): Promise<Array<{ id: string; name: string }>>;
  modelSettings?(): { useModelProxy: boolean; connectionId: string | null };
  modelCatalog?(useModelProxy?: boolean, connectionId?: string | null, localOnly?: boolean): Promise<{ models: Array<{ id: string; name: string; provider?: string }>; accounts: import('@aglit-ai/types').RuntimeApi.ModelConnectionSnapshot['connections']; proxyingEnabled: boolean }>;
  voiceAvailable?(): Promise<boolean>;
  voiceGeneration?(): number;
  settings?(): { enableAutopilotByDefault: boolean; riskInstructions: string; skillNotes: string; voiceGender?: 'female' | 'male' };
  updateApprovalSettings?(settings: { enableAutopilotByDefault: boolean; riskInstructions: string }): Promise<void>;
  updateSkillNotes?(text: string): Promise<void>;
  updateSystemPrompt?(systemPrompt: string): Promise<void>;
  updateName?(name: string, voiceGender?: 'female' | 'male'): Promise<void>;
  updateModelSelection?(provider: string, model: string, proxy?: { useModelProxy?: boolean; connectionId?: string | null }): Promise<void>;
  report?(event: { operationId: string; status: number; error?: string }): void;
  state(): { configured: boolean; assistant_name: string; model: string; provider?: string; provider_connected?: boolean; system_prompt?: string };
  validate(schema: Schema, input: unknown): void;
};
const operations = new Set(['getAgentFolderSync','exchangeFolderSync','getSshAccess','getAgentCodexMemories', 'updateAgentCodexMemory', 'getAgentSkillOverview', 'updateAgentSkills', 'updateAgentApprovalSettings', 'updateAgentName', 'updateAgentSystemPrompt', 'getAgentModelCatalog', 'updateAgentModelSelection', 'approveToolPublic', 'rejectToolPublic', 'executeAgentTool', 'executeOnDeviceComputerTool', 'getOnDeviceComputer', 'getOnDeviceComputerDesktop', 'listAgents', 'getAgent', 'getAgentChatConfig', 'initSession', 'getChat', 'providerStreamPublic', 'sessionEventsStream', 'listChats', 'activeChatsStream', 'stopChat', 'updateVoiceMode']);
const streams = new Set(['providerStreamPublic', 'sessionEventsStream', 'activeChatsStream']);
const jsonHeaders = { 'content-type': 'application/json' };
const streamHeaders = { 'content-type': 'text/event-stream', 'cache-control': 'no-store' };

/** UTF-8 base64 without Node Buffer or browser-only globals. */
export function nativeRuntimeBase64(text: string) {
  const binary = encodeURIComponent(text).replace(/%([0-9A-F]{2})/g, (_, byte: string) => String.fromCharCode(parseInt(byte, 16)));
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  let result = '';
  for (let i = 0; i < binary.length; i += 3) {
    const a = binary.charCodeAt(i), b = binary.charCodeAt(i + 1), c = binary.charCodeAt(i + 2);
    result += alphabet[a >> 2] + alphabet[((a & 3) << 4) | (Number.isNaN(b) ? 0 : b >> 4)];
    result += Number.isNaN(b) ? '=' : alphabet[((b & 15) << 2) | (Number.isNaN(c) ? 0 : c >> 6)];
    result += Number.isNaN(c) ? '=' : alphabet[c & 63];
  }
  return result;
}
function object(value: unknown): value is Record<string, unknown> { return Boolean(value) && typeof value === 'object' && !Array.isArray(value); }
/** Tools the phone forwards to another employee's computer through the verified device route. */
const PEER_TOOL_NAMES: ReadonlySet<string> = new Set(['p1_task', 'p1_todo', 'p1_system', 'p1_employee', 'p1_file', 'p1_chat']);
function bool(value: unknown, fallback: boolean) {
  if (value === undefined) return fallback;
  if (value === 'true') return true;
  if (value === 'false') return false;
  throw new Error('Invalid boolean query');
}
function integer(value: unknown, fallback: number, min: number, max: number) {
  if (value === undefined) return fallback;
  if (typeof value !== 'string' || !/^\d+$/.test(value)) throw new Error('Invalid numeric query');
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < min || number > max) throw new Error('Numeric query is outside its limit');
  return number;
}
function response(status: number, body: unknown): PrivateNativeRuntimeResponse { return { status, headers: jsonHeaders, bodyBase64: nativeRuntimeBase64(JSON.stringify(body)) }; }

/** Native composition only: follow exactly the group returned by a verified source. */
export async function followNativeProject(computer: NonNullable<RuntimeOptions['computer']>,
  folder: import('@aglit-ai/types').RuntimeApi.FolderSyncFolderView, wake: () => void, current: () => void, teamId?: string) {
  current();
  if (!folder.account_group_id || !folder.enabled) throw Error('Project registration was not confirmed');
  wake();
  for (let attempt = 0; attempt < 30; attempt++) {
    current();
    const folders = await computer.projectDirectories(teamId); current();
    const local = folders.find(project => project.id === folder.account_group_id && project.enabled && project.name === folder.name);
    if (local) return {local,folders};
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  throw Error('Project is registered; reopen it after this phone finishes foreground synchronization');
}

/** Mounted only by the trusted native app shell. This does not enroll a public device. */
export function createMobileNativeRuntime(options: RuntimeOptions): PrivateNativeRuntimeBridge & { invalidate(): void } {
  const { sessions } = options;
  let invalidated = false;
  const invalidationListeners = new Set<() => void>();
  const openStreams = new Set<() => void>();
  let voiceCheck: { generation: number; available: boolean; pending: boolean; checkedAt: number } | undefined;
  const agent = () => ({ id: sessions.employeeId, name: options.state().assistant_name,
    shortDescription: 'Assistant on this phone',
    systemPrompt: options.state().system_prompt ?? '',
    enableAutopilotByDefault: options.settings?.().enableAutopilotByDefault ?? false,
    riskInstructions: options.settings?.().riskInstructions ?? '',
    examplePhrases: DEFAULT_AGENT_EXAMPLE_PHRASES.map(example => ({ ...example })),
    providerSettings: { voiceGender: options.settings?.().voiceGender, chatProvider: options.state().provider ?? 'codex', chatModel: options.state().model, ...options.modelSettings?.() } });
  function admit(input: PrivateNativeRuntimeRequest) {
    if (invalidated || !options.state().configured) throw new Error('Mobile runtime is unavailable');
    if (!object(input) || input.version !== 1 || !operations.has(input.operationId) ||
        Object.keys(input).some(key => !['version', 'operationId', 'pathParams', 'query', 'body'].includes(key)) ||
        !object(input.pathParams) || !object(input.query)) throw new Error('Unsupported native runtime request');
    const route = RUNTIME_API_ROUTE_DEFS[input.operationId as keyof typeof RUNTIME_API_ROUTE_DEFS];
    const projectTransport = input.operationId === 'getAgentFolderSync' || input.operationId === 'exchangeFolderSync';
    // These private selectors route through the native account's verified peer
    // adapter; they are not public endpoint query declarations or caller identity.
    const toolCall = input.operationId === 'executeAgentTool';
    const toolName = toolCall && object(input.body) && object(input.body.params) ? input.body.params.name : undefined;
    const pipelineTransport = toolName === 'p1_pipeline';
    // Another employee's computer (its task board, todos, chats) is reached the
    // same way the web Console reaches it: through the verified device route.
    // The destination resolves its own employee and enforces its approvals.
    const peerTransport = !pipelineTransport && typeof toolName === 'string' && PEER_TOOL_NAMES.has(toolName) &&
      typeof input.query.deviceId === 'string' && input.query.deviceId !== sessions.deviceId;
    // The Console's device-change subscription adds these to the active chats stream. The
    // desktop route tolerates unknown query keys; this closed admission must name them.
    // getChat: the Console asks for a compact first page; this phone always returns the paged history.
    // follow: the notification badge asks for a held stream; this phone answers once, so the Console falls back.
    const changeStream = input.operationId === 'activeChatsStream' ? ['changes', 'after', 'topics', 'follow']
      : input.operationId === 'getChat' ? ['compactHistory'] : [];
    const queryParams: readonly string[] = projectTransport ? ['deviceId', 'teamId'] : pipelineTransport || peerTransport ? ['deviceId']
      : [...route.queryParams, ...changeStream, ...(toolCall ? ['deviceId'] : [])];
    if (Object.keys(input.pathParams).some(key => !(route.params as readonly string[]).includes(key)) ||
        route.params.some(key => typeof input.pathParams[key] !== 'string' || !input.pathParams[key]) ||
        Object.keys(input.query).some(key => !queryParams.includes(key)) ||
        Object.values(input.query).some(value => typeof value !== 'string' || value.length > 512) ||
        projectTransport && Object.values(input.query).some(value => !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(value as string))) {
      // Name the refused selector (names only, never values) so a Console/runtime mismatch is diagnosable.
      const refused = [...Object.keys(input.pathParams).filter(key => !(route.params as readonly string[]).includes(key)),
        ...Object.keys(input.query).filter(key => !queryParams.includes(key))].filter(key => /^[A-Za-z][A-Za-z0-9_]{0,40}$/.test(key)).slice(0, 6);
      throw new Error('Invalid native runtime selectors' + (refused.length ? ': ' + refused.join(', ') : ''));
    }
    if (!projectTransport && ((!peerTransport && input.pathParams.employeeId && input.pathParams.employeeId !== sessions.employeeId) ||
        (input.query.employeeId && input.query.employeeId !== sessions.employeeId) ||
        (!pipelineTransport && !peerTransport && input.query.deviceId && input.query.deviceId !== sessions.deviceId) ||
        input.query.remoteAuthUserEmail !== undefined)) throw new Error('Foreign mobile runtime scope denied');
    if (projectTransport && input.query.remoteAuthUserEmail !== undefined) throw Error('Project caller identity is native-owned');
    // Canonical device chat reads resolve the employee from the native-owned store.
    // An omitted employee still requires this exact device and an owned session.
    if (input.operationId === 'getChat' && input.query.employeeId !== sessions.employeeId &&
        (input.query.employeeId !== undefined || input.query.deviceId !== sessions.deviceId || !input.pathParams.sessionId))
      throw new Error('The mobile chat owner is required');
    if (input.pathParams.sessionId) sessions.conversation(input.pathParams.sessionId);
    if (input.operationId === 'executeAgentTool') { if (!object(input.body)) throw new Error('Native tool request required'); }
    else if ('requestBodySchema' in route) options.validate({ ...(route.requestBodySchema as Schema), additionalProperties: false }, initSessionBody(input));
    else if (route.method !== 'GET') throw new Error('Generated input schema is unavailable');
    else if (input.body !== undefined) throw new Error('Unexpected native request body');
    if (object(input.body) && input.operationId !== 'executeAgentTool') {
      const body = input.body;
      const chatSettings = input.operationId === 'providerStreamPublic' && typeof body.sessionId === 'string' ? sessions.chatProviderSettings(body.sessionId) : undefined;
      const state = options.state();
      if ((body.employeeId !== undefined && body.employeeId !== sessions.employeeId) || (input.operationId !== 'updateAgentModelSelection' && body.model !== undefined && body.model !== (chatSettings?.chatModel ?? state.model)) ||
          (input.operationId !== 'updateAgentModelSelection' && body.provider !== undefined && body.provider !== (chatSettings?.chatProvider ?? state.provider ?? 'codex'))) throw new Error('Foreign mobile provider scope denied');
      if (typeof body.sessionId === 'string') sessions.conversation(body.sessionId);
      if (Array.isArray(body.attachments) && body.attachments.length && (input.operationId !== 'providerStreamPublic' || !options.chatAttachments))
        throw new Error('Attachments are not supported by this phone computer yet. Your message and attachments have not been sent.');
      if (body.forkSessionId !== undefined || body.context !== undefined || body.autoApproveTools === true)
        throw new Error('This mobile operation is not supported yet');
    }
  }
  // The Console retries chat creation with one clientRequestId (desktop chats-router.ts). The
  // field is not part of the generated body schema, so it is checked here and kept out of the
  // closed validation; a repeated id returns the chat it already created.
  const CLIENT_REQUEST_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const createdChats = new Map<string, string>();
  function initSessionBody(input: PrivateNativeRuntimeRequest) {
    if (input.operationId !== 'initSession' || !object(input.body) || !('clientRequestId' in input.body)) return input.body;
    const { clientRequestId, ...body } = input.body;
    if (typeof clientRequestId !== 'string' || !CLIENT_REQUEST_ID.test(clientRequestId)) throw new Error('Invalid chat request identifier');
    return body;
  }
  let stopEpoch = 0;
  async function prepareMessage(input: PrivateNativeRuntimeRequest) {
    const stop = stopEpoch;
    const body = input.body as Record<string, unknown>;
    const sessionId = body.sessionId;
    if (typeof sessionId !== 'string') throw new Error('Initialize this mobile chat first');
    sessions.conversation(sessionId);
    // The original RuntimeAPI sends both aliases; reject disagreement, not equality.
    if (body.query !== undefined && body.message !== undefined && body.query !== body.message) throw new Error('Message aliases disagree');
    const message = typeof body.query === 'string' ? body.query : typeof body.message === 'string' ? body.message : '';
    if (!message.trim() || message.length > 16000) throw new Error('Invalid mobile chat message');
    const clientMessageId = body.queuedMessageId;
    if (clientMessageId !== undefined && (typeof clientMessageId !== 'string' || !clientMessageId.trim() || clientMessageId.length > 256)) throw new Error('Invalid client message identifier');
    const assertCurrent = () => { if (invalidated) throw new Error('Native chat changed before the message was sent'); };
    const attachments = Array.isArray(body.attachments) && body.attachments.length
      ? await options.chatAttachments!.save(sessionId, sessions.employeeId, sessions.deviceId, body.attachments, assertCurrent)
      : undefined;
    assertCurrent();
    const duplicate = typeof clientMessageId === 'string' && sessions.hasAcceptedMessage(sessionId, clientMessageId, message, attachments);
    // Account Pool and shared-account defaults are authorized when the turn dispatches (streamPool),
    // which names the real failure. Re-reading every team computer's catalog here blocked sends
    // with "The selected model connection is unavailable" whenever discovery was slow.
    if (!duplicate && options.computer && !options.state().provider_connected && !sessions.chatProviderSettings(sessionId)?.chatEndpointId &&
        !options.computer.modelSettings().useModelProxy) {
      // The UI opens before account discovery. Join the startup check or
      // refresh a failed connection on explicit send, never on a timer.
      const settings = JSON.stringify(sessions.chatProviderSettings(sessionId));
      // A failed check never refuses the message: the turn dispatches on the selected account and
      // reports that provider's own error, so a stale or slow check cannot block a working account.
      await options.computer.providerStatus().catch(() => false);
      assertCurrent();
      if (stop !== stopEpoch || settings !== JSON.stringify(sessions.chatProviderSettings(sessionId)))
        throw Error('Chat changed before sending. Review your message and try again.');
    }
    if (!duplicate) sessions.assertCanRun(sessionId, message);
    return { sessionId, message, clientMessageId: clientMessageId as string | undefined, duplicate, attachments };
  }
  function getConversation(input: PrivateNativeRuntimeRequest) {
    const conversation = sessions.conversation(input.pathParams.sessionId);
    const query = input.query;
    const messageOffset = integer(query.messageOffset, 0, 0, 100000), messageLimit = integer(query.messageLimit, 100, 1, 500);
    const toolOffset = integer(query.toolExecutionOffset, 0, 0, 100000), toolLimit = integer(query.toolExecutionLimit, 100, 1, 500);
    const includeFullToolData = bool(query.includeFullToolData, false);
    const messages = conversation.messages, tools = conversation.toolExecutions;
    const messagePage = paginateFromNewest(messages, { offset: messageOffset, limit: messageLimit });
    const toolPage = paginateFromNewest(tools, { offset: toolOffset, limit: toolLimit });
    conversation.messages = bool(query.includeMessages, true) ? messagePage.items : [];
    conversation.toolExecutions = bool(query.includeToolExecutions, true) ? projectToolExecutionsForChat(toolPage.items, includeFullToolData) : [];
    Object.assign(conversation.sessionContext, {
      totalMessages: messages.length, loadedMessageCount: conversation.messages.length,
      hasOlderMessages: messagePage.hasOlder, nextMessageOffset: messageOffset + conversation.messages.length,
      totalToolCalls: tools.length, loadedToolExecutionCount: conversation.toolExecutions.length,
      hasOlderToolExecutions: toolPage.hasOlder, nextToolExecutionOffset: toolOffset + conversation.toolExecutions.length,
    });
    return conversation;
  }

  async function nativeSettingsOperation(input:PrivateNativeRuntimeRequest, localOnly = false):Promise<any> {
    switch(input.operationId) {
          case 'updateAgentCodexMemory': {
            if (!options.updateMemory) throw new Error('Native memory editing unavailable');
            await options.updateMemory(input.body as { name: string; text: string; expectedText: string });
            return ({ success: true });
          }
          case 'getAgentCodexMemories': return (options.memories ? await options.memories() : { status: 'unavailable', documents: [] });
          case 'getAgentModelCatalog': {
            const saved = options.modelSettings?.() ?? { useModelProxy: false, connectionId: null };
            const useModelProxy = bool(input.query.useModelProxy, saved.useModelProxy);
            const requestedConnection = input.query.connectionId;
            if (Array.isArray(requestedConnection)) throw new Error('One model connection required');
            const connectionId = useModelProxy ? requestedConnection ?? saved.connectionId : null;
            if (!options.models || !options.modelCatalog && (connectionId !== null || useModelProxy)) throw new Error('Account model catalog unavailable');
            const value = options.modelCatalog ? await options.modelCatalog(useModelProxy, connectionId, localOnly) : { models: await options.models(), accounts: [], proxyingEnabled: false };
            return ({ success: true, accounts: value.accounts, proxyingEnabled: value.proxyingEnabled,
              settings: { provider: options.state().provider ?? 'codex', model: options.state().model, ...saved },
              catalog: { defaultModel: options.state().model, models: value.models.map(model => ({ ...model, provider: ('provider' in model ? model.provider : undefined) ?? options.state().provider ?? 'codex' })) } });
          }
          case 'getAgentSkillOverview': return ({ success: true, employeeId: sessions.employeeId, skills: { text: options.settings?.().skillNotes ?? '', globalSkills: [] } });
          case 'updateAgentSkills': {
            if (!options.updateSkillNotes) throw new Error('Skills settings unavailable');
            await options.updateSkillNotes((input.body as { text: string }).text);
            return ({ success: true, employeeId: sessions.employeeId, skills: { text: options.settings?.().skillNotes ?? '' } });
          }
          case 'updateAgentApprovalSettings': {
            if (!options.updateApprovalSettings) throw new Error('Approval settings unavailable');
            await options.updateApprovalSettings(input.body as { enableAutopilotByDefault: boolean; riskInstructions: string });
            const settings = options.settings?.();
            return ({ success: true, settings: { enableAutopilotByDefault: settings?.enableAutopilotByDefault ?? false, riskInstructions: settings?.riskInstructions ?? '' } });
          }
          case 'updateAgentSystemPrompt': {
            const { systemPrompt } = input.body as { systemPrompt: string };
            if (!options.updateSystemPrompt) throw new Error('System prompt settings unavailable');
            await options.updateSystemPrompt(systemPrompt);
            return ({ success: true, systemPrompt: options.state().system_prompt ?? '' });
          }
          case 'updateAgentName': {
            if (!options.updateName) throw new Error('Agent name editing unavailable');
            const name = (input.body as { name: string }).name.trim();
            const voiceGender = (input.body as { voiceGender?: 'female' | 'male' }).voiceGender;
            await options.updateName(name,voiceGender);
            const actual = options.settings?.().voiceGender;
            if (options.state().assistant_name !== name || voiceGender !== undefined && actual !== voiceGender) throw Error('Saved name settings could not be verified');
            return ({ success: true, name: options.state().assistant_name, voiceGender: actual });
          }
          case 'updateAgentModelSelection': {
            const body = input.body as { provider: string; model: string; useModelProxy?: boolean; connectionId?: string | null };
            if (!options.updateModelSelection) throw new Error('Account model selection unavailable');
            await options.updateModelSelection(body.provider, body.model, { useModelProxy: body.useModelProxy, connectionId: body.connectionId });
            return ({ success: true });
          }

      default:throw Error('Native settings operation unavailable');
    }
  }
  async function nativeSettingsTool(args:Record<string,unknown>) {
    const schema=getToolSchema('p1_system')?.inputSchema;
    if(!schema)throw Error('System tool schema unavailable');
    options.validate(schema as Schema,args);
    if(['get_account_server','inspect_account_server','set_account_server','sign_in_account_server'].includes(String(args.action)))return mobileAccountServerController.run(args as any);
    if(args.action==='get_device_metadata')return {action:args.action,success:true,deviceId:sessions.deviceId,employeeId:sessions.employeeId,deviceName:options.state().assistant_name};
    if(args.employee_id!==sessions.employeeId)throw Error('Original native agent required');
    let operationId:string,body:Record<string,unknown>|undefined,query:Record<string,string>={};
    if(args.action==='model_proxy_read'||args.action==='model_proxy'){
      if(args.action==='model_proxy_read'&&args.model_action==='catalog'){
        operationId='getAgentModelCatalog';
        if(args.use_model_proxy!==undefined)query.useModelProxy=String(args.use_model_proxy);
        if(typeof args.connection_id==='string')query.connectionId=args.connection_id;
      }else if(args.action==='model_proxy'&&args.model_action==='select'){
        operationId='updateAgentModelSelection';
        body={provider:args.provider,model:args.model_id,useModelProxy:args.use_model_proxy,connectionId:args.connection_id};
      }else throw Error('This phone supports model catalog and selection; manage endpoint hosting on its original computer.');
    }else{
      const write=args.action==='update_agent_settings',section=args.section;
      const fields:Record<string,string[]>={overview:[],name:['name','voice_gender'],prompt:['system_prompt'],approvals:['enable_autopilot_by_default','risk_instructions'],skills:['text'],memories:['name','text','expected_text']};
      if(typeof section!=='string'||!fields[section]||Object.keys(args).some(key=>!['action','employee_id','section',...(write?fields[section]:section==='memories'?['memory_query','memory_path']:[])].includes(key)))throw Error('Invalid native settings fields');
      if(!write&&section==='memories'&&(args.memory_query!==undefined||args.memory_path!==undefined)){
        if(args.memory_query!==undefined&&args.memory_path!==undefined||!options.sharedMemories)throw Error('Shared memory read unavailable');
        const admission:PrivateNativeRuntimeRequest={version:1,operationId:'getAgentCodexMemories',pathParams:{employeeId:sessions.employeeId},query:{}};
        admit(admission);
        const result=await options.sharedMemories({...(args.memory_query===undefined?{}:{memory_query:args.memory_query as string}),...(args.memory_path===undefined?{}:{memory_path:args.memory_path as string})});
        admit(admission);
        return {action:args.action,success:true,employeeId:sessions.employeeId,...result as Record<string,unknown>};
      }
      if(write&&section==='overview')throw Error('Agent overview is read-only');
      if(!write){
        if(section==='overview'){
          const input:PrivateNativeRuntimeRequest={version:1,operationId:'getAgent',pathParams:{employeeId:sessions.employeeId},query:{}};
          admit(input);
          if (__DEV__) {
            const source = NativeModules.SourceCode?.scriptURL ?? NativeModules.SourceCode?.getConstants?.()?.scriptURL;
            try {
              const url = new URL(source);
              console.info('[AgentSettingsSource]', { revision: 'overview-local-provider-2', bundle: url.origin + url.pathname,
                platform: url.searchParams.get('platform'), dev: url.searchParams.get('dev') });
            } catch { /* An embedded bundle may not expose a development URL. */ }
          }
          return {action:args.action,success:true,employeeId:sessions.employeeId,agent:agent()};
        }
        if(section==='name')return {action:args.action,success:true,employeeId:sessions.employeeId,name:options.state().assistant_name,voiceGender:options.settings?.().voiceGender};
        if(section==='prompt')return {action:args.action,success:true,employeeId:sessions.employeeId,systemPrompt:options.state().system_prompt??''};
        if(section==='approvals')return {action:args.action,success:true,employeeId:sessions.employeeId,settings:{enableAutopilotByDefault:options.settings?.().enableAutopilotByDefault??false,riskInstructions:options.settings?.().riskInstructions??''}};
      }
      operationId=section==='name'?'updateAgentName':section==='prompt'?'updateAgentSystemPrompt':section==='approvals'?'updateAgentApprovalSettings':section==='skills'?(write?'updateAgentSkills':'getAgentSkillOverview'):(write?'updateAgentCodexMemory':'getAgentCodexMemories');
      if(write)body=section==='name'?{name:args.name,...(args.voice_gender===undefined?{}:{voiceGender:args.voice_gender})}:section==='prompt'?{systemPrompt:args.system_prompt}:section==='approvals'?{enableAutopilotByDefault:args.enable_autopilot_by_default,riskInstructions:args.risk_instructions}:section==='skills'?{text:args.text}:{name:args.name,text:args.text,expectedText:args.expected_text};
    }
    const input={version:1,operationId,pathParams:{employeeId:sessions.employeeId},query,...(body?{body}: {})} as PrivateNativeRuntimeRequest;
    if(body)input.body=Object.fromEntries(Object.entries(body).filter(([,value])=>value!==undefined));
    admit(input);
    const result=await nativeSettingsOperation(input, operationId === 'getAgentModelCatalog' && args.local_only === true);
    admit(input);
    if(args.model_action==='catalog')return {action:args.action,catalog_result:result};
    if(args.model_action==='select')return {action:args.action,...result};
    if(args.action==='update_agent_settings'&&['skills','memories'].includes(String(args.section))){
      const read={...input,operationId:args.section==='skills'?'getAgentSkillOverview':'getAgentCodexMemories',body:undefined};
      admit(read);
      return {action:args.action,success:true,employeeId:sessions.employeeId,...await nativeSettingsOperation(read)};
    }
    return {action:args.action,success:true,employeeId:sessions.employeeId,...result};
  }

  return {
    version: 1, kind: 'mobile',
    async getConnectionState() {
      const state = options.state();
      const generation = options.voiceGeneration?.() ?? 0;
      if (!invalidated && state.configured && state.provider === 'codex') {
        if (!voiceCheck || voiceCheck.generation !== generation || (!voiceCheck.pending && Date.now() - voiceCheck.checkedAt >= 30000)) {
          const check: NonNullable<typeof voiceCheck> = { generation, available: voiceCheck?.generation === generation && voiceCheck.available, pending: true, checkedAt: Date.now() };
          voiceCheck = check;
          // Voice discovery cannot hold local chat readiness behind an account RPC.
          void Promise.resolve().then(() => options.voiceAvailable?.()).then(available => {
            if (!invalidated && voiceCheck === check && (options.voiceGeneration?.() ?? 0) === generation) check.available = available === true;
          }).catch(() => { check.available = false; }).finally(() => { check.pending = false; check.checkedAt = Date.now(); });
        }
      } else {
        voiceCheck = undefined;
      }
      return { version: 1, state: invalidated ? 'disconnected' : state.configured ? 'ready' : 'setup', deviceId: sessions.deviceId, voiceAvailable: !invalidated && voiceCheck?.generation === generation && voiceCheck.available === true };
    },
    onInvalidated(listener) { invalidationListeners.add(listener); return () => { invalidationListeners.delete(listener); }; },
    invalidate() {
      if (invalidated) return;
      invalidated = true;
      for (const close of [...openStreams]) close();
      for (const item of sessions.activeSummaries()) sessions.stop(item.sessionId!);
      for (const listener of invalidationListeners) listener();
      invalidationListeners.clear();
    },
    async request(input) {
      try {
        admit(input);
        if (input.operationId === 'approveToolPublic' || input.operationId === 'rejectToolPublic') {
          const body = input.body as Record<string, unknown>;
          if (typeof body.targetSessionId !== 'string' || body.employeeId !== sessions.employeeId || body.manualActionId !== undefined) throw new Error('Invalid mobile approval scope');
          const pending = sessions.conversation(body.targetSessionId).pausedAction;
          if (pending?.id === input.pathParams.toolExecutionId && pending.userInputRequest) {
            if (input.operationId === 'approveToolPublic' && !object(body.userInputAnswers)) throw new Error('Answer the pending questions');
            await sessions.decideUserInput(body.targetSessionId, input.pathParams.toolExecutionId,
              input.operationId === 'approveToolPublic' ? body.userInputAnswers as import('@aglit-ai/types').NativeUserInputAnswers : null);
          } else {
            if (body.userInputAnswers !== undefined) throw new Error('No matching user input request');
            sessions.decideToolApproval(body.targetSessionId, input.pathParams.toolExecutionId, input.operationId === 'approveToolPublic');
          }
          return response(200, { success: true });
        }
        if (input.operationId === 'providerStreamPublic') {
          const turn = await prepareMessage(input);
          if (!turn.duplicate) {
            // JSON acknowledgement follows the durable user receipt. Provider work
            // continues through canonical session/global streams after this returns.
            await new Promise<void>((resolve, reject) => {
              void sessions.run(turn.sessionId, turn.message, turn.clientMessageId, resolve, turn.attachments).catch(reject);
            });
          }
          return response(200, { success: true, sessionId: turn.sessionId, messageAcceptanceVersion: 1 });
        }
        if (streams.has(input.operationId)) return response(405, { error: 'Use openStream for this operation' });
        switch (input.operationId) {
          case 'updateVoiceMode':
            await sessions.setVoiceMode(input.pathParams.sessionId, (input.body as {voiceMode: boolean}).voiceMode);
            return response(200, { success: true });
          case 'executeAgentTool': {
            const body = input.body as Record<string, unknown>, params = body.params, context = body.context, meta = body._meta;
            const closed = (value: unknown, keys: string[]) => object(value) && Object.keys(value).every(key => keys.includes(key));
            if (!closed(body, ['jsonrpc', 'id', 'method', 'params', 'context', '_meta']) || body.jsonrpc !== '2.0' || body.method !== 'tools/call' || typeof body.id !== 'string' || body.id.length > 256)
              throw new Error('Invalid native tool envelope');
            if (!closed(params, ['name', 'arguments'])) throw new Error('Invalid native tool parameter fields');
            if (!['p1_task', 'p1_todo', 'p1_system', 'p1_employee', 'p1_file', 'p1_pipeline', 'p1_chat'].includes(String((params as Record<string, unknown>).name))) {
              const knownNames = ['p1_terminal', 'p1_file', 'p1_desktop', 'p1_browser', 'p1_browser_use', 'p1_computer_use', 'p1_livestream'];
              const name = (params as Record<string, unknown>).name;
              throw new Error('Unsupported native tool name: ' + (typeof name === 'string' && (knownNames.includes(name) || /^(?:aglit[._])?p1_[a-z_]{1,48}$/.test(name)) ? name : typeof name));
            }
            const peerDeviceId = input.query.deviceId;
            if ((params as Record<string, unknown>).name !== 'p1_pipeline' && typeof peerDeviceId === 'string' && peerDeviceId !== sessions.deviceId) {
              if (!closed(context, ['sessionId', 'employeeId', 'userHidden'])) throw new Error('Invalid native tool context');
              if (!closed(meta, ['sessionId', 'conversationSessionId', 'stream', 'source', 'persistExecution'])) throw new Error('Invalid native tool metadata');
              if (!options.employeeTool || !isPipelineDeviceId(peerDeviceId)) throw Error('Select a verified computer for this employee.');
              const controller = new AbortController(), cancel = () => controller.abort();
              invalidationListeners.add(cancel);
              try {
                // Forwarded unchanged; the destination applies its own employee identity and approvals.
                const reply = await options.employeeTool.executePipeline(peerDeviceId, body, controller.signal);
                admit(input);
                if (reply.jsonrpc !== '2.0' || reply.id !== body.id) throw Error('Employee tool response could not be confirmed.');
                return response(200, reply);
              } finally {
                invalidationListeners.delete(cancel);
              }
            }
            if (!closed(context, ['sessionId', 'employeeId', 'userHidden'])) throw new Error('Invalid native tool context');
            if ((context as Record<string, unknown>).employeeId !== sessions.employeeId) throw new Error('Native tool agent selectors disagree');
            if (!closed(meta, ['sessionId', 'conversationSessionId', 'stream', 'source', 'persistExecution'])) throw new Error('Invalid native tool metadata');
            for (const selector of [(context as Record<string, unknown>).sessionId, (meta as Record<string, unknown>).sessionId, (meta as Record<string, unknown>).conversationSessionId]) {
              if (selector !== undefined && selector !== 'hidden') { if (typeof selector !== 'string') throw new Error('Invalid task session'); sessions.conversation(selector); }
            }
            const args = (params as Record<string, unknown>).arguments;
            if (!object(args)) throw new Error('Task arguments required');
            const values = { ...args };
            if (values.x_aglit_ai_tool_reason !== undefined && typeof values.x_aglit_ai_tool_reason !== 'string' || values.x_aglit_ai_risk_score !== undefined && (typeof values.x_aglit_ai_risk_score !== 'number' || !Number.isInteger(values.x_aglit_ai_risk_score) || values.x_aglit_ai_risk_score < 0 || values.x_aglit_ai_risk_score > 100) || values.__userInitiated !== undefined && typeof values.__userInitiated !== 'boolean') throw new Error('Invalid task metadata');
            delete values.x_aglit_ai_tool_reason; delete values.x_aglit_ai_risk_score; delete values.__userInitiated;
            const name = (params as Record<string, unknown>).name;
            if (name === 'p1_chat') {
              if (values.action !== 'set_provider_settings' || values.employee_id !== sessions.employeeId ||
                  typeof values.session_id !== 'string' || !closed(values, ['action', 'employee_id', 'session_id', 'provider_settings']))
                throw Error('Unsupported native chat settings request');
              const sessionId = values.session_id;
              for (const selector of [(context as Record<string, unknown>).sessionId, (meta as Record<string, unknown>).sessionId, (meta as Record<string, unknown>).conversationSessionId]) {
                if (selector !== undefined && selector !== 'hidden' && selector !== sessionId) throw Error('Chat session selectors disagree');
              }
              sessions.conversation(sessionId);
              const settings = values.provider_settings;
              if (!object(settings) || !closed(settings, ['chatProvider', 'chatModel', 'chatEndpointId', 'useModelProxy', 'reasoningEffort']) ||
                  typeof settings.chatModel !== 'string' || typeof settings.chatEndpointId !== 'string') throw Error('Invalid native chat settings');
              const effort = typeof settings.reasoningEffort === 'string' ? normalizeProviderReasoningEffort(settings.reasoningEffort) : null;
              if (settings.reasoningEffort !== undefined && !effort) throw Error('Invalid reasoning effort');
              const next: ProviderModelSettings = effort ? { reasoningEffort: effort } : {};
              if (settings.chatModel) {
                const { engine: selection, poolProvider } = readMobileChatModelSelection({ provider: settings.chatProvider, model: settings.chatModel,
                  useModelProxy: settings.useModelProxy, connectionId: settings.useModelProxy === true ? settings.chatEndpointId || null : null });
                if (!options.modelCatalog || (!selection.useModelProxy && !readMobileLocalAccountId(selection.provider, settings.chatEndpointId))) throw Error('Choose an available account for this chat');
                // Pool and shared accounts are discovered live from other computers and are checked
                // again when the turn dispatches; a slow discovery must not reject the selection.
                const catalog = await options.modelCatalog(selection.useModelProxy, settings.chatEndpointId)
                  .catch(error => { if (selection.useModelProxy) return { accounts: [] }; throw error; });
                if (!selection.useModelProxy && !catalog.accounts.some(account => account.available && account.id === settings.chatEndpointId &&
                    account.models.some(model => model.provider === (poolProvider ?? selection.provider) && model.id === selection.model)))
                  throw Error('Selected account model unavailable');
                Object.assign(next, { chatProvider: poolProvider ?? selection.provider, chatModel: selection.model,
                  useModelProxy: selection.useModelProxy, chatEndpointId: settings.chatEndpointId });
              } else if (settings.chatProvider !== undefined || settings.chatEndpointId || settings.useModelProxy !== undefined) {
                throw Error('An account override requires a model');
              }
              await sessions.setChatProviderSettings(sessionId, next, () => admit(input));
              const data = { success: true, sessionId, providerSettings: sessions.chatProviderSettings(sessionId) };
              return response(200, { jsonrpc: '2.0', id: body.id, result: { content: [{ type: 'text', text: JSON.stringify(data) }], _meta: { result: data } } });
            }
            const selectors = [(context as Record<string, unknown>).sessionId, (meta as Record<string, unknown>).sessionId, (meta as Record<string, unknown>).conversationSessionId, ...(name === 'p1_system' && values.action === 'stop_session' ? [values.sessionId] : [])].filter(value => value !== undefined && value !== 'hidden');
            if (new Set(selectors).size > 1) throw new Error('Tool session selectors disagree');
            const settingsControl=name==='p1_system'&&['get_account_server','inspect_account_server','set_account_server','sign_in_account_server','get_device_metadata','get_agent_settings','update_agent_settings','model_proxy_read','model_proxy'].includes(String(values.action));
            const projectPreferences = name === 'p1_system' && ['get_team_projects','initialize_project','rename_project','remove_project','read_project_wiki'].includes(String(values.action));
            const projectRead = name === 'p1_file' && values.action === 'browse';
            const projectSchemaRead = name === 'p1_system' && values.action === 'view_action_input_schema';
            const employeeDirectory = name === 'p1_employee' && values.action === 'list';
            if (name === 'p1_pipeline') {
              const deviceId = input.query.deviceId;
              const schema = getToolSchema('p1_pipeline')?.inputSchema;
              if (!options.employeeTool || !isPipelineDeviceId(deviceId) || deviceId === sessions.deviceId || !schema || selectors.length)
                throw Error('Select a verified computer to manage pipelines.');
              const pipelineMeta = meta as Record<string, unknown>;
              if (pipelineMeta.source !== 'user' || pipelineMeta.persistExecution !== false || pipelineMeta.stream !== false || args.__userInitiated !== true)
                throw Error('Pipeline control requires an explicit user request.');
              options.validate(schema as Schema, values);
              const controller = new AbortController(), cancel = () => controller.abort();
              invalidationListeners.add(cancel);
              try {
                const reply = await options.employeeTool.executePipeline(deviceId, {
                  jsonrpc: '2.0', id: body.id, method: 'tools/call',
                  params: { name, arguments: { ...values, x_aglit_ai_tool_reason: 'Operate employee pipeline',
                    x_aglit_ai_risk_score: args.x_aglit_ai_risk_score, __userInitiated: true } },
                  context: { userHidden: true },
                  _meta: { stream: false, source: 'user', persistExecution: false },
                }, controller.signal);
                admit(input);
                if (reply.jsonrpc !== '2.0' || reply.id !== body.id) throw Error('Pipeline tool response could not be confirmed.');
                return response(200, reply);
              } finally {
                invalidationListeners.delete(cancel);
              }
            }
            if (!employeeDirectory && !projectPreferences && !settingsControl && !projectRead && !projectSchemaRead &&
                name !== 'p1_task' && (selectors.length === 0 || typeof selectors[0] !== 'string')) throw new Error('Todo chat session required');
            if (name === 'p1_task' && !options.tasks) throw new Error('Native task tools unavailable');
            let data;
            if (name === 'p1_file') {
              if (!projectRead || !options.computer || Object.keys(values).some(key => !['action', 'path'].includes(key))) throw Error('Unsupported native file action');
              const schema = getToolSchema('p1_file')?.inputSchema;
              if (!schema) throw Error('File tool schema unavailable');
              options.validate(schema as Schema, values);
              data = await browseNativeProjectDirectory(options.computer, values.path as string | undefined);
            } else if (name === 'p1_system') {
              if (projectPreferences) {
                const schema = getToolSchema('p1_system')?.inputSchema;
                if (!schema || !options.computer) throw Error('Native projects unavailable');
                options.validate(schema as Schema, values);
                if (values.employee_id !== sessions.employeeId) throw Error('Foreign project employee denied');
                let incomplete = false;
                let folders = await options.computer.projectDirectories(values.team_id as string | undefined, false,
                  values.action === 'get_team_projects' ? () => { incomplete = true; } : undefined);
                if (values.action === 'read_project_wiki') {
                  const wikiMeta = meta as Record<string, unknown>;
                  if (selectors.length || wikiMeta.source !== 'user' || wikiMeta.persistExecution !== false || args.__userInitiated !== true) {
                    throw Error('Opening the project wiki requires an explicit user request');
                  }
                  const sync = options.employeeTool?.projectSync;
                  if (!sync || !options.accountNamespace) throw Error('Link this computer to the native account first');
                  const assertProjectOwner = await sync.acquireOwner(options.accountNamespace);
                  admit(input); assertProjectOwner();
                  const target = folders.find(folder => folder.enabled && (values.project_id !== undefined
                    ? folder.id === values.project_id && (values.path === undefined || folder.path === values.path)
                    : folder.path === values.path));
                  if (!target) throw Error('Choose an exact registered project in this team');
                  const controller = new AbortController();
                  const cancel = () => controller.abort();
                  invalidationListeners.add(cancel);
                  try {
                    data = await sync.readWiki(target.id, values.team_id as string | undefined, values.page as string | undefined, controller.signal);
                    admit(input); assertProjectOwner();
                    if (controller.signal.aborted) throw Error('Project request cancelled');
                  } finally {
                    invalidationListeners.delete(cancel);
                  }
                } else if(values.action==='remove_project'){
                  const sync=options.employeeTool?.projectSync;
                  if(!sync||!options.accountNamespace)throw Error('Link this computer to the native account first');
                  const assertProjectOwner=await sync.acquireOwner(options.accountNamespace);admit(input);assertProjectOwner();
                  const matchesTarget = (folder: {id:string;path:string}) => values.project_id!==undefined ? folder.id===values.project_id : folder.path===values.path;
                  const target=folders.find(matchesTarget) ?? (await options.computer.projectDirectories(values.team_id as string | undefined, true)).find(matchesTarget);
                  admit(input);assertProjectOwner();
                  if(!target||values.path!==undefined&&values.path!==target.path)throw Error('Choose an exact registered project in this team');
                  const controller=new AbortController(),cancel=()=>controller.abort();invalidationListeners.add(cancel);
                  try{
                    const execution={...(typeof args.x_aglit_ai_tool_reason==='string'?{toolReason:args.x_aglit_ai_tool_reason}:{}),...(typeof args.x_aglit_ai_risk_score==='number'?{riskScore:args.x_aglit_ai_risk_score}:{})};
                    const removed=await sync.remove(target.id,execution,controller.signal,values.team_id as string|undefined);
                    admit(input);assertProjectOwner();if(controller.signal.aborted)throw Error('Project operation stopped');
                    folders=folders.filter(folder=>folder.id!==removed.id);options.projectsChanged?.();
                    const projects=folders.filter(folder=>folder.enabled).map(folder=>folder.path);
                    data={action:values.action,success:true,project_id:removed.id,project_name:removed.name,sync_enabled:false,selected:projects[0]??null,projects,team_projects:folders};
                  }finally{invalidationListeners.delete(cancel);}
                } else if (values.action === 'initialize_project' || values.action === 'rename_project') {
                  const sync = options.employeeTool?.projectSync;
                  if (!sync) throw Error('Sign in to synchronize projects');
                  if (!options.accountNamespace) throw Error('Link this computer to the native account first');
                  const assertProjectOwner = await sync.acquireOwner(options.accountNamespace);
                  admit(input); assertProjectOwner();
                  const chosen = values.path === undefined ? undefined : await browseNativeProjectDirectory(options.computer, values.path as string).catch(error => {
                    // A new immediate child of the drive is a name request, never a native root selector.
                    const path = values.path;
                    if (values.action === 'initialize_project' && typeof path === 'string' && path.startsWith(MOBILE_PROJECT_DRIVE + '/') &&
                        path.length <= MOBILE_PROJECT_DRIVE.length + 101 && !path.slice(MOBILE_PROJECT_DRIVE.length + 1).includes('/')) return {path};
                    throw error;
                  });
                  const existing = chosen && folders.find(folder => folder.path === chosen.path);
                  const pending = chosen && (await options.computer.pendingProjects()).find(project => project.path === chosen.path);
                  assertProjectOwner(); admit(input);
                  if (pending && (values.action === 'rename_project' || values.name !== undefined && values.name !== pending.name)) throw Error('Rename the copied folder in Files or Terminal before registering it');
                  if (values.action === 'rename_project' && !existing) throw Error('Choose a shared project before renaming it');
                  const requestedName = values.name ?? (chosen ? chosen.path.slice(chosen.path.lastIndexOf('/') + 1) : undefined);
                  if (typeof requestedName !== 'string' || !requestedName || requestedName.length > 100 || requestedName !== requestedName.normalize('NFC').trim() ||
                      /^[.]/.test(requestedName) || /[<>:\"/\\|?*\u0000-\u001f]/.test(requestedName) || /[. ]$/.test(requestedName) ||
                      /^(folder-sync|con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(requestedName)) throw Error('Use a portable project folder name');
                  const copy = values.action === 'initialize_project' && chosen && !existing && !chosen.path.startsWith(MOBILE_PROJECT_DRIVE + '/')
                    ? await options.computer.prepareProjectImport(chosen.path) : undefined;
                  const controller = new AbortController();
                  const cancel = () => controller.abort(); invalidationListeners.add(cancel);
                  try {
                    const execution = { ...(typeof args.x_aglit_ai_tool_reason === 'string' ? {toolReason:args.x_aglit_ai_tool_reason} : {}),
                      ...(typeof args.x_aglit_ai_risk_score === 'number' ? {riskScore:args.x_aglit_ai_risk_score} : {}) };
                    const folder = values.action === 'rename_project'
                      ? await sync.rename(existing!.id, requestedName, execution, controller.signal, values.team_id as string | undefined)
                      : await sync.initialize(requestedName, execution, controller.signal, values.team_id as string | undefined);
                    const current = () => { admit(input); assertProjectOwner(); if (controller.signal.aborted) throw Error('Project operation stopped'); };
                    current();
                    if (!folder.account_group_id || !folder.enabled) throw Error('Project registration was not confirmed');
                    options.projectsChanged?.();
                    let local: {id:string;name:string;path:string;enabled:boolean} | undefined;
                    let localReady = false;
                    try {
                      // Registration is already authoritative. A slow phone copy
                      // must not turn its successful mutation into a creation error.
                      folders = await options.computer.projectDirectories(values.team_id as string | undefined);
                      current();
                      local = folders.find(project => project.id === folder.account_group_id && project.enabled && project.name === folder.name);
                      if (local) {
                        if (pending) await options.computer.promotePendingProject(pending.path, local.id, current);
                        else await copy?.(local.path, current);
                        current(); localReady = true;
                      }
                    } catch { current(); /* Retain original source files and report the unfinished local step. */ }
                    current(); options.projectsChanged?.();
                    if (localReady && local) {
                      data = {action:values.action,success:true,project_id:local.id,project_name:local.name,sync_enabled:true,
                        selected:local.path,projects:[...new Set([local.path,...folders.filter(project=>project.enabled).map(project=>project.path)])],team_projects:folders};
                    } else {
                      data = {action:values.action,success:true,project_id:folder.account_group_id,project_name:folder.name,sync_enabled:true,
                        sync_pending:true,selection_unavailable:true,selected:null,
                        ...(pending || copy ? {import_pending:true} : {}),
                        projects:[...new Set(folders.filter(project=>project.enabled).map(project=>project.path))],team_projects:folders};
                    }
                  } finally { invalidationListeners.delete(cancel); }
                } else {
                  data = {action:values.action,success:true,projects:folders.filter(folder => folder.enabled).map(folder => folder.path),team_projects:folders, ...(incomplete ? {sync_unavailable:true} : {})};
                }
              } else if (projectSchemaRead) {
                if (!options.computer || values.tool_name !== 'p1_file' || values.tool_action !== undefined && values.tool_action !== 'browse' ||
                    Object.keys(values).some(key => !['action', 'tool_name', 'tool_action'].includes(key))) throw Error('Unsupported native schema request');
                const schema = getToolSchema('p1_file');
                if (!schema) throw Error('File tool schema unavailable');
                data = { action: 'view_action_input_schema', success: true, toolName: 'p1_file', availableActions: ['browse'], inputSchema: schema.inputSchema, outputSchema: schema.outputSchema };
              } else if(settingsControl)data=await nativeSettingsTool(values);
              else if (values.action === 'get_ssh_access' && Object.keys(values).every(key => key === 'action')) data = describeMobileSshAccess();
              else if (values.action === 'set_chat_title' && Object.keys(values).every(key => ['action', 'title'].includes(key))) data = await sessions.setChatTitle(selectors[0] as string, values.title as string);
              else if (values.action === 'stop_session' && Object.keys(values).every(key => ['action', 'sessionId'].includes(key)) && (values.sessionId === undefined || values.sessionId === selectors[0])) { sessions.stop(selectors[0] as string); data = { action: 'stop_session', success: true }; }
              else throw new Error('Unsupported native system action');
            } else if (name === 'p1_employee') {
              if (!options.employeeTool) throw new Error('Employee communication unavailable');
              data = await options.employeeTool.execute(values);
            } else if (name === 'p1_todo') {
              const sessionId = selectors[0] as string;
              data = await sessions.todo(sessionId, values);
              if (values.action !== 'view') await options.tasks?.reconcileTodoReview(sessionId, values.action === 'add');
            } else data = await options.tasks!.execute(values, typeof selectors[0] === 'string' ? selectors[0] : undefined);
            if (projectPreferences || projectRead || projectSchemaRead) admit(input);
            return response(200, { jsonrpc: '2.0', id: body.id, result: { content: [{ type: 'text', text: JSON.stringify(data) }], _meta: { result: data } } });
          }
          case 'getAgentFolderSync': {
            if (!options.employeeTool?.projectSync) throw Error('Sign in to synchronize projects');
            if (!input.query.deviceId && input.pathParams.employeeId !== sessions.employeeId) throw Error('Original phone employee required');
            return response(200,await options.employeeTool.projectSync.list(input.pathParams.employeeId,input.query.deviceId as string | undefined,input.query.teamId as string | undefined));
          }
          case 'exchangeFolderSync': return response(410,{error:'File replication has been retired. Open the registered SMB project.'});
          case 'getSshAccess': return response(200, describeMobileSshAccess());
          case 'getOnDeviceComputer':
            if (!options.computer) throw new Error('Native computer unavailable');
            return response(200, options.computer.state());
          case 'getOnDeviceComputerDesktop':
            if (!options.computer) throw new Error('Native desktop unavailable');
            return response(200, options.computer.desktopState());
          case 'executeOnDeviceComputerTool': {
            // The website drives the phone's terminal, files and browser through
            // the agent's own executor: same schema, same approval policy.
            if (!options.computer) throw new Error('Native computer unavailable');
            const controller = new AbortController(), cancel = () => controller.abort();
            invalidationListeners.add(cancel);
            try {
              const result = await options.computer.executeTool(input.body as ExecuteOnDeviceComputerToolInput, controller.signal);
              admit(input);
              return response(200, result);
            } finally {
              invalidationListeners.delete(cancel);
            }
          }
          case 'listAgents': return response(200, { success: true, installedEmployeeId: sessions.employeeId, agents: [agent()] });
          case 'getAgent': return response(200, { success: true, agent: agent() });
          case 'updateAgentCodexMemory':
          case 'getAgentCodexMemories':
          case 'getAgentModelCatalog':
          case 'getAgentSkillOverview':
          case 'updateAgentSkills':
          case 'updateAgentApprovalSettings':
          case 'updateAgentSystemPrompt':
          case 'updateAgentName':
          case 'updateAgentModelSelection':
            return response(200,await nativeSettingsOperation(input));

          case 'getAgentChatConfig': return response(200, { success: true, employeeId: sessions.employeeId, chatConfig: { suggestedPrompts: [] } });
          case 'initSession': {
            const requestedDirectory = (input.body as { workingDirectory?: string }).workingDirectory;
            const workingDirectory = requestedDirectory === undefined ? undefined : options.computer
              ? (await browseNativeProjectDirectory(options.computer, requestedDirectory)).path
              : (() => { throw Error('Native project filesystem unavailable'); })();
            const requestId = (input.body as { clientRequestId?: string }).clientRequestId?.toLowerCase();
            const created = requestId ? createdChats.get(requestId) : undefined;
            let sessionId = created;
            if (sessionId) sessions.conversation(sessionId);
            else {
              sessionId = (await sessions.create(workingDirectory ? { workingDirectory } : undefined)).id;
              if (requestId) {
                createdChats.set(requestId, sessionId);
                if (createdChats.size > 64) createdChats.delete(createdChats.keys().next().value!);
              }
            }
            return response(200, { success: true, sessionId, employeeId: sessions.employeeId, provider: 'codex', model: options.state().model, agentVersion: 1 });
          }
          case 'getChat': return response(200, { success: true, conversation: getConversation(input) });
          case 'listChats': {
            bool(input.query.includeHidden, false);
            const all = sessions.summaries(), offset = integer(input.query.offset, 0, 0, 100000), limit = integer(input.query.limit, 20, 1, 100);
            return response(200, { success: true, summaries: all.slice(offset, offset + limit), totalCount: all.length, hasMore: offset + limit < all.length });
          }
          case 'stopChat': stopEpoch++; sessions.stop(input.pathParams.sessionId); return response(200, { success: true });
          default: return response(404, { error: 'Unavailable mobile operation' });
        }
      } catch (error) {
        options.report?.({ operationId: input.operationId, status: 400, error: error instanceof Error ? error.message : 'Mobile request failed' });
        return response(400, { error: error instanceof Error ? error.message : 'Mobile request failed' });
      }
    },
    async openStream(input, listener) {
      let turn: Awaited<ReturnType<typeof prepareMessage>> | undefined;
      let changesOnly = false;
      try {
        // Admission happens before any subscription or durable session mutation.
        // Expose an explicit rejection just like request(), so the composer can
        // restore the unsent draft rather than retry an uncertain delivery.
        admit(input);
        if (!streams.has(input.operationId)) throw new Error('Unavailable mobile stream');
        changesOnly = input.operationId === 'activeChatsStream' && bool(input.query.changes, false);
        turn = input.operationId === 'providerStreamPublic' ? await prepareMessage(input) : undefined;
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Mobile request failed';
        options.report?.({ operationId: input.operationId, status: 400, error: message });
        listener({ type: 'open', status: 400, headers: jsonHeaders });
        listener({ type: 'data', bytesBase64: nativeRuntimeBase64(JSON.stringify({ error: message })) });
        listener({ type: 'end' });
        return () => {};
      }
      const body = input.body as Record<string, unknown> | undefined;
      const sessionId = input.operationId === 'providerStreamPublic' ? body?.sessionId : input.pathParams.sessionId;
      let unsubscribe = () => {}, releaseTasks: (() => void) | undefined;
      const lifecycle = createSessionEventsSseLifecycle<unknown>({
        isConnectionClosed: () => invalidated,
        writeEvent: value => { listener({ type: 'data', bytesBase64: nativeRuntimeBase64(`data: ${JSON.stringify(value)}\n\n`) }); return true; },
        writeComment: () => true,
        cleanup: () => { unsubscribe(); releaseTasks?.(); openStreams.delete(close); },
        closeResponse: () => listener({ type: 'end' }),
        onWriteFailure: () => {}, onFailureLimit: () => {},
      });
      const close = () => lifecycle.disconnect();
      openStreams.add(close);
      try { listener({ type: 'open', status: 200, headers: streamHeaders }); } catch (error) { close(); throw error; }
      const send = (value: unknown) => lifecycle.writeEvent(value);
      if (changesOnly) {
        // Same contract as desktop device-changes-stream.ts: metadata-free notices; the
        // Console re-reads each surface through its normal request. The first frame
        // reconciles every topic this phone can announce.
        const requested = typeof input.query.topics === 'string' ? input.query.topics.split(',') : null;
        const topics = ['tasks'].filter(topic => !requested || requested.includes(topic));
        let revision = 0;
        const notice = (reconcile: boolean) => send({ type: 'changed', topics, reconcile, cursor: 'phone-' + (++revision),
          ...(reconcile ? { supportedTopics: topics } : {}) });
        // The client treats 90 s of silence as a dead link.
        const keepAlive = setInterval(() => {
          try { listener({ type: 'data', bytesBase64: nativeRuntimeBase64(': keep-alive\n\n') }); } catch { close(); }
        }, 30_000);
        unsubscribe = () => clearInterval(keepAlive);
        releaseTasks = topics.includes('tasks') ? options.tasks?.subscribe(() => notice(false)) : undefined;
        if (lifecycle.isDisconnected()) { unsubscribe(); releaseTasks?.(); return close; }
        notice(true);
        return close;
      }
      const tasksOnly = input.operationId === 'activeChatsStream' && bool(input.query.tasksOnly, false);
      if (input.operationId === 'activeChatsStream' && !tasksOnly && bool(input.query.todoAttention, false)) {
        try {
          const tickets = new Map(options.tasks?.openTaskChats().map(task => [task.sessionId, task.ticketId]));
          const candidates = sessions.summaries().filter(session => !session.awaitingUserMessage
            && (session.status === 'active' || tickets.has(session.id)));
          const openTodoChats = (await Promise.all(candidates.map(async session => {
            const { items } = await sessions.todo(session.id, { action: 'view', statusFilter: 'unresolved' });
            const openTodoCount = Array.isArray(items) ? items.filter(item => item.type !== 'message').length : 0;
            return openTodoCount ? {
              sessionId: session.id, employeeId: sessions.employeeId, taskName: session.title,
              ticketId: tickets.get(session.id), openTodoCount,
            } : null;
          }))).filter(Boolean);
          send({ type: 'sessions', sessions: sessions.activeSummaries(), openTodoChats, reviewChats: options.tasks?.reviewChats() ?? [] });
        } catch {
          send({ type: 'sessions', sessions: sessions.activeSummaries(), todoAttentionIncomplete: true });
        } finally {
          if (!lifecycle.isDisconnected()) {
            try { listener({ type: 'end' }); } finally { close(); }
          }
        }
        return close;
      }
      releaseTasks = tasksOnly ? options.tasks?.subscribe(() => send({ type: 'tasks_changed' })) : undefined;
      const forward = (event: import('./sessionStore').NativeSessionEvent) => {
        if (tasksOnly) return;
        if (input.operationId === 'activeChatsStream') {
          if (event.type === 'active_chats_changed') send({ type: 'sessions', sessions: sessions.activeSummaries() });
          else send({ type: 'session_event', sessionId: event.sessionId, employeeId: sessions.employeeId, event });
        } else if (event.sessionId === sessionId && event.type !== 'active_chats_changed') send(event);
      };
      if (typeof sessionId === 'string' && !turn) {
        const cursor = typeof input.query.eventCursor === 'string' ? input.query.eventCursor : undefined;
        send({ type: 'connected', sessionId, historyResetRequired: sessions.eventStream.replay(sessionId, cursor).resetRequired });
        const subscription = sessions.eventStream.subscribe(sessionId, forward as (event: Record<string, unknown>) => void, cursor);
        unsubscribe = subscription.unsubscribe;
      } else unsubscribe = sessions.subscribe(forward);
      if (lifecycle.isDisconnected()) { unsubscribe(); releaseTasks?.(); return close; }
      const finish = () => {
        if (lifecycle.isDisconnected()) return;
        try { listener({ type: 'end' }); } catch { /* A detached observer cannot fail the completed turn. */ } finally { close(); }
      };
      if (input.operationId === 'activeChatsStream') send(tasksOnly ? { type: 'tasks_changed' } : { type: 'sessions', sessions: sessions.activeSummaries() });
      if (turn) {
        if (turn.duplicate) { finish(); return close; }
        void sessions.run(turn.sessionId, turn.message, turn.clientMessageId, undefined, turn.attachments).then(finish, error => {
          // The store publishes the actual provider_error/session_stop receipt before ending.
          // Also record the failure text locally: provider_error is transient and a
          // Console that missed it shows nothing.
          options.report?.({ operationId: input.operationId, status: 500, error: error instanceof Error ? error.message.slice(0, 300) : 'Provider failed' });
          finish();
        });
      }
      return close;
    },
  };
}
