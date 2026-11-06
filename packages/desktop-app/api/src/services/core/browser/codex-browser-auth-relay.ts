import { nativeBrowserDiscoveryReadinessSource } from '../native-startup-readiness-source';
import { customerCodexMacSkyServiceSource } from '../desktop/codex-sky-diagnostics';
import { usesCustomerDevelopmentCodexAccount } from '../../provider/customer-development-codex-account';
import { createHash } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { pathToFileURL } from 'url';

// Reviewed installed bundles only. A native update must be reviewed before its
// authentication callsites can be adapted; never learn a hash from configuration.
const SUPPORTED_SERVICES: Record<string, { identity: string; site: string; managedHeaders?: string; attach?: string }> = {
  '64b3e6758957d209c58755c9d198237021124f14060b14edb4f9b74288851667': {
    identity: 't.fetch("https://chatgpt.com/backend-api/aura/identity",{signal:AbortSignal.timeout(1e4)})',
    site: 'async fetchBlocked(e,r){let n=await BI(e,r.endpoint,{method:"GET"});',
  },
  '8c83e93bdca10cdffa9f7af80db7775ddf1d993186dbf4b8b3d32d11e9bd9666': {
    identity: 't.fetch("https://chatgpt.com/backend-api/aura/identity",{signal:AbortSignal.timeout(1e4)})',
    site: 'async fetchBlocked(e,r){let n=await zk(e,r.endpoint,{method:"GET"});',
  },
  // Store-signed Windows app 26.1007.9446.0 / plugin 26.1007.71326.
  // Keep this driver's managed-header validation and version negotiation.
  'be80dd92f34c1c912f2061bcedbc366fd422190f80077e90a7b63c873f6ff3f3': {
    identity: 't.fetch("https://chatgpt.com/backend-api/aura/identity",{signal:AbortSignal.timeout(1e4)})',
    site: 'async fetchBlocked(e,r){let n=await eR(e,r.endpoint,{method:"GET"});',
    managedHeaders: 'this.clientInfo.requestHeadersVersion===1&&(o.request_headers=rC(s??[]),',
  },
  // Installed macOS unified plugin 26.1013.40934. Its native managed-header
  // policy replaces the older account-backed request-header feature lookup.
  '44594ea0a8238c09dfb46e28acdd610e5053a05011047e1c78fb98f210195a4e': {
    identity: 't.fetch("https://chatgpt.com/backend-api/aura/identity",{signal:AbortSignal.timeout(1e4)})',
    site: 'async fetchBlocked(e,r){let n=await sR(e,r.endpoint,{method:"GET"});',
    managedHeaders: 'this.clientInfo.requestHeadersVersion===1&&(o.request_headers=uC(s??[]),',
  },
  // Verified official macOS Codex 26.1016.51333. Identity now uses the
  // vendor's configured backend base; retain its managed-header validation.
  '3b3fdb19a1f4642898e2bf974f8ff98767d453fd4500cf2e89415720b1e36ad4': {
    identity: 'e.fetch(`${hp(e)}/aura/identity`,{signal:AbortSignal.timeout(1e4)})',
    site: 'async fetchBlocked(t,r){let n=await $D(t,r.endpoint,{method:"GET"});',
    managedHeaders: 'this.clientInfo.requestHeadersVersion===1&&(o.request_headers=HE(s??[]),',
  },
  // Verified Store app 26.1021.2667.0 / plugin 26.1021.22027.
  '97f898d95ed976cbf5f724ad9b2b203d93a0d0a5e02b1bc3e57e2cf06e55f811': {
    identity: 'e.fetch(`${As(e)}/aura/identity`,{signal:AbortSignal.timeout(1e4)})',
    site: 'async fetchBlocked(t,r){let n=await pf(t,r.endpoint,{method:"GET"});',
    managedHeaders: 'this.clientInfo.requestHeadersVersion===1&&(o.request_headers=GE(s??[]),',
  },
  // Store app 26.1023.6123.0 / plugin 26.1023.50603. The reviewed identity,
  // site-status and managed-header guards retain their existing contracts.
  '0c1cb5b13bbe6ae70cea751740e537885a12d53cd076c864cd9154ef6e86e3bb': {
    identity: 'e.fetch(`${Is(e)}/aura/identity`,{signal:AbortSignal.timeout(1e4)})',
    site: 'async fetchBlocked(t,r){let n=await mf(t,r.endpoint,{method:"GET"});',
    managedHeaders: 'this.clientInfo.requestHeadersVersion===1&&(o.request_headers=zE(s??[]),',
    attach: 'if(await this.api.attach(r,await this.readNetworkPolicy()),await this.enableFocusEmulation(r,n)',
  },

};

