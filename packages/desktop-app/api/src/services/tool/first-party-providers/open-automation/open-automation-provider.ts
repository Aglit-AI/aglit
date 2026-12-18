import { browserActionFields, browserActionMarker, prepareBrowserAction } from './browser-actions';
import { buildPresentationToolReason } from '../../tool-reason';
import { employeeStoragePath } from '@aglit-ai/runtime-api/node/identity/installed-employee-identity';
import { DesktopService } from '../../../core/desktop-automation-service';
import { resolveNativeWindowsApp } from '../../../core/window/windows-native-app';
import { readManagedSystemCredential, resolveCredentialReference } from '../system/tools/passwords-tool';
import { container, singleton } from 'tsyringe';
import { COMPUTER_APP_ICONS, COMPUTER_TOOL_ICONS, getToolSchema, parseNativeWindowId, DEFAULT_BROWSER_PROFILE_IDS, DEFAULT_DESKTOP_APP_PROFILE_IDS } from '@aglit-ai/types';
import type { FirstPartyToolProvider } from '../../first-party-tools-provider-service';
import { deriveProviderMetadata, type ProviderTool, type ToolExecutionContext } from '../../tool-provider-types';
import { EmployeeManagementService } from '../../../agent/employee-management-service';
import { BrowserProfileService } from '../../../profile/browser-profile-service';
import { DesktopAppProfileService } from '../../../profile/desktop-app-profile-service';
import { OpenComputerUseService } from '../../../core/open-computer-use-service';
import { MobileComputerService } from '../../../core/mobile-computer-service';
import { OpenBrowserUseService } from '../../../core/open-browser-use-service';
import { PausedToolService } from '../../../../runtime/desktop-approvals';
import { getCodexNativeControlService, nativeControlContext, recordOpenAutomationNativeCall } from '../../../provider/adapters/codex-native-control-mirror';
import { PathManager } from '../../../../utils/path-manager';
import * as path from 'path';
import { randomUUID, createHash } from 'crypto';
import { WindowRecordingService } from '../../../core/window/window-recording-service';
import { nativeTabId, nativeRecord } from '../../../core/browser/codex-browser-extension-service';
import type { CustomerGuestConsolePrincipal } from '../../../sdk/customer-guest-console-principal';
import { SystemPromptService } from '../../../core/system-prompt/system-prompt-service';
import { emitEventToSession } from '../../../chat/chat-orchestrator-service';

const credentialIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Hosts a saved website credential may be filled on: the site it was saved
 * for, exactly. Service aliases map to their sign-in host. A name
 * that is not a host (an app or device service) has no browser page. */
function credentialSiteHosts(website: string): string[] {
  if (website === 'google') return ['accounts.google.com'];
  if (website === 'github' || website === 'vercel') return [website + '.com'];
  return /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+(?::\d{1,5})?$/.test(website) ? [website] : [];
}

function credentialFillResult(status: string) {
  const result = { success: status === 'filled', status };
  return { content: [{ type: 'text' as const, text: JSON.stringify(result) }],
    structuredContent: result, isError: false };
}

const activeProviders = new Set<OpenAutomationProvider>();
export function recentNativeBrowserTabCount(employeeId: string, sessionId: string): number | undefined {
  for (const provider of activeProviders) {
    const count = provider.recentBrowserTabCount(employeeId, sessionId);
    if (count !== undefined) return count;
  }
}
export async function disposeAllOpenAutomationProviders(): Promise<void> {
  await Promise.all([...activeProviders].map(provider => provider.dispose()));
}

