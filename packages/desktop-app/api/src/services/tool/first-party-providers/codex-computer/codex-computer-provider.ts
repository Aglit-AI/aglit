import { employeeStoragePath } from '@aglit-ai/runtime-api/node/identity/installed-employee-identity';
import { DesktopService } from '../../../core/desktop-automation-service';
import { readManagedSystemCredential } from '../system/tools/passwords-tool';
import { container, singleton } from 'tsyringe';
import { COMPUTER_APP_ICONS, COMPUTER_TOOL_ICONS, getToolSchema, DEFAULT_BROWSER_PROFILE_IDS, DEFAULT_DESKTOP_APP_PROFILE_IDS } from '@aglit-ai/types';
import type { FirstPartyToolProvider } from '../../first-party-tools-provider-service';
import { deriveProviderMetadata, type ProviderTool, type ToolExecutionContext } from '../../tool-provider-types';
import { EmployeeManagementService } from '../../../agent/employee-management-service';
import { BrowserProfileService } from '../../../profile/browser-profile-service';
import { DesktopAppProfileService } from '../../../profile/desktop-app-profile-service';
import { CodexComputerService } from '../../../core/codex-computer-service';
import { MobileComputerService } from '../../../core/mobile-computer-service';
import { CodexBrowserService } from '../../../core/browser/codex-browser-service';
import { getCodexNativeControlService, nativeControlContext } from '../../../provider/adapters/codex-native-control-mirror';
import { PathManager } from '../../../../utils/path-manager';
import * as path from 'path';
import { randomUUID } from 'crypto';
import { nativeTabId, nativeRecord } from '../../../core/browser/codex-browser-extension-service';
import type { CustomerGuestConsolePrincipal } from '../../../sdk/customer-guest-console-principal';
import {focusWindowsCodexChromeTab} from '../../../provider/adapters/windows-codex-chrome-focus';
import {resolveNativeWindowsApp} from '../../../core/window/windows-native-app';
import {ensureCustomerWindowsNativePublicAssets} from '../../../core/browser/customer-windows-native-public-assets';
import { SystemPromptService } from '../../../core/system-prompt/system-prompt-service';

const activeProviders = new Set<CodexComputerProvider>();
export async function disposeAllCodexComputerProviders(): Promise<void> {
  await Promise.all([...activeProviders].map(provider => provider.dispose()));
}

@singleton()
export class CodexComputerProvider implements FirstPartyToolProvider {
  name = 'codex-computer'; requiresAuth = false;
  private service = new CodexComputerService();
  private desktop?: DesktopService;
  private mobileService = new MobileComputerService(context => this.authorize('p1_codex_computer', context));
  private browserService = new CodexBrowserService();
  private systemPrompts = new SystemPromptService();
  private knownStreams = new Map<string, Set<string>>();
  private scopes = new Set<string>();
  private streams = new Map<string, { abort: AbortController; timer?: NodeJS.Timeout; streamId?: string;
    inFlight?: Promise<any>; removeAbort?: () => void }>();
  constructor() { activeProviders.add(this); }
  async dispose(): Promise<void> {
    this.systemPrompts.close();
    try {
      await Promise.all([...this.scopes].map(async key => {
        const [name, employeeId, sessionId] = key.split('/');
        await this.executeTool(name, { action: 'close' }, { employeeId, sessionId } as ToolExecutionContext);
      }));
    } finally { this.mobileService.dispose(); activeProviders.delete(this); }
  }
  getTools(): ProviderTool[] {
    return ['p1_codex_computer', 'p1_codex_browser'].flatMap(id => {
    const schema = getToolSchema(id as any);
    if (!schema) return [];
    return [{ id, name: id, displayName: schema.displayName,
      description: schema.description, categories: schema.categories,
      appIcon: id === 'p1_codex_browser' ? COMPUTER_APP_ICONS.chrome : process.platform === 'darwin'
        ? COMPUTER_APP_ICONS.apple : process.platform === 'win32' ? COMPUTER_APP_ICONS.windows : COMPUTER_TOOL_ICONS.desktop,
      ...deriveProviderMetadata(id), providerId: 'first-party', requiresAuth: false,
      inputSchema: schema.inputSchema as any, outputSchema: schema.outputSchema as any,
      isReadOnly: false, defaultTimeout: 45_000, maxTimeout: 45_000 }];
    });
  }

