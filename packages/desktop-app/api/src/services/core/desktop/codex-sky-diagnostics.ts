import { nativeMacTransportReadinessSource } from '../native-startup-readiness-source';
import { customerNativeCaptureConsentSource } from '../../../../../../host-setup-shared/src/contracts/native-capture-consent-source';
import { readCustomerGuestLocalOwner } from '../../user/customer-guest-local-owner';
import { createHash } from 'crypto';
import fs from 'fs';
import path from 'path';
import { pathToFileURL } from 'url';

// Trusted native decorators return the installed implementation's exact result.
// Windows capture receipts bind original bytes to its native window response.
const WINDOWS_CAPTURE_SERVICE = String.raw`import { handleRpc as original } from ORIGINAL_URL;
import { createHash } from 'node:crypto';
const key = 'aglit/windowsNativeCapture';
const stamp = value => globalThis.nodeRepl?.setResponseMeta?.({ [key]: value });
export async function handleRpc(input) {
  // This runs inside the trusted service, outside the model's JavaScript realm.
  // A failed/non-capture call clears any earlier target receipt in this response.
  stamp(null);
  const result = await original(input);
  if (input?.type !== 'execute' || input.method !== 'get_window_state' ||
      !input.args?.[0]?.include_screenshot || !result || result.screenshots?.length !== 1) return result;
  const window = result.window, image = result.screenshots[0];
  const match = typeof image?.url === 'string' &&
    /^data:(image\/(?:png|jpeg));base64,([A-Za-z0-9+/]+={0,2})$/.exec(image.url);
  if (!window || !Number.isSafeInteger(window.id) || window.id <= 0 ||
      typeof window.app !== 'string' || !window.app.trim() || window.app.length > 1024 ||
      /[\x00-\x1f\x7f]/.test(window.app) ||
      window.title !== undefined && (typeof window.title !== 'string' || window.title.length > 500) ||
      !match || match[2].length > 14 * 1024 * 1024 || match[2].length % 4) return result;
  const bytes = Buffer.from(match[2], 'base64');
  if (bytes.length > 10 * 1024 * 1024 || bytes.toString('base64') !== match[2]) return result;
  stamp({ version: 1, window: { id: window.id, app: window.app,
    ...(window.title === undefined ? {} : { title: window.title }) },
    mimeType: match[1], sha256: createHash('sha256').update(bytes).digest('hex') });
  return result;
}
`;

/** Exact installed vendor modules; both registry and selected Codex service use
 * this decorator. No session, turn, app action or vendor authority is invented. */
export function customerCodexMacSkyServiceSource(moduleRoot: string): string | undefined {
  if (process.platform !== 'darwin' || process.env.AGLIT_LOCAL_GUEST !== '1' ||
      readCustomerGuestLocalOwner()?.kind !== 'customer-local-guest-owner-v1') return;
  const original = fs.realpathSync(path.join(moduleRoot, '@oai/sky/dist/project/cua/sky_js/src/service.js'));
  const client = path.join(path.dirname(original), 'targets/mac/client.js');
  for (const [file, expected] of [
    [original, '789e3daf847da27432a816f51493a0ad452f36b67b40b99713c87bf662adb07d'],
    [client, '71134f10354fe9f7be23a62df52789908a8592151685286a7965b297a81cef8f'],
    [path.join(path.dirname(client), 'native-pipe.js'), '51a1138a0f0d7f01fe5d4d0a4f0753c67b2c3f3ed55c7540c26d182274e116f4'],
    [path.join(path.dirname(client), 'errors.js'), '9dd27e4cf0ea4456b3ad472fab8cbbe093ad1184d0cb25a8c05e738ee00cfd43'],
  ]) if (createHash('sha256').update(fs.readFileSync(file)).digest('hex') !== expected)
    throw new Error('Native macOS consent service version has not been reviewed.');
  return `import {handleRpc as original} from ${JSON.stringify(pathToFileURL(original).href)};
export * from ${JSON.stringify(pathToFileURL(original).href)};
import {client} from ${JSON.stringify(pathToFileURL(client).href)};
${nativeMacTransportReadinessSource}
${customerNativeCaptureConsentSource()}
export async function handleRpc(input) {
  if(input?.type!=='setup'&&input?.type!=='execute')return original(input);
  return aglitWithNativeCaptureConsent(async()=>{
    await aglitMacStartupReady(client);
    return original(input);
  });
}
`;
}