@singleton()
export class OpenAutomationProvider implements FirstPartyToolProvider {
  name = 'open-automation'; requiresAuth = false;
  private service = new OpenComputerUseService({ onNativeCall: recordOpenAutomationNativeCall,
    captureWindowPreview: async (target, processId, assertCurrent) => {
      if (!['darwin', 'win32'].includes(process.platform)) return;
      const desktop = this.desktop ??= container.resolve(DesktopService);
      const recording = container.resolve(WindowRecordingService);
      // Match the window the native action observed within the same process.
      // Ambiguous titles cannot bind a window ID. Never use foreground order.
      const matchingWindows = async () => {
        // The app runtime can lack Screen Recording while its signed capture
        // helper has it. Read window titles from the same owner as the capture.
        const windows = process.platform === 'darwin'
          ? (await recording.listMacCaptureWindows()).flatMap(window =>
              window.bounds && window.appBundleId ? [{
                id: window.windowNumber,
                appId: window.appBundleId,
                ownerName: window.appName || window.appBundleId,
                ownerProcessId: window.appPid,
                title: window.title ?? '',
                bounds: window.bounds,
              }] : [])
          : await desktop.getWindows();
        return windows.filter(window =>
          window.ownerProcessId === processId && window.title === target.windowName &&
          window.title.toLowerCase() !== 'aglit remote desktop host' &&
          Number.isSafeInteger(window.id) && window.id > 0 &&
          window.bounds.width > 0 && window.bounds.height > 0);
      };
      const candidates = await matchingWindows();
      if (candidates.length !== 1) return;
      const window = candidates[0];
      if (process.platform === 'win32') {
        const app = await resolveNativeWindowsApp(window.id, target.appId);
        if (!app || app.pid !== processId) return;
      } else if (window.appId !== target.appId) return;
      await assertCurrent();
      const bytes = await recording.captureWindowScreenshotBuffer({
        id: String(window.id), numericId: window.id, title: window.title,
        appId: window.appId, appName: window.ownerName, bounds: window.bounds,
      }, {format:'png', allowFocus:false, allowRetry:false, allowBoundsFallback:false, nativeOwnerOnly:true});
      await assertCurrent();
      const current = await matchingWindows();
      if (current.length !== 1 || current[0].id !== window.id || current[0].appId !== window.appId ||
          current[0].title !== window.title || JSON.stringify(current[0].bounds) !== JSON.stringify(window.bounds)) return;
      const bound = {...target, appId:window.appId, appName:window.ownerName, windowId:String(window.id)};
      return {content:[{type:'image',mimeType:'image/png',data:bytes.toString('base64')}],isError:false,
        _meta:{'aglit/openAutomationCapture':{version:1,backend:'open-computer-use',target:bound,
          mimeType:'image/png',sha256:createHash('sha256').update(bytes).digest('hex')}}};
    },
    focusWindow: async (target, assertCurrent) => {
      const desktop = this.desktop ??= container.resolve(DesktopService);
      const numericId = Number(target.windowId);
      if (process.platform === 'win32') {
        const app = await resolveNativeWindowsApp(numericId, target.appId);
        if (!app) throw Object.assign(Error('Original native window is unavailable.'), {code:'native_target_unavailable'});
        target.appName = app.processName;
        target.windowName = '';
        await assertCurrent();
        if (!await desktop.focusWindow(app.executablePath, numericId, app.processName, app.pid)) throw Error('Native window focus failed.');
        return {processId:app.pid};
      } else {
        const window = await desktop.getWindowById(numericId, target.appId);
        if (window?.id !== numericId || window.appId !== target.appId)
          throw Object.assign(Error('Original native window is unavailable.'), {code:'native_target_unavailable'});
        target.appName = window.ownerName;
        target.windowName = window.title;
        await assertCurrent();
        if (!await desktop.focusWindow(target.appId, numericId, window.ownerName, window.ownerProcessId)) throw Error('Native window focus failed.');
        return {processId:window.ownerProcessId,bounds:window.bounds};
      }
    } });
  private desktop?: DesktopService;
  private mobileService = new MobileComputerService(context => this.authorize('p1_computer_use', context));
  private browserService = new OpenBrowserUseService({ onNativeCall: recordOpenAutomationNativeCall,
    // An approval can outlast the idle window; the approved code still uses this session's bindings.
    holdIdle: (employeeId, sessionId) => container.resolve(PausedToolService).listPendingApprovalsForSession(sessionId)
      .some(entry => entry.toolName === 'p1_browser_use' && entry.employeeId === employeeId && entry.status === 'pending') });
  private systemPrompts = new SystemPromptService();
  private knownStreams = new Map<string, Set<string>>();
  private scopes = new Set<string>();
  private streams = new Map<string, { abort: AbortController; timer?: NodeJS.Timeout; streamId?: string;
    inFlight?: Promise<any>; removeAbort?: () => void }>();
  constructor() { activeProviders.add(this); }