  private async authorize(name: string, context: ToolExecutionContext): Promise<void> {
    try {
      const agent = await container.resolve(EmployeeManagementService).getAgent(context.employeeId!);
      if (!agent) throw new Error('Authenticated native agent required.');
      const security = agent.securityConfig ?? (agent as any).security;
      const [browser, desktop] = await Promise.all([
        container.resolve(BrowserProfileService).getProfile(security?.browserProfileId ?? DEFAULT_BROWSER_PROFILE_IDS.NO_SANDBOX),
        name === 'p1_codex_computer' ? container.resolve(DesktopAppProfileService).getProfile(
          security?.desktopAppProfileId ?? DEFAULT_DESKTOP_APP_PROFILE_IDS.ALL_APPS_AND_DESKTOP) : Promise.resolve(null),
      ]);
      if (!browser || (browser.settings.securitySettings?.allowedOrigins?.length ?? 0) > 0 ||
        (browser.settings.networkAccessControls?.allowedDomains?.length ?? 0) > 0 ||
        browser.settings.networkAccessControls?.allowAllByDefault === false ||
        (name === 'p1_codex_computer' && (!desktop || !desktop.settings.securitySettings.allowedAppIds.includes('*')))) {
        throw new Error('Native code requires unrestricted control profiles.');
      }
    } catch (error) {
      if (context.employeeId && context.sessionId) {
        await Promise.allSettled([this.service.revoke(context.employeeId, context.sessionId),
          this.browserService.revoke(context.employeeId, context.sessionId)]);
      }
      throw error;
    }
  }
  async executeTool(name: string, args: Record<string, any>, context?: ToolExecutionContext) {
    try {
      if (!['p1_codex_computer', 'p1_codex_browser'].includes(name) || !context?.employeeId || !context.sessionId) {
        throw new Error('Native computer control requires a scoped registry execution.');
      }
      const allowed = args.action === 'execute' ? ['action', 'code', 'title', 'x_aglit_ai_tool_reason']
        : args.action === 'start_stream' ? ['action', 'target_variable', 'duration_seconds', 'x_aglit_ai_tool_reason']
        : args.action === 'capture' ? ['action', 'target_variable', 'x_aglit_ai_tool_reason']
        : args.action === 'focus' ? ['action', 'stream_id', 'x_aglit_ai_tool_reason']
        : args.action === 'respond_system_prompt' ? ['action', 'challenge_id', 'response', 'x_aglit_ai_tool_reason']
        : ['action', 'x_aglit_ai_tool_reason'];
      const approvalMetadata = ['x_aglit_ai_risk_score', 'x_aglit_ai_approval_request', 'x_aglit_ai_tool_approval_image'];
      if (name === 'p1_codex_computer' && ['execute', 'capture', 'close', 'stop_stream'].includes(args.action)) allowed.push('device_id');
      if (!['execute', 'capture', 'focus', 'start_stream', 'stop_stream', 'close', 'inspect_system_prompt', 'respond_system_prompt'].includes(args.action) ||
        (name !== 'p1_codex_computer' && ['inspect_system_prompt', 'respond_system_prompt'].includes(args.action)) ||
        Object.keys(args).some(key => !allowed.includes(key) && !approvalMetadata.includes(key)) ||
        (args.x_aglit_ai_risk_score !== undefined && (!Number.isInteger(args.x_aglit_ai_risk_score) ||
          args.x_aglit_ai_risk_score < 0 || args.x_aglit_ai_risk_score > 100))) {
        throw new Error('Invalid native computer input.');
      }
      if (args.action === 'execute' && (typeof args.code !== 'string' || !args.code.trim() ||
        args.code.length > 32000 || typeof args.title !== 'string' || !args.title.trim() || args.title.length > 160)) {
        throw new Error('Native execution requires bounded code and a title.');
      }
      if (args.device_id !== undefined) return await this.mobileService.execute(args, context);
      if (name === 'p1_codex_computer' && args.action === 'close') this.mobileService.closeSession(context.employeeId, context.sessionId);
      const service = name === 'p1_codex_browser' ? this.browserService : this.service;
      const key = `${name}/${context.employeeId}/${context.sessionId}`;
      const scoped = nativeControlContext({ employeeId: context.employeeId, sessionId: context.sessionId,
        sessionPath: employeeStoragePath(PathManager.getUserDataPath(), context.employeeId, 'sessions', context.sessionId) });
      const stop = async (expected?: { abort: AbortController }) => {
        if (expected && this.streams.get(key) !== expected) return;
        const stream = this.streams.get(key); this.streams.delete(key);
        if (stream) { stream.abort.abort(); if (stream.timer) clearTimeout(stream.timer);
          stream.removeAbort?.(); await stream.inFlight?.catch(() => {});
          if (stream.streamId) await getCodexNativeControlService().endRegistryStream(scoped, stream.streamId); }
      };
      // Cleanup remains possible after access is revoked. It grants no new UI action.
      if (args.action === 'close' || args.action === 'stop_stream') {
        if (name === 'p1_codex_computer' && args.action === 'close') {
          this.systemPrompts.close({ employeeId: context.employeeId, sessionId: context.sessionId });
        }
        await stop();
        if (args.action === 'close') {
          this.desktop?.closeSystemPrompts({ employeeId: context.employeeId, sessionId: context.sessionId });
          try { await service.close(context.employeeId, context.sessionId); }
          finally {
            for (const streamId of this.knownStreams.get(key) ?? []) {
              await getCodexNativeControlService().endRegistryStream(scoped, streamId);
            }
            this.knownStreams.delete(key);
            this.scopes.delete(key);
          }
        }
        return { content: [{ type: 'text' as const, text: 'Native control stopped.' }], structuredContent: { success: true } };
      }
      await this.authorize(name, context);
      if (args.action === 'inspect_system_prompt' || args.action === 'respond_system_prompt') {
        if (args.action === 'respond_system_prompt' &&
          (typeof args.challenge_id !== 'string' ||
           !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(args.challenge_id) ||
           !['allow_once', 'deny'].includes(args.response))) throw Error('Invalid system prompt response.');
        if (process.platform === 'darwin') {
          this.scopes.add(key);
          const desktop = this.desktop ??= container.resolve(DesktopService);
          const scope = { employeeId: context.employeeId, sessionId: context.sessionId };
          const authorize = () => this.authorize(name, context);
          const native = args.action === 'inspect_system_prompt'
            ? await desktop.inspectSystemPrompt(scope, authorize, context.abortSignal)
            : await desktop.respondSystemPrompt(scope, args.challenge_id, args.response, authorize,
                () => readManagedSystemCredential(null, context), context.abortSignal);
          const success = ['pending', 'no_prompt', 'responded'].includes(native.status);
          const result = { ...native, success, platform: 'mac',
            supported: !['unsupported_prompt', 'ambiguous_prompt', 'accessibility_unavailable', 'native_unavailable', 'native_busy'].includes(native.status),
            ...(!success ? { reason: native.status } : {}) };
          return { content: [{ type: 'text' as const, text: JSON.stringify(result) }], structuredContent: result,
            ...(native.screenshotPath ? { _meta: {
              screenshotPath: native.screenshotPath,
              imageAssetUri: native.screenshotPath,
              ...(native.prompt ? { appId: native.prompt.app_id, windowId: native.prompt.window_id } : {}),
            } } : {}),
          };
        }
        const result = await this.systemPrompts.execute(
          { employeeId: context.employeeId, sessionId: context.sessionId },
          args.action === 'inspect_system_prompt' ? { action: args.action } :
            { action: args.action, challenge_id: args.challenge_id, response: args.response },
          () => this.authorize(name, context), context.abortSignal);
        return { content: [{ type: 'text' as const, text: JSON.stringify(result) }], structuredContent: result };
      }
      if(process.platform==='win32'&&process.env.AGLIT_LOCAL_GUEST==='1'){
        const receipt=await ensureCustomerWindowsNativePublicAssets({employeeId:context.employeeId,sessionId:context.sessionId,signal:context.abortSignal});
        await service.reconcileCustomerWindowsNativeAssets(context.employeeId,context.sessionId,receipt,context.abortSignal);
        await this.authorize(name,context);
      }
      if (args.action === 'focus') {
        if (typeof args.stream_id !== 'string' || !args.stream_id.trim() || args.stream_id.length > 240) {
          throw new Error('Invalid native focus stream.');
        }
        const native=context.metadata?.nativeConsoleAuthority as CustomerGuestConsolePrincipal|undefined;
        const assertFocusOwner=process.platform==='darwin'&&process.env.AGLIT_LOCAL_GUEST==='1'&&context.source==='user'?async()=>{
          if(context.abortSignal?.aborted)throw Error('Native focus cancelled.');
          await this.authorize(name,context);
          if(!native||native.employeeId!==context.employeeId||!native.canReadSession(context.sessionId!,context.employeeId!))
            throw Error('Original native Console focus authority required.');
          await native.assertCurrent();
        }:undefined;
        await assertFocusOwner?.();
        const activateOriginalWindow=async(original:{id:number;pid:number},authorizeWindow:()=>Promise<void>)=>{
          this.scopes.add(`p1_codex_computer/${context.employeeId}/${context.sessionId}`);
          await authorizeWindow();context.abortSignal?.throwIfAborted();
          const initialized=await this.service.execute(context.employeeId!,context.sessionId!,
            'await cua.getState();','Initialize the native window management client',context.abortSignal);
          if(initialized.result.isError||nativeRecord(initialized.result._meta).nativeApprovalDenied!==undefined)
            throw Error('Native window activation client unavailable');
          await authorizeWindow();context.abortSignal?.throwIfAborted();
          const activated=await this.service.execute(context.employeeId!,context.sessionId!,`await (async()=>{
            if(cua.computer.target!=="windows")throw Error("Original Windows window client required");
            const inventory=await cua.computer.list_windows();
            const matches=inventory.filter(window=>window.id===${original.id});
            if(matches.length!==1)throw Error("Original native window is missing or ambiguous");
            const window=await cua.computer.get_window({id:matches[0].id,app:matches[0].app});
            if(window.id!==${original.id})throw Error("Original native window changed");
            await cua.computer.activate_window({window});
          })()`,'Activate only the original native window',context.abortSignal);
          if(activated.result.isError||nativeRecord(activated.result._meta).nativeApprovalDenied!==undefined)
            throw Error('Native window activation unavailable');
        };
        const focused = await getCodexNativeControlService().focusStream(scoped, args.stream_id, name === 'p1_codex_browser',
          process.platform==='win32'?target=>{
            this.scopes.add(key);
            const authorizeChrome=async()=>{
              await this.authorize('p1_codex_browser',context);
              await this.authorize('p1_codex_computer',context);
            };
            return focusWindowsCodexChromeTab(target,
              (code,title)=>service.execute(context.employeeId!,context.sessionId!,code,title,context.abortSignal),
              original=>activateOriginalWindow(original,authorizeChrome),authorizeChrome,context.abortSignal);
          }:undefined,assertFocusOwner,
          process.platform==='win32'?async target=>{
            const authorizeApp=()=>this.authorize('p1_codex_computer',context);
            await authorizeApp();context.abortSignal?.throwIfAborted();
            const before=await resolveNativeWindowsApp(Number(target.windowId),target.appId);
            if(!before)throw Object.assign(Error('Original native Windows app is unavailable.'),{code:'native_target_unavailable'});
            await activateOriginalWindow({id:before.windowId,pid:before.pid},authorizeApp);
            await authorizeApp();context.abortSignal?.throwIfAborted();
            const after=await resolveNativeWindowsApp(before.windowId,target.appId,true);
            context.abortSignal?.throwIfAborted();
            if(!after||after.pid!==before.pid||after.executablePath!==before.executablePath||after.appId!==before.appId)
              throw Error('Original native Windows app foreground could not be verified.');
          }:undefined);
        return { content: [{ type: 'text' as const, text: 'Focused the native stream target.' }],
          structuredContent: focused, _meta: { ...focused, action: 'focus' } };
      }
      this.scopes.add(key);
      const capture = async (code: string, title: string, signal?: AbortSignal, nativeFrameStream = false, receiptPrefix?: string) => {
        await this.authorize(name, context); // Revalidate background capture after profile changes.
        const started = performance.now();
        const { result, invocationId } = await service.execute(context.employeeId!, context.sessionId!, code, title, signal, Boolean(receiptPrefix), () => this.authorize(name, context));
        if (signal?.aborted) throw new Error('Native capture cancelled.');
        let capturedTabId: string | undefined;
        let capturedWindowName: string | undefined;
        if (receiptPrefix && !result.isError && Array.isArray(result.content)) {
          // Only this host-generated capture invocation can produce its nonce.
          // No receipt is accepted from arbitrary execute code or caller routing IDs.
          const receipts = result.content.filter((item: any) => item.type === 'text' &&
            typeof item.text === 'string' && item.text.startsWith(receiptPrefix));
          if (receipts.length !== 1) throw new Error('Native capture identity receipt missing or ambiguous.');
          const receipt = JSON.parse(String((receipts[0] as any).text).slice(receiptPrefix.length));
          capturedTabId = nativeTabId(receipt.tabId);
          if (typeof receipt.windowName === 'string' && receipt.windowName.length <= 500) capturedWindowName = receipt.windowName;
          if ((result._meta as any)?.['codex/toolSurface']?.kind === 'browserUse' &&
              !(result._meta as any)?.['aglit/windowsNativeCapture'] && !capturedTabId) {
            throw new Error('Native browser capture requires an exact tab identity.');
          }
          result.content = result.content.filter(item => !receipts.includes(item));
        }
        const evidence = await getCodexNativeControlService().projectRegistryResult({ ...scoped, invocationId, nativeFrameStream, capturedTabId, capturedWindowName },
          { type: 'mcp_tool_call', server: 'cua_repl', tool: 'js', id: context.id,
            status: result.isError ? 'failed' : 'completed', arguments: { code, title }, result });
        if (typeof evidence.streamId === 'string') {
          const streams = this.knownStreams.get(key) ?? new Set<string>();
          streams.add(evidence.streamId); this.knownStreams.set(key, streams);
        }
        // Screenshots in content remain original. Avoid a duplicate base64 image in metadata/audit.
        const meta = JSON.parse(JSON.stringify(result._meta ?? {}, (_key, value) =>
          typeof value === 'string' && value.startsWith('data:image/') ? undefined : value));
        return { ...result, _meta: { ...meta, ...evidence, nativeRoundTripMs: Math.round(performance.now() - started) },
          structuredContent: { ...(result.structuredContent as any), success: !result.isError, ...evidence } } as any;
      };
      if (args.action === 'execute') return await capture(args.code, args.title, context.abortSignal);
      if (typeof args.target_variable !== 'string' || !/^[a-zA-Z_$][a-zA-Z0-9_$]{0,79}$/.test(args.target_variable) ||
        (args.duration_seconds !== undefined && (!Number.isInteger(args.duration_seconds) || args.duration_seconds < 1 || args.duration_seconds > 120))) {
        throw new Error('Invalid native stream target or duration.');
      }
      if (args.action === 'start_stream') await stop();
      const stream = { abort: new AbortController(), streamId: undefined as string | undefined,
        timer: undefined as NodeJS.Timeout | undefined, inFlight: undefined as Promise<any> | undefined,
        removeAbort: undefined as (() => void) | undefined };
      const target = args.target_variable;
      const receiptPrefix = `aglit-native-capture:${randomUUID()}:`;
      const code = `{ const target = ${target}; let windowName = null; if (typeof target.screenshot === "function") { await nodeRepl.emitImage(await target.screenshot()); } else { const ax = await target.getAXState({emit:false, disableDiffing:true}); windowName = /^Window: "(.*)", App:/m.exec(ax)?.[1] ?? null; await target.getScreenshot(); } nodeRepl.write(${JSON.stringify(receiptPrefix)} + JSON.stringify({tabId: typeof target.id === "string" ? target.id : null, windowName})); }`;
      const first = await capture(code, 'Native target screenshot', context.abortSignal, args.action === 'start_stream', receiptPrefix);
      if (first.isError) return first;
      if (!first.structuredContent?.imageAssetUri) {
        // Retain the native image/error in the failed audit receipt. A blank or
        // unbound frame must not appear as a successful capture or live stream.
        const diagnostics = first._meta?.evidenceDiagnostics;
        return { ...first, isError: true,
          content: [...(first.content ?? []), { type: 'text' as const, text:
            Array.isArray(diagnostics) && diagnostics.length
              ? diagnostics.filter((value: unknown) => typeof value === 'string').join(' ')
              : 'Native capture did not produce a verified original frame.' }],
          structuredContent: { ...first.structuredContent, success: false },
          _meta: { ...first._meta, nativeCaptureUnverified: true } };
      }
      if (args.action === 'capture') return first;
      stream.streamId = first.structuredContent.streamId; this.streams.set(key, stream);
      const cancelStream = () => { void stop(stream).catch(() => {}); };
      context.abortSignal?.addEventListener('abort', cancelStream, { once: true });
      stream.removeAbort = () => context.abortSignal?.removeEventListener('abort', cancelStream);
      const expires = Date.now() + (args.duration_seconds ?? 30) * 1000;
      const tick = async () => {
        if (this.streams.get(key) !== stream) return;
        try {
          if (Date.now() >= expires) { await stop(stream); return; }
          const started = performance.now();
          stream.inFlight = capture(code, 'Native continuous screenshot', stream.abort.signal, true, receiptPrefix);
          const frame = await stream.inFlight;
          if (frame.isError || !frame.structuredContent?.imageAssetUri) { await stop(stream); return; }
          if (this.streams.get(key) !== stream) return;
          stream.timer = setTimeout(() => void tick(), Math.max(0, 500 - (performance.now() - started))); stream.timer.unref();
        } catch { await stop(stream).catch(() => {}); }
      };
      stream.timer = setTimeout(() => void tick(), 500); stream.timer.unref();
      return { ...first, structuredContent: { ...first.structuredContent,
        streamTransport: 'native-screenshot-frames', durationSeconds: args.duration_seconds ?? 30 } };
    } catch (error) {
      return { content: [{ type: 'text' as const, text: error instanceof Error ? error.message : 'Native computer control failed.' }], isError: true };
    }
  }
}