const REVIEWED_SERVICE = '5b2fa2f0e19c8401a9be8c71be17008d88049ab107972c1e4a5cb615f4ef5993';
export function prepareCodexSkyRuntime(source: string, home: string, mode: 'diagnostics' | 'windows-capture' | 'mac-readiness'): {
  config: string; marketplacePath: string; customerCaptureConsent?: true;
} {
  const windowsCapture = mode === 'windows-capture', macReadiness = mode === 'mac-readiness';
  if (macReadiness && process.platform !== 'darwin') throw new Error('Native macOS readiness runtime required.');
  if (windowsCapture && process.platform !== 'win32') throw new Error('Native Windows capture runtime required.');
  const directoryName = macReadiness ? 'aglit-native-mac-readiness' : windowsCapture ? 'aglit-native-windows-capture' : 'aglit-native-sky-diagnostics';
  const marketplaceName = macReadiness ? 'aglit-native-mac-readiness' : windowsCapture ? 'aglit-native-windows-capture' : 'aglit-native-sky-diag';
  const bundled = path.join(source, '.tmp/bundled-marketplaces/openai-bundled');
  const manifestText = fs.readFileSync(path.join(bundled,
    'plugins/unified-computer-use/.codex-plugin/plugin.json'), 'utf8');
  const manifest = JSON.parse(manifestText);
  if (manifest.name !== 'unified-computer-use' ||
      !/^\d+(?:\.\d+){2}$/.test(manifest.version) || manifest.mcpServers !== './.mcp.json') {
    throw new Error('Unsupported native diagnostic plugin.');
  }
  const mcp = JSON.parse(fs.readFileSync(path.join(source,
    'plugins/cache/openai-bundled/unified-computer-use', manifest.version, '.mcp.json'), 'utf8'));
  const server = mcp.mcpServers?.cua_repl;
  const env = server?.env;
  if (!env || server.enabled !== true || Object.keys(mcp.mcpServers).length !== 1 ||
      typeof server.command !== 'string' || !path.isAbsolute(server.command) ||
      !Array.isArray(server.args) || server.args.length !== 1 || !path.isAbsolute(server.args[0]) ||
      Object.values(env).some(value => typeof value !== 'string')) {
    throw new Error('Unsupported native diagnostic MCP configuration.');
  }
  const services = JSON.parse(env.NODE_REPL_TRUSTED_SERVICES);
  const roots = env.NODE_REPL_NODE_MODULE_DIRS.split(path.delimiter);
  if (services.sky !== '@oai/sky/service' || services.browser !== '@oai/browser-desktop/service' ||
      Object.keys(services).some(key => !['sky', 'browser'].includes(key)) ||
      roots.length !== 1 || !path.isAbsolute(roots[0])) {
    throw new Error('Unsupported native diagnostic service mapping.');
  }
  const original = fs.realpathSync(path.join(roots[0],
    '@oai/sky/dist/project/cua/sky_js/src/service.js'));
  if (createHash('sha256').update(fs.readFileSync(original)).digest('hex') !== (windowsCapture || macReadiness ? '789e3daf847da27432a816f51493a0ad452f36b67b40b99713c87bf662adb07d' : REVIEWED_SERVICE)) {
    throw new Error('Native diagnostic service version has not been reviewed.');
  }
  const macClient = path.join(path.dirname(original), 'targets/mac/client.js');
  if (macReadiness) {
    for (const [leaf, expected] of [
      ['client.js', '71134f10354fe9f7be23a62df52789908a8592151685286a7965b297a81cef8f'],
      ['native-pipe.js', '51a1138a0f0d7f01fe5d4d0a4f0753c67b2c3f3ed55c7540c26d182274e116f4'],
      ['errors.js', '9dd27e4cf0ea4456b3ad472fab8cbbe093ad1184d0cb25a8c05e738ee00cfd43'],
    ]) if (createHash('sha256').update(fs.readFileSync(path.join(path.dirname(macClient), leaf))).digest('hex') !== expected)
      throw new Error('Native macOS transport version has not been reviewed.');
  }
  // Reviewed Windows clients preserve native get_window_state identity and raw frames.
  const reviewedWindowsClients = new Set([
    '617d8e6e18fdde25f06d4cba2c84c994e076e05f30a8c55d09e918401c48b171',
    '5e54867417cb120477455e069c2eb53b6513b8e076a06143d4d207cc8a293d95',
  ]);
  if (windowsCapture && !reviewedWindowsClients.has(createHash('sha256').update(fs.readFileSync(path.join(roots[0],
    '@oai/sky/dist/project/cua/sky_js/src/targets/windows/internal/computer_use_client_base.js'))).digest('hex'))) {
    throw new Error('Native Windows capture implementation has not been reviewed.');
  }
  const ownDirectory = (relative: string): string => {
    let current = home;
    for (const segment of relative.split('/')) {
      current = path.join(current, segment);
      if (!fs.existsSync(current)) fs.mkdirSync(current, { mode: 0o700 });
      const stat = fs.lstatSync(current);
      if (!stat.isDirectory() || stat.isSymbolicLink()) {
        throw new Error('Native diagnostic directory must not be a link.');
      }
    }
    return current;
  };
  const directory = ownDirectory(directoryName);
  const write = (file: string, contents: string) => {
    const fd = fs.openSync(file, fs.constants.O_WRONLY | fs.constants.O_CREAT |
      fs.constants.O_TRUNC | fs.constants.O_NOFOLLOW, 0o600);
    try { fs.writeFileSync(fd, contents); } finally { fs.closeSync(fd); }
  };
  const wrapper = path.join(directory, 'sky-service.mjs');
  const customerSky = macReadiness ? customerCodexMacSkyServiceSource(roots[0]) : undefined;
  write(wrapper, macReadiness ? customerSky ?? `import { handleRpc as original } from ${JSON.stringify(pathToFileURL(original).href)};
import { client } from ${JSON.stringify(pathToFileURL(macClient).href)};
${nativeMacTransportReadinessSource}
export async function handleRpc(input) {
  if (input?.type === 'setup' || input?.type === 'execute') await aglitMacStartupReady(client);
  return original(input);
}
` : windowsCapture ? WINDOWS_CAPTURE_SERVICE.replace('ORIGINAL_URL', JSON.stringify(pathToFileURL(original).href)) : `import { handleRpc as original } from ${JSON.stringify(pathToFileURL(original).href)};
import { homedir, userInfo } from 'node:os';
let count = 0;
export async function handleRpc(input) {
  const stamp = fields => {
    try {
      const result = globalThis.nodeRepl?.setResponseMeta?.({
        'aglit/nativeSkyDiagnosticsLoaded': true,
        ...(fields ? { 'aglit/nativeSkyStartupDiagnostic': fields } : {}),
      });
      if (result && typeof result.catch === 'function') result.catch(() => {});
    } catch { /* Observation must never replace the native result/error. */ }
  };
  try { const result = await original(input); stamp(); return result; }
  catch (error) {
    if (count++ < 8) {
      const messages = []; let cursor = error; const seen = new Set();
      for (let depth = 0; cursor && depth < 4 && !seen.has(cursor); depth++) {
        seen.add(cursor);
        if (typeof cursor.message === 'string') messages.push(cursor.message);
        cursor = cursor.cause;
      }
      const text = messages.join(' ');
      const fields = {
        senderUnauthenticated: /sender.*(?:not authenticated|unauthenticated)/i.test(text),
        versionMismatch: /version mismatch|incompatible.*version/i.test(text),
        pipeMissing: /ENOENT|no such file/i.test(text),
        permissionDenied: /EACCES|permission denied|operation not permitted/i.test(text),
        pipeClosed: /closed before response|unexpected EOF|pipe closed/i.test(text),
        timedOut: /timed out/i.test(text),
        bootstrapPortFailure: /bootstrap port/i.test(text),
        homeMatchesOsUser: homedir() === userInfo().homedir,
        nestedCausePresent: messages.length > 1,
      };
      stamp(fields);
      console.warn('[NativeSkyStartupDiagnostic] ' + JSON.stringify(fields));
    }
    throw error;
  }
}
`);
  env.NODE_REPL_TRUSTED_SERVICES = JSON.stringify({ ...services, sky: wrapper });
  env.NODE_REPL_TRUSTED_CODE_PATHS = [env.NODE_REPL_TRUSTED_CODE_PATHS, directory]
    .filter(Boolean).join(path.delimiter);
  const marketplace = path.join(directory, 'marketplace');
  const plugin = path.join(marketplace, 'plugins/unified-computer-use');
  ownDirectory(directoryName+'/marketplace/plugins/unified-computer-use/.codex-plugin');
  ownDirectory(directoryName+'/marketplace/.agents/plugins');
  write(path.join(plugin, '.codex-plugin/plugin.json'), manifestText);
  write(path.join(plugin, '.mcp.json'), JSON.stringify(mcp));
  const marketplacePath = path.join(marketplace, '.agents/plugins/marketplace.json');
  write(marketplacePath, JSON.stringify({ name: marketplaceName, plugins: [{
    name: 'unified-computer-use', source: { source: 'local', path: './plugins/unified-computer-use' },
  }] }));
  return { marketplacePath, ...(customerSky ? { customerCaptureConsent: true as const } : {}), config:
    `[marketplaces.${marketplaceName}]\nsource_type="local"\nsource=${JSON.stringify(marketplace)}\n` +
    '[plugins."unified-computer-use@openai-bundled"]\nenabled=false\n' +
    `[plugins."unified-computer-use@${marketplaceName}"]\nenabled=true\n` };
}
