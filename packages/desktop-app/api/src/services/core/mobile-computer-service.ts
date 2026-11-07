import { employeeStoragePath } from '@aglit-ai/runtime-api/node/identity/installed-employee-identity';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { container } from 'tsyringe';
import { createComputer, type MobileFrame } from '../../../../scripts/mobile-employee/computer.cjs';
import { createPhoneController } from '../../../../scripts/mobile-employee/phone.cjs';
import { FileStorageManager } from './file-storage-manager';
import { managedRuntimeCatalog } from './managed-runtime-data';
import { PathManager } from '../../utils/path-manager';
import { getLocalSessionDeviceId } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import { customerPhoneScope } from '../devices/customer-phone-scope';
import { resolveKeyBoundEmployeeScope } from '../devices/employee-device-scope';
import { resolveAssignedDeviceConnection } from '../devices/registered-device-service';
import { getManagedWorkspaceDeviceAssignments } from '../workspace/workspace-service';
import { rewriteTartGuestBridgeUrl } from '../tool/first-party-providers/common/tart-guest-gateway';
import { registerIphoneToolStream } from '../devices/iphone-tool-stream';
import { getBridgeToken } from '../tool/first-party-providers/iphone/tools/iphone-bridge-request';
import { assertCanonicalChatScope } from '@aglit-ai/runtime-api/node/conversations/canonical-chat-scope';
import type { ToolExecutionContext } from '../tool/tool-provider-types';

type Runtime = { abort: AbortController; run: (input: Record<string, unknown>) => Promise<MobileFrame>;
  connection: string; idle?: NodeJS.Timeout };

/** The existing employee VM is the code boundary. The physical host receives only
 * registered screenshot/input operations, never JavaScript, paths or commands. */