type LocalOptions = { source: string; home: string; affinityId: string };
type RelayOptions = LocalOptions & { proxyBaseUrl: string;
  customerHeaders?: Readonly<{ authorization: string; 'x-aglit-session-id': string; 'x-aglit-guest-session-id': string }> };

function object(value: unknown, label: string): Record<string, any> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`Invalid native browser ${label}.`);
  }
  return value as Record<string, any>;
}

function replaceOnce(source: string, before: string, after: string): string {
  if (source.split(before).length !== 2) {
    throw new Error('Installed native browser authentication contract changed.');
  }
  return source.replace(before, after);
}

function localRelayOrigin(value: string): string {
  const url = new URL(value);
  if (url.protocol !== 'http:' || !['127.0.0.1', '[::1]'].includes(url.hostname) ||
    !url.port || url.username || url.password || url.search || url.hash ||
    !['/', '/v1', '/v1/', '/backend-api/codex', '/backend-api/codex/'].includes(url.pathname)) {
    throw new Error('Native browser relay requires the configured device-local signed proxy.');
  }
  return url.origin;
}

/** Runs inside the native trusted service, never inside caller JavaScript. It
 * transports genuine upstream responses; native identity/policy parsing stays
 * in the reviewed native implementation. No credential enters this module. */
function relaySource(origin: string, sessionId: string, customerHeaders?: RelayOptions['customerHeaders']): string {
  return `import { request as aglitNativeRelayRequest } from 'node:http';
const aglitNativeRelayOrigin = ${JSON.stringify(origin)};
const aglitNativeRelaySession = ${JSON.stringify(sessionId)};
const aglitCustomerRelayHeaders = ${JSON.stringify(customerHeaders ?? {})};
async function aglitNativeAuraFetch(input, init = {}) {
  const url = new URL(input);
  const identity = url.pathname === '/backend-api/aura/identity';
  const site = url.pathname === '/backend-api/aura/site_status';
  if (url.origin !== 'https://chatgpt.com' || url.username || url.password || url.hash ||
      (!identity && !site) || Object.keys(init).some(key => !['method', 'signal'].includes(key)) ||
      (init.method !== undefined && init.method !== 'GET')) {
    throw new Error('Unsupported native browser relay request.');
  }
  const keys = Array.from(url.searchParams.keys());
  if ((identity && keys.length) || new Set(keys).size !== keys.length ||
      keys.some(key => !['site_url', 'url_request_source', 'conversation_id', 'turn_id'].includes(key)) ||
      (site && (!url.searchParams.get('site_url') || !url.searchParams.get('url_request_source'))) ||
      url.href.length > 32768) throw new Error('Invalid native browser relay query.');
  if (site) {
    const requested = url.searchParams.get('site_url');
    const target = new URL(requested);
    if (requested.length > 8192 || !['http:', 'https:'].includes(target.protocol) ||
        target.username || target.password || target.hash ||
        !/^codex_browser_use(?::[a-zA-Z0-9_-]{1,64})?$/.test(url.searchParams.get('url_request_source'))) {
      throw new Error('Invalid native browser site-status request.');
    }
    for (const key of ['conversation_id', 'turn_id']) {
      if (url.searchParams.has(key) && !/^[a-zA-Z0-9_-]{1,128}$/.test(url.searchParams.get(key))) {
        throw new Error('Invalid native browser request attribution.');
      }
    }
  }
  if (init.signal?.aborted) throw new Error('Native browser relay cancelled.');
  return await new Promise((resolve, reject) => {
    let settled = false, size = 0;
    const chunks = [];
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      init.signal?.removeEventListener('abort', abort);
      error ? reject(error) : resolve(value);
    };
    const request = aglitNativeRelayRequest(new URL(url.pathname + url.search, aglitNativeRelayOrigin), {
      method: 'GET', headers: { ...aglitCustomerRelayHeaders, 'x-aglit-session-id': aglitNativeRelaySession,
        'accept': 'application/json', 'accept-encoding': 'identity',
        'user-agent': 'Aglit-Native-Browser/1.0' },
    }, response => {
      response.on('data', chunk => {
        size += chunk.length;
        if (size > 1048576) request.destroy(new Error('Native browser relay response is too large.'));
        else chunks.push(chunk);
      });
      response.on('error', error => finish(error));
      response.on('aborted', () => finish(new Error('Native browser relay response was interrupted.')));
      response.on('end', () => {
        try {
          const status = response.statusCode ?? 502;
          const headers = [];
          for (let index = 0; index < response.rawHeaders.length; index += 2) {
            headers.push([response.rawHeaders[index], response.rawHeaders[index + 1]]);
          }
          finish(null, new Response([204, 205, 304].includes(status) ? null : Buffer.concat(chunks), {
            status, statusText: response.statusMessage ?? '', headers,
          }));
        } catch (error) { finish(error); }
      });
    });
    const abort = () => request.destroy(new Error('Native browser relay cancelled.'));
    const deadline = setTimeout(() => request.destroy(new Error('Native browser relay timed out.')), 10000);
    request.on('error', error => finish(error));
    init.signal?.addEventListener('abort', abort, { once: true });
    if (init.signal?.aborted) abort();
    request.end();
  });
}
`;
}

