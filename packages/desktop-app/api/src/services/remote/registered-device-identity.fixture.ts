import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

export type IdentityFixtureOptions = {
  configuredDeviceId?: string;
  storedDeviceId?: string;
  managedRuntime?: boolean;
  resolutionFails?: boolean;
};

// Execute the actual registration methods without starting tunnels, Electron, or capture.
const source = ts.createSourceFile(
  'remote-access-service.ts',
  readFileSync(new URL('./remote-access-service.ts', import.meta.url), 'utf8'),
  ts.ScriptTarget.Latest,
  true
);
const service = source.statements.find(
  (node): node is ts.ClassDeclaration =>
    ts.isClassDeclaration(node) && node.name?.text === 'RemoteAccessService'
)!;
const methods = service.members.filter(
  (member) =>
    ts.isMethodDeclaration(member) &&
    ['getRegisteredDeviceId', 'getRegisteredDeviceInfo'].includes(member.name.getText(source))
);
const code = ts.transpileModule(
  `class RegisteredIdentity { ${methods.map((method) => method.getText(source)).join('\n')} }; RegisteredIdentity`,
  { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }
).outputText;

export function registeredIdentityFixture(options: IdentityFixtureOptions = {}) {
  const writes: Array<Record<string, unknown>> = [];
  let detailReads = 0;
  const Runtime = vm.runInNewContext(code, {
    getHardwareDeviceId: () => 'hardware-device',
    getManagedRemoteAccessDeviceOverrides: () => ({
      ...(options.configuredDeviceId?.trim()
        ? { deviceId: options.configuredDeviceId.trim() }
        : {}),
    }),
    getDetailedDeviceInfo: async () => {
      detailReads += 1;
      return { deviceId: 'hardware-device', deviceName: 'Hardware name' };
    },
  });
  const runtime = new Runtime();
  runtime.resolveSystemSettingsService = async () => {
    if (options.resolutionFails) throw new Error('Identity settings unavailable');
    return {
      getSetting: async (key: string) =>
        key === 'remoteAccessDeviceId' ? options.storedDeviceId : 'Registered name',
      updateSettings: async (value: Record<string, unknown>) => {
        writes.push(value);
      },
    };
  };
  runtime.isManagedRemoteAccessRuntime = () => options.managedRuntime === true;
  runtime.log = () => undefined;
  return {
    runtime,
    writes,
    get detailReads() {
      return detailReads;
    },
  };
}