  recentBrowserTabCount(employeeId: string, sessionId: string): number | undefined {
    return this.browserService.recentTabCount(employeeId, sessionId);
  }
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
    return ['p1_computer_use', 'p1_browser_use'].flatMap(id => {
    const schema = getToolSchema(id as any);
    if (!schema) return [];
    return [{ id, name: id, displayName: schema.displayName,
      description: schema.description, categories: schema.categories,
      appIcon: id === 'p1_browser_use' ? COMPUTER_APP_ICONS.chrome : process.platform === 'darwin'
        ? COMPUTER_APP_ICONS.apple : process.platform === 'win32' ? COMPUTER_APP_ICONS.windows : COMPUTER_TOOL_ICONS.desktop,
      ...deriveProviderMetadata(id), providerId: 'first-party', requiresAuth: false,
      inputSchema: schema.inputSchema as any, outputSchema: schema.outputSchema as any,
      isReadOnly: schema.isReadOnly ?? false, defaultTimeout: 45_000, maxTimeout: 45_000 }];
    });
  }

  private async authorize(name: string, context: ToolExecutionContext): Promise<void> {
    try {
      const agent = await container.resolve(EmployeeManagementService).getAgent(context.employeeId!);
      if (!agent) throw new Error('Authenticated native agent required.');
      const security = agent.securityConfig ?? (agent as any).security;
      const [browser, desktop] = await Promise.all([
        container.resolve(BrowserProfileService).getProfile(security?.browserProfileId ?? DEFAULT_BROWSER_PROFILE_IDS.NO_SANDBOX),
        name === 'p1_computer_use' ? container.resolve(DesktopAppProfileService).getProfile(
          security?.desktopAppProfileId ?? DEFAULT_DESKTOP_APP_PROFILE_IDS.ALL_APPS_AND_DESKTOP) : Promise.resolve(null),
      ]);
      if (!browser || (browser.settings.securitySettings?.allowedOrigins?.length ?? 0) > 0 ||
        (browser.settings.networkAccessControls?.allowedDomains?.length ?? 0) > 0 ||
        browser.settings.networkAccessControls?.allowAllByDefault === false ||
        (name === 'p1_computer_use' && (!desktop || !desktop.settings.securitySettings.allowedAppIds.includes('*')))) {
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
      if (!['p1_computer_use', 'p1_browser_use'].includes(name) || !context?.employeeId || !context.sessionId) {
        throw new Error('Native computer control requires a scoped registry execution.');
      }
      const browserFields = name === 'p1_browser_use' ? browserActionFields(args.action) : undefined;
      const fill = args.action === 'fill_saved_password';
      const allowed = fill ? ['action', 'credential_id', 'x_aglit_ai_tool_reason',
        ...(name === 'p1_browser_use' ? ['tab_id', 'selector', 'expected_origin'] : ['app_id', 'window_id', 'allow_visible_input'])]
        : browserFields ? ['action', 'tab_id', 'x_aglit_ai_tool_reason', ...browserFields]
        : args.action === 'execute' ? ['action', 'code', 'title', 'x_aglit_ai_tool_reason',
          ...(name === 'p1_computer_use' ? ['app_id', 'window_id', 'target_variable'] : [])]
        : args.action === 'start_stream' ? ['action', 'target_variable', 'duration_seconds', 'x_aglit_ai_tool_reason']
        : args.action === 'capture' ? ['action', 'target_variable', 'x_aglit_ai_tool_reason']
        : args.action === 'focus' ? ['action', 'stream_id', 'x_aglit_ai_tool_reason',
          ...(name === 'p1_computer_use' ? ['window_id'] : [])]
        : ['focus_window', 'inspect_window_structure'].includes(args.action) ? ['action', 'app_id', 'window_id', 'x_aglit_ai_tool_reason']
        : args.action === 'inspect_system_prompt' ? ['action', 'app_id', 'x_aglit_ai_tool_reason']
        : args.action === 'respond_system_prompt' ? ['action', 'challenge_id', 'response', 'credential_id', 'x_aglit_ai_tool_reason']
        : ['action', 'x_aglit_ai_tool_reason'];
      const approvalMetadata = ['x_aglit_ai_risk_score', 'x_aglit_ai_approval_request', 'x_aglit_ai_tool_approval_image'];
      if (name === 'p1_computer_use' && ['execute', 'capture', 'close', 'stop_stream'].includes(args.action)) allowed.push('device_id');
      const desktopStill = name === 'p1_computer_use' && args.action === 'capture_desktop';
      if ((!desktopStill && !fill && !browserFields && !['execute', 'capture', 'focus', 'focus_window', 'start_stream', 'stop_stream', 'close', 'inspect_system_prompt', 'respond_system_prompt', 'inspect_window_structure'].includes(args.action)) ||
        (name !== 'p1_computer_use' && ['inspect_system_prompt', 'respond_system_prompt', 'focus_window', 'inspect_window_structure'].includes(args.action)) ||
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
      if (name === 'p1_computer_use' && args.action === 'close') this.mobileService.closeSession(context.employeeId, context.sessionId);
      const service = name === 'p1_browser_use' ? this.browserService : this.service;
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
        if (name === 'p1_computer_use' && args.action === 'close') {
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
      if (desktopStill) {
        context.abortSignal?.throwIfAborted();
        const bytes = await container.resolve(WindowRecordingService).capturePrimaryDesktop(context.sessionId);
        context.abortSignal?.throwIfAborted();
        await this.authorize(name, context);
        const { width, height, data, imageAssetUri } =
          await getCodexNativeControlService().saveDesktopScreenshot(scoped, bytes);
        const evidence = { imageAssetUri, screenshotPath: imageAssetUri, width, height, display: 'primary' };
        return { content: [
          { type: 'text' as const, text: `Full primary desktop: ${width}×${height} pixels. ${imageAssetUri}` },
          { type: 'image' as const, data, mimeType: 'image/png' },
        ], structuredContent: { success: true, ...evidence }, _meta: evidence };
      }
      if (args.action === 'inspect_window_structure') {
        const { app_id: appId, window_id: windowId } = args;
        if (process.platform !== 'darwin') throw Error('Window structure inspection is supported only on macOS.');
        if (typeof appId !== 'string' || !appId.trim() || appId.length > 1024 ||
            ['com.apple.passwords', 'com.apple.securityagent'].includes(appId.toLowerCase().trim()) ||
            typeof windowId !== 'string' || !/^[1-9][0-9]{0,15}$/.test(windowId) || !Number.isSafeInteger(Number(windowId))) {
          throw Error('Choose an exact non-protected macOS app and window from native inventory.');
        }
        const desktop = this.desktop ??= container.resolve(DesktopService);
        const matches = (await desktop.getWindows(appId)).filter(window => window.appId === appId && window.id === Number(windowId));
        const window = matches.length === 1 ? matches[0] : undefined;
        if (!window?.ownerProcessId) throw Error('The selected window is no longer available.');
        context.abortSignal?.throwIfAborted();
        const result = await desktop.getAccessibilityTree({ appId, windowId: Number(windowId),
          processId: window.ownerProcessId, processName: window.ownerName, exactWindow: true, maxDepth: 4 });
        context.abortSignal?.throwIfAborted();
        if (!result?.success || result.windowId !== Number(windowId) || !result.tree) {
          throw Error('Could not inspect the exact window. No fallback window was read.');
        }
        const knownRoles = new Set(['AXWindow', 'AXSheet', 'AXDialog', 'AXGroup', 'AXButton', 'AXCheckBox',
          'AXRadioButton', 'AXPopUpButton', 'AXTextField', 'AXTextArea', 'AXStaticText', 'AXScrollArea',
          'AXTable', 'AXRow', 'AXList', 'AXLink', 'AXImage', 'AXMenu', 'AXMenuItem']);
        const nodes = [result.tree];
        const roles: Record<string, number> = {};
        for (let index = 0; index < nodes.length && index < 100; index++) {
          const node = nodes[index];
          const role = node.role && knownRoles.has(node.role) ? node.role : 'other';
          roles[role] = (roles[role] ?? 0) + 1;
          nodes.push(...(node.children ?? []).slice(0, 100 - nodes.length));
        }
        const structuredContent = { success: true, windowId, roles };
        return { content: [{ type: 'text' as const, text: JSON.stringify(structuredContent) }], structuredContent };
      }
      if (fill) {
        if (typeof args.credential_id !== 'string' || !credentialIdPattern.test(args.credential_id))
          throw Error('Use the credential_id from a saved credential lookup.');
        const reference = resolveCredentialReference(args.credential_id, context);
        if (!reference) return credentialFillResult('credential_reference_unavailable');
        this.scopes.add(key);
        if (name === 'p1_browser_use') {
          if (reference.website === 'system') throw Error('Use Desktop to enter a system password.');
          if (typeof args.tab_id !== 'string' || !/^[1-9][0-9]{0,15}$/.test(args.tab_id) ||
              typeof args.selector !== 'string' || !args.selector.trim() || args.selector.length > 512)
            throw Error('Choose the exact browser tab and a password field selector.');
          if (args.expected_origin !== undefined) {
            const origin = args.expected_origin;
            if (typeof origin !== 'string' || !origin.startsWith('https://') ||
                !URL.canParse(origin) || new URL(origin).origin !== origin)
              throw Error('expected_origin must be an HTTPS origin without a path.');
          }
          const siteHosts = credentialSiteHosts(reference.website);
          if (!siteHosts.length) return credentialFillResult('site_mismatch');
          const result = await this.browserService.fillSavedPassword(context.employeeId, context.sessionId,
            args.tab_id, args.expected_origin, args.selector, reference.consume, context.abortSignal, () => this.authorize(name, context), siteHosts);
          return credentialFillResult(result.status);
        }
        if (process.platform !== 'darwin') return credentialFillResult('secure_input_unavailable');
        if (typeof args.app_id !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9.-]{0,254}$/.test(args.app_id) ||
            typeof args.window_id !== 'string' || !/^[1-9][0-9]{0,15}$/.test(args.window_id) ||
            !Number.isSafeInteger(Number(args.window_id))) throw Error('Choose the exact macOS app and window.');
        if (args.allow_visible_input !== undefined && typeof args.allow_visible_input !== 'boolean')
          throw Error('allow_visible_input must be a boolean.');
        const appId = args.app_id.toLowerCase();
        // A website password is entered only by the browser fill, which checks the
        // site. A window gets this computer's own password or a credential saved
        // for that exact app, never whatever page or field the window shows.
        if (reference.website !== 'system' && reference.website !== 'app:' + appId)
          return credentialFillResult('site_mismatch');
        const securityAgent = appId === 'com.apple.securityagent';
        const systemPrompt = securityAgent || appId === 'com.apple.passwords';
        // This computer's own password goes only into the macOS password and
        // Keychain dialogs, into their secure field, never into another app's
        // window (a browser page's field is readable by its page) or visible text.
        if (reference.website === 'system' && (!systemPrompt || args.allow_visible_input === true))
          return credentialFillResult('site_mismatch');
        const desktop = this.desktop ??= container.resolve(DesktopService);
        let attempted = false;
        try {
          await desktop.prepareSystemPromptInput();
          const windowId = Number(args.window_id);
          const currentWindow = async () => {
            const matches = (await desktop.getWindows(args.app_id)).filter(window =>
              window.appId === args.app_id && window.id === windowId);
            return matches.length === 1 ? matches[0] : undefined;
          };
          const original = await currentWindow();
          const pid = original?.ownerProcessId;
          if (!original || typeof pid !== 'number' || !Number.isSafeInteger(pid) || pid <= 0)
            return credentialFillResult('target_changed');
          const visible = args.allow_visible_input === true && !systemPrompt;
          if (visible && !original.isFrontmost) return credentialFillResult('focused_text_field_unavailable');
          const secret = await reference.consume().catch(() => null);
          if (!secret?.password || secret.password.length > 8192) return credentialFillResult('credential_unavailable');
          await this.authorize(name, context);
          context.abortSignal?.throwIfAborted();
          const live = await currentWindow();
          if (!live || live.ownerProcessId !== pid) return credentialFillResult('target_changed');
          if (visible) {
            if (!live.isFrontmost) return credentialFillResult('focused_text_field_unavailable');
            // Native replacement verifies the focused editable element's window and reads back its value.
            attempted = true;
            const typed = await desktop.replaceTextInProcess(pid, secret.password, {windowNumber: windowId});
            context.abortSignal?.throwIfAborted();
            return credentialFillResult(typed.success ? 'filled' : 'fill_unconfirmed');
          }
          // SecurityAgent presents a system dialog without activating as an app.
          if (!securityAgent && !live.isFrontmost && !await desktop.focusWindow(live.appId, windowId, live.ownerName, pid))
            return credentialFillResult('secure_field_unavailable');
          await this.authorize(name, context);
          context.abortSignal?.throwIfAborted();
          const accessibility = await desktop.getAccessibilityTree({
            appId: live.appId, processName: live.ownerName, processId: pid, windowId,
            windowBounds: live.bounds, maxDepth: 7, includeAttributes: false, systemPrompt,
          });
          if (!accessibility?.success || accessibility.windowId !== windowId || !accessibility.tree)
            return credentialFillResult('secure_field_unavailable');
          const nodes = [accessibility.tree];
          const fields: typeof nodes = [];
          for (let i = 0; i < nodes.length && i < 300; i++) {
            const node = nodes[i];
            if (node.subrole === 'AXSecureTextField' && node.enabled !== false) fields.push(node);
            nodes.push(...(node.children ?? []));
          }
          const field = fields.length === 1 && nodes.length <= 300 ? fields[0].frame : undefined;
          if (!field || field.width <= 0 || field.height <= 0) return credentialFillResult('secure_field_unavailable');
          const x = field.x + field.width / 2, y = field.y + field.height / 2;
          const bounds = live.bounds;
          if (!Number.isFinite(x) || !Number.isFinite(y) || x < bounds.x || x >= bounds.x + bounds.width ||
              y < bounds.y || y >= bounds.y + bounds.height)
            return credentialFillResult('secure_field_unavailable');
          await this.authorize(name, context);
          context.abortSignal?.throwIfAborted();
          const clicked = await desktop.clickInProcess(pid, x, y, 'left', {windowNumber: windowId});
          if (!clicked.success) return credentialFillResult('secure_field_unavailable');
          await this.authorize(name, context);
          context.abortSignal?.throwIfAborted();
          attempted = true;
          const typed = await desktop.typeToProcess(pid, secret.password, {windowNumber: windowId, sensitive: true});
          context.abortSignal?.throwIfAborted();
          return credentialFillResult(typed.success ? 'filled' : 'fill_unconfirmed');
        } catch {
          return credentialFillResult(attempted ? 'fill_unconfirmed' : 'secure_input_unavailable');
        }
      }
      if (args.action === 'inspect_system_prompt' || args.action === 'respond_system_prompt') {
        if (args.action === 'respond_system_prompt' &&
          (typeof args.challenge_id !== 'string' ||
           !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(args.challenge_id) ||
           !['allow_once', 'deny'].includes(args.response))) throw Error('Invalid system prompt response.');
        if (args.app_id !== undefined && (process.platform !== 'darwin' ||
            !['com.apple.Passwords', 'com.apple.SecurityAgent'].includes(args.app_id)))
          throw Error('Choose Passwords or SecurityAgent for the protected macOS prompt.');
        const reference = args.credential_id === undefined ? undefined :
          typeof args.credential_id === 'string' && credentialIdPattern.test(args.credential_id)
            ? resolveCredentialReference(args.credential_id, context) : undefined;
        if (args.credential_id !== undefined && (process.platform !== 'darwin' ||
            args.response !== 'allow_once' || reference?.website !== 'system'))
          return credentialFillResult('credential_reference_unavailable');
        if (process.platform === 'darwin') {
          this.scopes.add(key);
          const desktop = this.desktop ??= container.resolve(DesktopService);
          const scope = { employeeId: context.employeeId, sessionId: context.sessionId };
          const authorize = () => this.authorize(name, context);
          const native = args.action === 'inspect_system_prompt'
            ? await desktop.inspectSystemPrompt(scope, authorize, context.abortSignal, args.app_id)
            : await desktop.respondSystemPrompt(scope, args.challenge_id, args.response, authorize,
                reference ? reference.consume : () => readManagedSystemCredential(null, context), context.abortSignal);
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
      if (args.action === 'focus' || args.action === 'focus_window') {
        const actionContext = {
          parentExecutionId: context.id,
          ...(context.source === 'user' ? { source: 'user' as const } : {}),
        };
        if (args.action === 'focus' && (typeof args.stream_id !== 'string' || !args.stream_id.trim() || args.stream_id.length > 240)) {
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
        const windowId = typeof args.window_id === 'string' ? parseNativeWindowId(args.window_id) : undefined;
        if (args.action === 'focus_window') {
          if (typeof args.app_id !== 'string' || !args.app_id.trim() || args.app_id.length > 1024 ||
              /[\x00-\x1f\x7f]/.test(args.app_id) || !windowId) {
            throw Error('Exact live native app and window identity required.');
          }
          this.scopes.add(key);
          const target = await this.service.focusWindow(context.employeeId!, context.sessionId!, {
            appId:args.app_id, appName:args.app_id, windowName:'', windowId,
          }, context.abortSignal, async () => { await this.authorize(name, context); await assertFocusOwner?.(); }, buildPresentationToolReason(args.x_aglit_ai_tool_reason, args.action, { toolId: name }), actionContext);
          emitEventToSession(context.sessionId!, { type: 'live_stream_focus' });
          return {content:[{type:'text' as const,text:'Focused the verified native window.'}],
            structuredContent:{success:true,...target},_meta:{action:'focus_window',...target}};
        }
        if (name === 'p1_computer_use' && !windowId) {
          throw new Error('Native app focus requires the exact window ID from the saved stream.');
        }
        const requested = windowId && name === 'p1_computer_use'
          ? { kind: 'app' as const, windowId }
          : { kind: 'browser' as const };
        const focused = await getCodexNativeControlService().focusStream(
          scoped, args.stream_id, requested,
          async target => {
            if (!target.tabId) throw new Error('An exact browser tab is required for focus.');
            this.scopes.add(key);
            return this.browserService.focusTab(context.employeeId!, context.sessionId!,
              target.tabId, context.abortSignal, () => this.authorize('p1_browser_use', context), buildPresentationToolReason(args.x_aglit_ai_tool_reason, args.action, { toolId: name }), actionContext);
          },
          assertFocusOwner,
          async target => {
            this.scopes.add(key);
            await this.service.focusWindow(context.employeeId!, context.sessionId!, target,
              context.abortSignal, async () => { await this.authorize(name, context); await assertFocusOwner?.(); }, buildPresentationToolReason(args.x_aglit_ai_tool_reason, args.action, { toolId: name }), actionContext);
          }
        );
        emitEventToSession(context.sessionId!, { type: 'live_stream_focus', streamId: args.stream_id });
        return { content: [{ type: 'text' as const, text: 'Focused the native stream target.' }],
          structuredContent: focused, _meta: { ...focused, action: 'focus' } };
      }
      this.scopes.add(key);
      const capture = async (code: string, title: string, signal?: AbortSignal, nativeFrameStream = false, receiptPrefix?: string) => {
        await this.authorize(name, context); // Revalidate background capture after profile changes.
        const started = performance.now();
        const { result, invocationId, preview } = await service.execute(context.employeeId!, context.sessionId!, code, buildPresentationToolReason(args.x_aglit_ai_tool_reason, args.action, { toolId: name, title }), signal, Boolean(receiptPrefix) && !browserFields, () => this.authorize(name, context));
        if (signal?.aborted) throw new Error('Native capture cancelled.');
        let actionFrame: unknown;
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
          if (browserFields && capturedTabId !== args.tab_id) throw Error('Browser action evidence target mismatch.');
          if (browserFields) actionFrame = receipt.frame;
          if (typeof receipt.windowName === 'string' && receipt.windowName.length <= 500) capturedWindowName = receipt.windowName;
          if ((result._meta as any)?.['codex/toolSurface']?.kind === 'browserUse' &&
              !(result._meta as any)?.['aglit/windowsNativeCapture'] && !capturedTabId) {
            throw new Error('Native browser capture requires an exact tab identity.');
          }
          result.content = result.content.filter((item: unknown) => !receipts.includes(item));
        }
        const evidence = await getCodexNativeControlService().projectRegistryResult({ ...scoped, invocationId, nativeFrameStream, capturedTabId, capturedWindowName },
          { type: 'mcp_tool_call', server: 'cua_repl', tool: 'js', id: context.id,
            status: result.isError ? 'failed' : 'completed', arguments: { code, title }, result: preview ?? result });
        if (typeof evidence.streamId === 'string') {
          const streams = this.knownStreams.get(key) ?? new Set<string>();
          streams.add(evidence.streamId); this.knownStreams.set(key, streams);
        }
        // Screenshots in content remain original. Avoid a duplicate base64 image in metadata/audit.
        const meta = JSON.parse(JSON.stringify(result._meta ?? {}, (_key, value) =>
          typeof value === 'string' && value.startsWith('data:image/') ? undefined : value));
        const browserActionPreview = browserFields && !result.isError && evidence.imageAssetUri ? {
          assetUri: evidence.imageAssetUri,
          marker: browserActionMarker(args, actionFrame),
        } : undefined;
        const actionMetadata = browserActionPreview ? { browserActionPreview } : {};
        return { ...result, _meta: { ...meta, ...evidence, ...actionMetadata, openAutomationInvocationId: invocationId, nativeRoundTripMs: Math.round(performance.now() - started) },
          structuredContent: { ...(result.structuredContent as any), success: !result.isError, ...evidence, ...actionMetadata } } as any;
      };
      if (browserFields) {
        const prefix = `aglit-browser-action:${randomUUID()}:`;
        const { code, title } = prepareBrowserAction(args, prefix);
        return await capture(code, title, context.abortSignal, false, prefix);
      }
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
      const code = `(async () => { const target = ${target}; let windowName = null; if (typeof target.screenshot === "function") { await nodeRepl.emitImage(await target.screenshot()); } else { const ax = await target.getAXState({emit:false, disableDiffing:true}); windowName = /^Window: "(.*)", App:/m.exec(ax)?.[1] ?? null; await target.getScreenshot(); } nodeRepl.write(${JSON.stringify(receiptPrefix)} + JSON.stringify({tabId: typeof target.id === "string" ? target.id : null, windowName})); })()`;
      const first = await capture(code, 'Native target screenshot', context.abortSignal, args.action === 'start_stream', receiptPrefix);
      if (first.isError) {
        console.warn('[OpenAutomation] Capture failed', name, args.action,
          first.content?.find((item: any) => item.type === 'text')?.text?.slice(0, 500) || 'Native runtime returned no reason');
        return first;
      }
      if (!first.structuredContent?.imageAssetUri || !first.structuredContent.streamId ||
          (name === 'p1_computer_use' && !parseNativeWindowId(first.structuredContent.windowId))) {
        // Retain the native image/error in the failed audit receipt. A blank or
        // unbound frame must not appear as a successful capture or live stream.
        const diagnostics = first._meta?.evidenceDiagnostics;
        console.warn('[OpenAutomation] Unverified capture', name, args.action, {
          diagnostics, image: !!first.structuredContent?.imageAssetUri,
          stream: !!first.structuredContent?.streamId, window: !!parseNativeWindowId(first.structuredContent?.windowId),
        });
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
      if (['capture_desktop', 'capture', 'start_stream'].includes(args.action)) {
        console.warn('[OpenAutomation] Capture failed', name, args.action, error instanceof Error ? error.message : String(error));
      }
      return { content: [{ type: 'text' as const, text: error instanceof Error ? error.message : 'Native computer control failed.' }], isError: true };
    }
  }
}