function writeOwnedFile(file: string, contents: string): void {
  // O_NOFOLLOW also rejects a dangling link and closes the check/write race.
  const descriptor = fs.openSync(file, fs.constants.O_WRONLY | fs.constants.O_CREAT |
    fs.constants.O_TRUNC | fs.constants.O_NOFOLLOW, 0o600);
  try { fs.writeFileSync(descriptor, contents); }
  finally { fs.closeSync(descriptor); }
}

function ownedDirectory(root: string, relative: string): string {
  let current = root;
  for (const segment of relative.split('/')) {
    current = path.join(current, segment);
    if (!fs.existsSync(current)) fs.mkdirSync(current, { mode: 0o700 });
    const stat = fs.lstatSync(current);
    if (!stat.isDirectory() || stat.isSymbolicLink()) {
      throw new Error('Native browser adapter directory must not be a symbolic link.');
    }
  }
  return current;
}

function verifyInlineLifecycleHooks(manifest: Record<string, any>): void {
  // Do not copy an unresolved external hook/script or asset reference into the
  // owned plugin. The two reviewed versions contain only these inline MCP hooks.
  if (Object.keys(manifest).some(key => !['name', 'version', 'description', 'mcpServers', 'hooks'].includes(key))) {
    throw new Error('Installed native plugin has unsupported additional resources.');
  }
  const wrapper = object(manifest.hooks, 'lifecycle hooks');
  if (Object.keys(wrapper).some(key => key !== 'hooks')) throw new Error('Unsupported native lifecycle hook resource.');
  const hooks = object(wrapper.hooks, 'lifecycle events');
  if (Object.keys(hooks).length !== 3 ||
    Object.keys(hooks).some(key => !['Stop', 'Interrupt', 'SubagentStop'].includes(key))) {
    throw new Error('Unsupported native lifecycle events.');
  }
  for (const groups of Object.values(hooks)) {
    if (!Array.isArray(groups) || groups.length !== 1) throw new Error('Unsupported native lifecycle hook group.');
    const group = object(groups[0], 'lifecycle hook group');
    if (Object.keys(group).some(key => key !== 'hooks') || !Array.isArray(group.hooks) || group.hooks.length !== 1) {
      throw new Error('Unsupported native lifecycle hook group.');
    }
    const hook = object(group.hooks[0], 'lifecycle hook');
    if (Object.keys(hook).some(key => !['type', 'server', 'tool', 'input'].includes(key)) ||
      hook.type !== 'mcp_tool' || hook.server !== 'cua_repl' || hook.tool !== 'turn_ended') {
      throw new Error('Native lifecycle hooks must use the original inline cleanup tool.');
    }
    const input = object(hook.input, 'lifecycle input');
    if (Object.keys(input).some(key => !['hook_event_name', 'session_id', 'turn_id'].includes(key)) ||
      input.hook_event_name !== '${hook_event_name}' || input.turn_id !== '${turn_id}' ||
      !['${session_id}', '${employee_id}'].includes(input.session_id)) {
      throw new Error('Unsupported native lifecycle input.');
    }
  }
}

