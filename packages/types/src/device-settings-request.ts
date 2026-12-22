/** One Employee Settings call that a phone makes on another verified computer. */
export interface DeviceSettingsRequest {
  method: string;
  /** Path below the remote-access API prefix, without a query. */
  path: string;
  teamId?: string;
  body?: unknown;
}

const settingsRoutes = new Map([
  ['GET', /^\/agents(?:\/[^/]+(?:\/(?:passwords|memories))?)?$/],
  ['POST', /^\/agents\/[^/]+\/passwords$/],
  ['PUT', /^\/agents\/[^/]+\/memories\/(?:overall|apps\/[^/]+\/[^/]+|websites\/[^/]+)$/],
  ['DELETE', /^\/agents\/[^/]+\/memories\/(?:overall|apps\/[^/]+\/[^/]+|websites\/[^/]+)$/],
]);
// Posted for privacy, but they change nothing.
const passwordReads = ['reveal', 'download_file'];
const settingsTools = new Map([
  ['p1_system', {
    read: ['get_device_metadata', 'get_agent_settings', 'model_proxy_read'],
    write: ['update_agent_settings', 'update_agent_hints', 'model_proxy'],
  }],
  ['p1_employee', {
    read: ['discover_devices', 'list_device_interfaces'],
    write: ['attach_device', 'detach_device', 'register_device', 'set_device_description', 'restart_vm'],
  }],
]);
// Never 'credentials': provider keys stay on the computer that owns them.
const modelReads = ['catalog', 'discover', 'discover_local'];
const modelWrites = ['select', 'save', 'provider_login'];
// Dot segments and encoded separators could reach another route after URL normalization.
const unsafePath = /[^a-z0-9/._~!$&'()*+,;=:@%-]|%(?:00|2e|2f|5c)|\/\.{1,2}(?:\/|$)/i;

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};

function settingsToolAccess(body: unknown): 'read' | 'write' | null {
  const call = record(body);
  const params = record(call.params);
  const args = record(params.arguments);
  const actions = settingsTools.get(String(params.name));
  if (!actions || call.method !== 'tools/call' || args.__userInitiated !== true ||
      record(call._meta).source !== 'user') return null;
  const action = String(args.action);
  const modelAction = String(args.model_action);
  if (action === 'model_proxy_read' && !modelReads.includes(modelAction)) return null;
  if (action === 'model_proxy' && !modelWrites.includes(modelAction)) return null;
  return actions.read.includes(action) ? 'read' : actions.write.includes(action) ? 'write' : null;
}

/** The closed list of calls behind Employee Settings; null for anything else. */
export function deviceSettingsAccess({ method, path, teamId, body }: DeviceSettingsRequest): 'read' | 'write' | null {
  if (unsafePath.test(path)) return null;
  if (teamId !== undefined && (!path.endsWith('/passwords') || !/^[a-z0-9._:-]{1,128}$/i.test(teamId))) return null;
  if (method === 'POST' && path === '/tools/execute') return settingsToolAccess(body);
  if (!settingsRoutes.get(method)?.test(path)) return null;
  return method === 'GET' || (method === 'POST' && passwordReads.includes(String(record(body).action))) ? 'read' : 'write';
}