export class MobileComputerService {
  constructor(private readonly authorize: (context: ToolExecutionContext) => Promise<void>) {}
  private runtimes = new Map<string, Runtime>();
  private key(employeeId: string, sessionId: string, deviceId: string) { return JSON.stringify([employeeId, sessionId, deviceId]); }
  closeSession(employeeId: string, sessionId: string) {
    for (const key of this.runtimes.keys()) {
      const [agent, session] = JSON.parse(key);
      if (agent === employeeId && session === sessionId) this.close(key);
    }
  }
  dispose() { for (const key of this.runtimes.keys()) this.close(key); }
  private close(key: string) {
    const runtime = this.runtimes.get(key); this.runtimes.delete(key);
    if (runtime) { clearTimeout(runtime.idle); runtime.abort.abort(); }
  }
  private async connection(context: ToolExecutionContext, deviceId: string, input?: Record<string, unknown>) {
    await this.authorize(context);
    const storage = container.resolve(FileStorageManager);
    const primaryLaptopDeviceId = getLocalSessionDeviceId();
    const local = await customerPhoneScope(storage, context.employeeId!);
    const employee = local ? { employeeId: local.scope.employeeId, workspaceId: local.scope.workspaceId } : await resolveKeyBoundEmployeeScope(storage, primaryLaptopDeviceId);
    if (!employee || employee.employeeId !== context.employeeId) throw Error('The original employee VM is required for phone control.');
    const assignments = local?.assignments ?? await getManagedWorkspaceDeviceAssignments(storage, employee.workspaceId);
    const registry = local?.registry ?? managedRuntimeCatalog;
    const scope = { workspaceId: employee.workspaceId, employeeId: employee.employeeId, primaryLaptopDeviceId };
    const connection = resolveAssignedDeviceConnection(registry, assignments, scope,
      deviceId, 'screen_view', primaryLaptopDeviceId);
    const action = input?.action;
    const capability = action === 'type' || action === 'key' && ['Enter', 'Backspace'].includes(String(input?.key))
      ? 'text_input' : action === 'key' ? 'hardware_buttons' :
      ['click', 'scroll', 'drag'].includes(String(action)) ? 'pointer_input' : undefined;
    if (capability) resolveAssignedDeviceConnection(registry, assignments, scope,
      deviceId, capability, primaryLaptopDeviceId);
    if (connection.transport !== 'ios_bridge') throw Error('Select an attached iPhone.');
    return connection;
  }
  async execute(args: Record<string, any>, context: ToolExecutionContext) {
    const { employeeId, sessionId } = context, deviceId = args.device_id;
    if (!employeeId || !sessionId || !/^[A-Za-z0-9_-]{1,256}$/.test(employeeId) ||
        !/^[A-Za-z0-9_-]{1,256}$/.test(sessionId) || typeof deviceId !== 'string' ||
        !/^[A-Za-z0-9._:-]{1,128}$/.test(deviceId) || !['execute', 'capture', 'close'].includes(args.action))
      throw Error('Explicit assigned phone and supported mobile action required.');
    const key = this.key(employeeId, sessionId, deviceId);
    if (args.action === 'close') { this.close(key); return { content: [{ type: 'text' as const, text: 'Phone runtime closed.' }], structuredContent: { success: true } }; }
    if (context.abortSignal?.aborted) throw Error('Phone control cancelled.');
    // Node's vm is not a security boundary. Refuse to evaluate phone code on a physical Mac.
    const hardware = process.platform === 'darwin'
      ? (await promisify(execFile)('/usr/sbin/sysctl', ['-n', 'hw.model'], { timeout: 2000, maxBuffer: 4096 })).stdout.trim() : '';
    if (!/^VirtualMac[0-9,]+$/.test(hardware)) throw Error('Mobile code must run inside the employee’s Mac VM.');
    const connection = await this.connection(context, deviceId);
    const binding = JSON.stringify(connection);
    assertCanonicalChatScope({ userDataPath: PathManager.getUserDataPath(), sessionId,
      authorizedEmployeeId: employeeId, authorizedDeviceId: getLocalSessionDeviceId(), requirePersistedScope: true });
    let runtime = this.runtimes.get(key);
    if (runtime && runtime.connection !== binding) { this.close(key); throw Error('Phone assignment changed; initialize it again.'); }
    if (!runtime) {
      if (this.runtimes.size >= 8) throw Error('Close an idle phone runtime first.');
      const abort = new AbortController();
      let currentInput: Record<string, unknown> | undefined;
      const assertCurrent = async (input?: Record<string, unknown>) => {
        if (abort.signal.aborted || JSON.stringify(await this.connection(context, deviceId, input)) !== binding)
          throw Error('Phone assignment changed or control was cancelled.');
      };
      const phone = createPhoneController({ device_id: connection.udid,
        bridge_url: rewriteTartGuestBridgeUrl(connection.bridgeUrl) }, {
        signal: abort.signal, bridgeToken: getBridgeToken(),
        assertCurrent: () => assertCurrent(currentInput),
      });
      runtime = { abort, connection: binding, run: createComputer(async input => {
        currentInput = input;
        try { await assertCurrent(input); return await phone(input); }
        finally { currentInput = undefined; }
      }) };
      this.runtimes.set(key, runtime);
    }
    clearTimeout(runtime.idle);
    const active = runtime;
    const cancel = () => this.close(key);
    context.abortSignal?.addEventListener('abort', cancel, { once: true });
    try {
      const input = args.action === 'execute' ? { action: 'execute', code: args.code, title: args.title } :
        { action: 'capture', target_variable: args.target_variable };
      const result = await runtime.run(input);
      if (active.abort.signal.aborted) throw Error('Phone control cancelled.');
      let imageAssetUri: string | undefined, screenshotPath: string | undefined;
      if (result.image && context.persistExecution !== false) {
        const name = `phone-${randomUUID()}.png`;
        screenshotPath = employeeStoragePath(PathManager.getUserDataPath(), employeeId, 'sessions', sessionId, 'iphone', name);
        await fs.mkdir(path.dirname(screenshotPath), { recursive: true });
        await fs.writeFile(screenshotPath, Buffer.from(result.image.data, 'base64'), { flag: 'wx', mode: 0o600 });
        imageAssetUri = `/session-assets/${encodeURIComponent(employeeId)}/${encodeURIComponent(sessionId)}/iphone/${name}`;
      }
      const stream = await registerIphoneToolStream({ udid: connection.udid, bridgeUrl: connection.bridgeUrl }, context, imageAssetUri);
      const evidence = { registeredDeviceId: deviceId, ...(stream ? { streamId: stream.streamId, windowId: stream.windowId,
        appId: stream.appId, appName: stream.appName, desktopPlatform: 'ios' } : {}), imageAssetUri, screenshotPath };
      return { content: [{ type: 'text' as const, text: result.output || 'Phone control completed.' }, ...(result.image ? [result.image] : [])],
        structuredContent: { success: true, ...evidence }, _meta: evidence };
    } finally {
      context.abortSignal?.removeEventListener('abort', cancel);
      if (this.runtimes.get(key) === active) {
        active.idle = setTimeout(() => this.close(key), 15 * 60_000); active.idle.unref();
      }
    }
  }
}