/** Build a session-owned plugin from preinstalled metadata, preserving native
 * lifecycle hooks and all MCP settings except the browser implementation path.
 * Options are backend-owned; no tool input may choose paths, hashes or origins. */
export function prepareCodexBrowserAuthRelay(options: RelayOptions): { config: string; marketplacePath: string; customerCaptureConsent?: true } {
  return prepareNativeBrowser(options, false);
}

/** Reuse the installed native driver without account-backed telemetry or proxy
 * identity. Native origin approvals, denied URLs and input policy stay intact. */
export function prepareCodexBrowserLocalRuntime(options: LocalOptions): { config: string; marketplacePath: string; customerCaptureConsent?: true } {
  return prepareNativeBrowser(options, true);
}

export function prepareCustomerDevelopmentBrowserRuntime(options: LocalOptions): { config: string; marketplacePath: string; customerCaptureConsent?: true } {
  if (!usesCustomerDevelopmentCodexAccount()) throw Error('Original customer development account required');
  return prepareNativeBrowser(options, true, true);
}

function prepareNativeBrowser(options: LocalOptions | RelayOptions, local: boolean, account = false): { config: string; marketplacePath: string; customerCaptureConsent?: true } {
  if (Object.keys(options).some(key => !(local ? ['source', 'home', 'affinityId'] : ['source', 'home', 'affinityId', 'proxyBaseUrl', 'customerHeaders']).includes(key)) ||
    !path.isAbsolute(options.source) || !path.isAbsolute(options.home) ||
    !/^nb1_[0-9]{13}_[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(options.affinityId)) throw new Error('Invalid native browser relay configuration.');
  const relay = local ? undefined : options as RelayOptions;
  const origin = relay ? localRelayOrigin(relay.proxyBaseUrl) : undefined;
  if (relay?.customerHeaders && (Object.keys(relay.customerHeaders).sort().join(',') !== 'authorization,x-aglit-guest-session-id,x-aglit-session-id' ||
      !/^Bearer [a-f0-9]{64}$/.test(relay.customerHeaders.authorization) ||
      relay.customerHeaders['x-aglit-session-id'] !== relay.affinityId ||
      !/^[A-Za-z0-9._-]{1,128}$/.test(relay.customerHeaders['x-aglit-guest-session-id'])))
    throw new Error('Invalid private customer browser authorization');
  if (!account) try {
    fs.lstatSync(path.join(options.home, 'auth.json'));
    throw new Error('Managed browser runtime must not contain native credentials.');
  } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  const bundled = path.join(options.source, '.tmp/bundled-marketplaces/openai-bundled');
  const manifestPath = path.join(bundled, 'plugins/unified-computer-use/.codex-plugin/plugin.json');
  const manifestText = fs.readFileSync(manifestPath, 'utf8');
  const manifest = object(JSON.parse(manifestText), 'plugin manifest');
  if (manifest.name !== 'unified-computer-use' || typeof manifest.version !== 'string' ||
    !/^\d+(?:\.\d+){2}$/.test(manifest.version) || manifest.mcpServers !== './.mcp.json') {
    throw new Error('Unsupported installed native browser plugin manifest.');
  }
  verifyInlineLifecycleHooks(manifest);
  const installed = path.join(options.source, 'plugins/cache/openai-bundled/unified-computer-use', manifest.version);
  const mcp = object(JSON.parse(fs.readFileSync(path.join(installed, '.mcp.json'), 'utf8')), 'MCP configuration');
  const servers = object(mcp.mcpServers, 'MCP servers');
  if (Object.keys(mcp).some(key => key !== 'mcpServers') || Object.keys(servers).some(key => key !== 'cua_repl')) {
    throw new Error('Unexpected installed native browser MCP server.');
  }
  const server = object(servers.cua_repl, 'MCP server');
  const allowed = ['command', 'args', 'enabled', 'enabled_tools', 'omit_tools_from', 'startup_timeout_sec', 'tools', 'env_vars', 'env'];
  const args = server.args;
  const accessPreload = path.join(installed, 'require-browser-access.mjs');
  // Preserve the installed vendor's access initializer. Only this reviewed preload
  // beside the admitted plugin may precede the absolute REPL entry point.
  const hasAccessPreload = Array.isArray(args) && args.length === 3 &&
    args[0] === '--import' && args[1] === pathToFileURL(accessPreload).href &&
    typeof args[2] === 'string' && path.isAbsolute(args[2]) &&
    fs.realpathSync(accessPreload) === path.join(fs.realpathSync(installed), 'require-browser-access.mjs') &&
    fs.readFileSync(accessPreload, 'utf8').trim() === 'process.env.BROWSER_USE_ACCESS_EXECUTOR_ID ??= "";';
  const hasDirectEntry = Array.isArray(args) && args.length === 1 &&
    typeof args[0] === 'string' && path.isAbsolute(args[0]);
  if (Object.keys(server).some(key => !allowed.includes(key)) || server.enabled !== true ||
    typeof server.command !== 'string' || !path.isAbsolute(server.command) ||
    (!hasDirectEntry && !hasAccessPreload)) {
    throw new Error('Unsupported installed native browser MCP command.');
  }
  const env = object(server.env, 'MCP environment');
  if (Object.values(env).some(value => typeof value !== 'string')) throw new Error('Invalid native MCP environment.');
  for (const key of ['NODE_REPL_TRUSTED_SERVICES', 'NODE_REPL_NODE_MODULE_DIRS', 'NODE_REPL_TRUSTED_CODE_PATHS']) {
    if (typeof env[key] !== 'string' || !env[key]) throw new Error('Missing native browser service configuration.');
  }
  const services = object(JSON.parse(env.NODE_REPL_TRUSTED_SERVICES), 'trusted services');
  if (services.browser !== '@oai/browser-desktop/service' || services.sky !== '@oai/sky/service' ||
    Object.keys(services).some(key => !['browser', 'sky'].includes(key))) {
    throw new Error('Unsupported installed native browser service mapping.');
  }
  const moduleRoots = env.NODE_REPL_NODE_MODULE_DIRS.split(path.delimiter).filter(Boolean);
  if (moduleRoots.length !== 1 || !path.isAbsolute(moduleRoots[0])) throw new Error('Invalid native browser module root.');
  const servicePath = fs.realpathSync(path.join(moduleRoots[0], '@oai/browser-desktop/scripts/browser-service.mjs'));
  const original = fs.readFileSync(servicePath, 'utf8');
  const hash = createHash('sha256').update(original).digest('hex');
  const supported = SUPPORTED_SERVICES[hash];
  if (!supported) throw new Error('Installed native browser version has not been reviewed for device authentication.');
  let adapted: string;
  if (account) {
    // Original vendor authentication and site policy use the Host-approved account.
    adapted = original;
  } else if (local) {
    const headerPolicy = /async function ([A-Za-z_$][A-Za-z0-9_$]*)\(\)\{if\(([A-Za-z_$][A-Za-z0-9_$]*)==null\)throw new Error\("Browser request-header policy requires caller identity\."\);return await \2,[A-Za-z_$][A-Za-z0-9_$]*\("codex_browser_use_agent_request_header"\)\}/g;
    if (supported.managedHeaders) {
      if (original.split(supported.managedHeaders).length !== 2 ||
          Array.from(original.matchAll(headerPolicy)).length !== 0 ||
          !original.includes('This browser requires managed request headers. Update the browser extension before continuing.') ||
          !original.includes('Invalid request_headers policy.')) {
        throw new Error('Native browser managed request-header contract changed.');
      }
    } else if (Array.from(original.matchAll(headerPolicy)).length !== 1) {
      throw new Error('Native browser request-header contract changed.');
    }
    // Always identify automated requests; never fabricate an upstream identity.
    adapted = supported.managedHeaders ? original
      : original.replace(headerPolicy, (_match, name: string) => `async function ${name}(){return!0}`);
    // Cold attachment can race Chrome's document initialization. Wait only at
    // attachment creation, never retry or replay a page action. Three independent
    // Mike guest probes passed page reading/capture/cleanup with this bound.
    const attach = supported.attach ?? 'if(await this.api.attach(r),await this.enableFocusEmulation(r,n)';
    adapted = replaceOnce(adapted, attach,
      attach.replace('if(await ', 'if(await new Promise(resolve=>setTimeout(resolve,250)),await '));
    env.BROWSER_USE_DISABLE_AMBIENT_NETWORK = '1';
    for (const key of ['BROWSER_USE_SECURITY_MODE', 'OPENAI_API_KEY', 'CODEX_ACCESS_TOKEN']) {
      if (env[key]) throw new Error('Native local browser environment must preserve permissions and omit credentials.');
    }
  } else {
    adapted = replaceOnce(original, supported.identity,
      'aglitNativeAuraFetch("https://chatgpt.com/backend-api/aura/identity",{signal:AbortSignal.timeout(1e4)})');
    adapted = replaceOnce(adapted, supported.site,
      'async fetchBlocked(e,r){let n=await aglitNativeAuraFetch(r.endpoint,{method:"GET"});');
  }
  if (hash === '3b3fdb19a1f4642898e2bf974f8ff98767d453fd4500cf2e89415720b1e36ad4') {
    // Exact reviewed macOS browser entry. Keep discovery inside the vendor's
    // original session/turn authorization; only its read-only lookups may wait.
    adapted = replaceOnce(adapted, 'export{ylt as classifyError,blt as handleRpc};',
      nativeBrowserDiscoveryReadinessSource +
      'async function aglitBrowserReadyRpc(input){return aglitBrowserDiscoveryReady(blt,input)}' +
      'export{ylt as classifyError,aglitBrowserReadyRpc as handleRpc};');
  }
  // This reviewed Windows driver reports instance identity for page actions,
  // but omits it from read-only results. Retain the actual admitted native
  // context in those receipts; never infer identity or synthesize page input
  // merely to obtain preview metadata. Authentication/command guards stay intact.
  const receiptCall = hash==='97f898d95ed976cbf5f724ad9b2b203d93a0d0a5e02b1bc3e57e2cf06e55f811' ? 'hl'
    : hash==='0c1cb5b13bbe6ae70cea751740e537885a12d53cd076c864cd9154ef6e86e3bb' ? 'bl' : undefined;
  if(process.platform==='win32'&&receiptCall){
    adapted=replaceOnce(adapted,
      `${receiptCall}(o,Ie,{browserId:M.browserId,browserFamily:M.clientInfo.family,params:O})`,
      `${receiptCall}(o,Ie,{browserId:M.browserId,browserFamily:M.clientInfo.family,extensionInstanceId:M.clientInfo.metadata?.extensionInstanceId,params:O})`);
    adapted=replaceOnce(adapted,
      `${receiptCall}(l.runtime,l.backend,{...u,cloudBrowserHandoff:s?.cloudBrowserHandoff,currentUrl:l.currentUrl,params:l.params})`,
      `${receiptCall}(l.runtime,l.backend,{...u,extensionInstanceId:l.context.clientInfo.metadata?.extensionInstanceId,cloudBrowserHandoff:s?.cloudBrowserHandoff,currentUrl:l.currentUrl,params:l.params})`);
    adapted=replaceOnce(adapted,
      `${receiptCall}(o,Wr,{browserId:Xe.id,browserFamily:Xe.info.family})`,
      `${receiptCall}(o,Wr,{browserId:Xe.id,browserFamily:Xe.info.family,extensionInstanceId:Xe.info.metadata?.extensionInstanceId})`);
  }
  // The reviewed six references resolve WASM and documentation beside the vendor
  // source. Keep that asset base while leaving the vendor source untouched.
  if (adapted.split('import.meta.url').length !== 7) throw new Error('Native browser asset contract changed.');
  adapted = adapted.split('import.meta.url').join(JSON.stringify(pathToFileURL(servicePath).href));
  const directory = ownedDirectory(options.home, account ? 'aglit-native-browser-account' : local ? 'aglit-native-browser-local' : 'aglit-native-browser-relay');
  const generatedService = path.join(directory, 'browser-service.mjs');
  writeOwnedFile(generatedService, (local ? '' : relaySource(origin!, options.affinityId, relay?.customerHeaders)) + adapted);
  env.CODEX_HOME = options.home;
  const skySource = customerCodexMacSkyServiceSource(moduleRoots[0]);
  const skyService = path.join(directory, 'sky-service.mjs');
  if (skySource) writeOwnedFile(skyService, skySource);
  env.NODE_REPL_TRUSTED_SERVICES = JSON.stringify({ ...services, browser: generatedService,
    ...(skySource ? { sky: skyService } : {}) });
  env.NODE_REPL_TRUSTED_CODE_PATHS = [env.NODE_REPL_TRUSTED_CODE_PATHS, directory].filter(Boolean).join(path.delimiter);
  const marketplace = path.join(directory, 'marketplace');
  const plugin = path.join(marketplace, 'plugins/unified-computer-use');
  ownedDirectory(directory, 'marketplace/plugins/unified-computer-use/.codex-plugin');
  ownedDirectory(directory, 'marketplace/.agents/plugins');
  writeOwnedFile(path.join(plugin, '.codex-plugin/plugin.json'), manifestText);
  writeOwnedFile(path.join(plugin, '.mcp.json'), JSON.stringify(mcp));
  writeOwnedFile(path.join(marketplace, '.agents/plugins/marketplace.json'), JSON.stringify({
    name: 'aglit-native', plugins: [{ name: 'unified-computer-use',
      source: { source: 'local', path: './plugins/unified-computer-use' } }],
  }));
  const config = `[marketplaces.aglit-native]\nsource_type="local"\nsource=${JSON.stringify(marketplace)}\n` +
    '[plugins."unified-computer-use@openai-bundled"]\nenabled=false\n' +
    '[plugins."unified-computer-use@aglit-native"]\nenabled=true\n';
  return { config, marketplacePath: path.join(marketplace, '.agents/plugins/marketplace.json'),
    ...(skySource ? { customerCaptureConsent: true as const } : {}) };
}
