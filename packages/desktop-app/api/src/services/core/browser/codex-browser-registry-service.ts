import { employeeStoragePath } from '@aglit-ai/runtime-api/node/identity/installed-employee-identity';
import { randomUUID } from 'crypto';
import { container, singleton } from 'tsyringe';
import * as path from 'path';
import { PathManager } from '../../../utils/path-manager';
import { getCodexNativeControlService, nativeControlContext } from '../../provider/adapters/codex-native-control-mirror';
import type { CallToolResult } from '@aglit-ai/types';
import type { ToolExecutionContext } from '../../tool/tool-provider-types';

/** Compatibility operations enter the native registry, including its policy,
 * audit and proof hooks. This service owns no browser process or ownership table. */
@singleton()
export class CodexBrowserRegistryService {
  private async invoke(args: Record<string, unknown>, context: ToolExecutionContext): Promise<CallToolResult> {
    if (!context.employeeId || !context.sessionId) throw new Error('Native browser requires authenticated chat context.');
    const { ToolsProviderService } = await import('../../tool/tools-provider-service');
    const result = await container.resolve(ToolsProviderService).executeTool('p1_codex_browser', args, { ...context, id: randomUUID() });
    if (result.isError) throw new Error('Native browser operation failed; inspect its registry receipt before retrying.');
    return result;
  }

  private async execute(code: string, title: string, context: ToolExecutionContext) {
    return this.invoke({ action: 'execute', code, title }, context);
  }

  private async receipt(code: string, context: ToolExecutionContext): Promise<{ result: CallToolResult; value: any }> {
    const nonce = `aglit-browser-result:${randomUUID()}:`;
    const result = await this.execute(`{ ${code} nodeRepl.write(${JSON.stringify(nonce)} + JSON.stringify(value)); }`, 'Browser profile control', context);
    const receipts = result.content.filter(item => item.type === 'text' && item.text.startsWith(nonce));
    if (receipts.length !== 1 || receipts[0].type !== 'text') throw new Error('Native completion receipt missing; no mutation was replayed.');
    return { result, value: JSON.parse(receipts[0].text.slice(nonce.length).split(/\r?\n/, 1)[0]) };
  }

  async listTabs(context: ToolExecutionContext): Promise<any[]> {
    // Separate initialization contains exactly one documented CUA entry point.
    await this.execute('var aglitProfileBrowser = await cua.getBrowser({id:"chrome"});', 'Select installed Chrome', context);
    const { value } = await this.receipt('const value = await cua.listTabs({browser:"chrome",emit:false});', context);
    if (!Array.isArray(value)) throw new Error('Native tab inventory unavailable.');
    const scoped = nativeControlContext({ employeeId: context.employeeId!, sessionId: context.sessionId!,
      sessionPath: employeeStoragePath(PathManager.getUserDataPath(), context.employeeId!, 'sessions', context.sessionId!) });
    const bindings = await getCodexNativeControlService().listBrowserTargets(scoped);
    const ids = new Set(bindings.map(binding => binding.tabId));
    return value.filter(tab => typeof tab.id === 'string' && ids.has(tab.id));
  }

  async open(url: string, context: ToolExecutionContext) {
    if (url !== 'about:blank' && !/^https?:\/\//.test(url)) throw new Error('Browser launch requires an HTTP(S) URL.');
    const variable = `aglitProfileTab_${randomUUID().replace(/-/g, '')}`;
    await this.execute(`var ${variable} = await cua.createBrowserTab("chrome",${JSON.stringify(url)},{sessionName:"🌐 Browser profile"});`, 'Open profile tab in installed Chrome', context);
    const { value } = await this.receipt(`await ${variable}.markHandoff(); const value = {tabId:${variable}.id,windowId:${variable}.id};`, context);
    const result = await this.invoke({ action: 'capture', target_variable: variable }, context);
    return { result, value };
  }

  /** Human stream input is authenticated by the remote route and re-enters the
   * registry policy. Native observations supply routing; tab IDs grant no access. */
  async input(streamId: string, tabId: number, operation: (tab: string) => string | Promise<string>, context: ToolExecutionContext) {
    if (!Number.isSafeInteger(tabId) || tabId <= 0) throw new Error('Invalid native tab ID.');
    // This selection is read-only and revalidates the agent's current native grant.
    const variable = `aglitInputTab_${tabId}`;
    const scoped = nativeControlContext({ employeeId: context.employeeId!, sessionId: context.sessionId!,
      sessionPath: employeeStoragePath(PathManager.getUserDataPath(), context.employeeId!, 'sessions', context.sessionId!) });
    const targets = await getCodexNativeControlService().listBrowserTargets(scoped);
    if (targets.filter(target => target.streamId === streamId && target.tabId === String(tabId)).length !== 1) {
      throw new Error('Native stream target is unavailable; capture it again.');
    }
    await this.execute(`var ${variable} = await cua.getTab(${JSON.stringify(String(tabId))},{browser:"chrome"});`, 'Select browser stream target', context);
    await this.receipt(`${await operation(variable)} const value = {completed:true,tabId:${variable}.id};`, context);
    await this.invoke({ action: 'capture', target_variable: variable }, context);
  }

  async closeTab(tabId: string, context: ToolExecutionContext): Promise<void> {
    if (!/^[1-9]\d{0,15}$/.test(tabId) || !Number.isSafeInteger(Number(tabId))) throw new Error('Invalid exact native tab ID.');
    const variable = `aglitProfileTab_${randomUUID().replace(/-/g, '')}`;
    await this.execute(`var ${variable} = await cua.getTab(${JSON.stringify(tabId)},{browser:"chrome"});`, 'Select exact profile tab', context);
    await this.receipt(`await ${variable}.close(); const value = {closedTabId:${JSON.stringify(tabId)}};`, context);
  }
}
