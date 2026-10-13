import { createHash } from 'crypto';
import fs from 'fs';
import path from 'path';
import { pathToFileURL } from 'url';

// Diagnostic decorator only: the installed implementation receives the exact
// request, and its original result/error is returned without changing policy.
const REVIEWED_SERVICE = '5b2fa2f0e19c8401a9be8c71be17008d88049ab107972c1e4a5cb615f4ef5993';
export function prepareCodexSkyDiagnostics(source: string, home: string): {
  config: string; marketplacePath: string;
} {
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
  if (createHash('sha256').update(fs.readFileSync(original)).digest('hex') !== REVIEWED_SERVICE) {
    throw new Error('Native diagnostic service version has not been reviewed.');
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
  const directory = ownDirectory('aglit-native-sky-diagnostics');
  const write = (file: string, contents: string) => {
    const fd = fs.openSync(file, fs.constants.O_WRONLY | fs.constants.O_CREAT |
      fs.constants.O_TRUNC | fs.constants.O_NOFOLLOW, 0o600);
    try { fs.writeFileSync(fd, contents); } finally { fs.closeSync(fd); }
  };
  const wrapper = path.join(directory, 'sky-service.mjs');
  write(wrapper, `import { handleRpc as original } from ${JSON.stringify(pathToFileURL(original).href)};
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
  ownDirectory('aglit-native-sky-diagnostics/marketplace/plugins/unified-computer-use/.codex-plugin');
  ownDirectory('aglit-native-sky-diagnostics/marketplace/.agents/plugins');
  write(path.join(plugin, '.codex-plugin/plugin.json'), manifestText);
  write(path.join(plugin, '.mcp.json'), JSON.stringify(mcp));
  const marketplacePath = path.join(marketplace, '.agents/plugins/marketplace.json');
  write(marketplacePath, JSON.stringify({ name: 'aglit-native-sky-diag', plugins: [{
    name: 'unified-computer-use', source: { source: 'local', path: './plugins/unified-computer-use' },
  }] }));
  return { marketplacePath, config:
    `[marketplaces.aglit-native-sky-diag]\nsource_type="local"\nsource=${JSON.stringify(marketplace)}\n` +
    '[plugins."unified-computer-use@openai-bundled"]\nenabled=false\n' +
    '[plugins."unified-computer-use@aglit-native-sky-diag"]\nenabled=true\n' };
}
