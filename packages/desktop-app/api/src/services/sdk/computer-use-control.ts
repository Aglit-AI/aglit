import { computerControlFields, executeComputerCatalogControl, validateComputerControlFields, vmCliControlFields } from '../computers/control';

// This dispatcher is called ONLY after the existing native SDK handshake. It is
// deliberately absent from RouteRegistry, HTTP and remote/tool discovery.
export const COMPUTER_USE_CONTROL_PATH = '/computer-use/control';
type AccessOwnerCheck = (owner: { userId: string; deviceId?: string }) => Promise<void>;
type NativeAccessControl = (body: unknown, check?: AccessOwnerCheck) => Promise<unknown>;
type NativeControl = (input: Record<string, string>, permissionSignal?: AbortSignal) => Promise<unknown>;
type State = {
  accessControl?: NativeAccessControl;
  nativeControl?: NativeControl;
  vmCliControl?: NativeControl;
  miniComputerControl?: NativeControl;
  commandTail: Promise<unknown>;
  changingVm?: boolean;
  retiring: boolean;
};
// API and Electron entrypoints can be bundled separately in the same process.
const registry = globalThis as typeof globalThis & { __aglitComputerUseControlV1?: State };
const state = registry.__aglitComputerUseControlV1 ??= { commandTail: Promise.resolve(), retiring: false };

export function registerComputerUseAccessControl(handler: NativeAccessControl): void {
  state.accessControl = handler;
}

export function enableNativeComputerUseAccess(requireTwoFactor: boolean, check: AccessOwnerCheck): Promise<unknown> {
  if (!state.accessControl) throw Error('The local Remote Control setting is unavailable.');
  return state.accessControl({ enableAnywhereAccess: true, ...(requireTwoFactor ? { requireTwoFactor: true } : {}) }, check);
}

export function registerVmCliNativeControl(handler: NativeControl): void {
  state.vmCliControl = handler;
}

export function registerComputerUseNativeControl(handler: NativeControl): void {
  state.nativeControl = handler;
}
/** Account, registration and team actions every computer runs from its own runtime
 * (electron/computer-account-control.ts), on this machine and on a VM computer. */
export const COMPUTER_ACCOUNT_ACTIONS: readonly string[] = ['login', 'account-server', 'account-sign-out', 'account-reset', 'register-local-device', 'enable', 'disable', 'project-sync', 'enroll-client',
  'open-teams', 'teams', 'register-team', 'enroll-team', 'remote-codes'];
export function registerMiniComputerNativeControl(handler: NativeControl):void {
  if (!process.argv.includes('--aglit-mini-computer-cli') || process.env.AGLIT_LOCAL_GUEST !== '1')
    throw Error('Original CLI mini computer runtime required');
  state.miniComputerControl = handler;
}

/** Only the initialized native guest, never an arbitrary process with a guest flag. */
export function hasMacGuestProjectControl(): boolean {
  return process.platform === 'darwin' && Boolean(state.miniComputerControl) &&
    process.env.AGLIT_LOCAL_GUEST === '1' && process.argv.includes('--aglit-mini-computer-cli');
}

export function validateComputerUseInput(value: unknown): Record<string, string> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid Computer Use command');
  const input = value as Record<string, string>;
  const fields: Record<string, string[]> = {
    ...computerControlFields,
    ...vmCliControlFields,
    'projects-mount-source': ['project_id', 'foreground', 'challenge_id', 'code'], 'projects-list': ['teamId'], 'projects-register': ['path','name','teamId'], 'projects-rename': ['path','name','teamId'], 'projects-remove': ['path','teamId'],
    'capture-display': [],
    'devices-list': [], 'devices-verify': ['device_id', 'challenge_id', 'code'],
    'devices-discover': [], 'devices-attached': [], 'devices-interfaces': [],
    'devices-attach': ['device_id'], 'devices-detach': ['device_id'], 'devices-register': ['registration'],
    'ssh-discover': [], 'ssh-status': [], 'ssh-configure': ['enabled'], 'ssh-connect': ['device_id', 'identity_fingerprint', 'challenge_id', 'code', 'purpose', 'project_id', 'foreground'],
    'ssh-exchange': ['tunnel_id', 'sequence', 'data', 'eof', 'wake', 'wide_read'], 'ssh-close': ['tunnel_id'],
    'application-status': [], 'application-prepare': ['archive_sha256'], 'application-activate': ['archive_sha256'], 'application-accept': ['source'],
    'update-status': [], 'remote-codes': [], 'update-prepare': [], 'update-accept': [], status: ['repair_activity', 'continuity'], 'transport-status': [], 'open-web': ['environment', 'browser'], 'open-console': ['environment', 'employee_id', 'device_id', 'browser'], login: ['provider_id','email','code'], 'account-server':['operation','server_url','provider_id'], 'account-sign-out': [], 'account-reset': [], 'pipelines-list': [], 'pipelines-cli-acceptance': ['run_id','source'], 'pipelines-init': ['repository_url','branch'], permissions: ['permission'], providers: [], 'browser-setup': [], 'browser-status': [], configure: ['name', 'teamId', 'provider', 'model_connection_id', 'model_id'], window: ['mode'],
    'models-list': ['local_only'], 'models-setup': ['connection_id', 'provider', 'model_id'], 'models-import': ['provider_id','home','name'], 'models-proxying': ['enabled'], 'models-login': ['provider_id','reauth'], 'models-login-status': ['provider_id','attempt_id'], 'models-register': ['device_id','name','identity_fingerprint','challenge_id','code'],
    'models-grant': ['connection_id','device_id','identity_fingerprint'], 'models-revoke': ['connection_id','device_id','identity_fingerprint'],
    'models-prefer': ['connection_id'], 'models-remove': ['connection_id'], 'models-publish': ['connection_id','model_id','published'], 'models-unpublish-all': [],
    'models-test': ['connection_id', 'model_id', 'harness'],
    'register-local-device': [], 'project-sync': ['enabled'], 'enroll-client': [], enable: ['requireTwoFactor'], 'host-access-grant': ['grant', 'signature'], disable: ['expectedDeviceId'], teams: ['expectedDeviceId'], 'open-teams': [], 'register-team': ['teamId', 'sourceTeamId', 'deviceId', 'accountEmail'],
    'enroll-team': ['teamId', 'codes'], pipelines: [], 'open-pipelines': [], uninstall: [],
  };
  if (typeof input.action !== 'string' || !Object.hasOwn(fields, input.action) || Object.keys(input).some(key => key !== 'action' && !fields[input.action].includes(key)))
    throw new Error('Unknown Computer Use command or field');
  if (Object.hasOwn(vmCliControlFields, input.action) && Object.values(input).some(value => typeof value !== 'string'))
    throw Error('VM command fields must be strings.');
  if (Object.hasOwn(computerControlFields, input.action)) validateComputerControlFields(input);
  if (input.action.startsWith('devices-') && !['devices-list', 'devices-verify'].includes(input.action)) {
    const { deviceRequest } = require('../../../../../cli/src/devices.cjs');
    const { validateGeneratedToolInput } = require('../tool/tool-input-schema-validation');
    if (!validateGeneratedToolInput('p1_employee', deviceRequest(input)).ok)
      throw Error('Invalid employee device input');
  }
  if (['projects-register','projects-rename','projects-remove'].includes(input.action) && (typeof input.path !== 'string' || !input.path || input.path.length > 4096 || /[\u0000\r\n]/.test(input.path))) throw Error('A project directory is required');
  if (input.action === 'projects-mount-source' &&
      (typeof input.project_id !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(input.project_id) ||
        input.foreground !== undefined && input.foreground !== 'true' ||
        (input.challenge_id !== undefined || input.code !== undefined) &&
          (input.foreground !== 'true' || typeof input.challenge_id !== 'string' ||
            !/^[A-Za-z0-9._:-]{1,128}$/.test(input.challenge_id) || typeof input.code !== 'string' ||
            !/^[0-9]{4,12}$/.test(input.code))))
    throw Error('A registered project ID and valid security code are required');
  if (input.action === 'projects-rename' && input.name === undefined || ['projects-register','projects-rename'].includes(input.action) && input.name !== undefined && (typeof input.name !== 'string' || !input.name.trim() || input.name.length > 100 || /[\u0000-\u001f\u007f]/.test(input.name))) throw Error('A printable project name is required');
  if (['open-web', 'open-console'].includes(input.action) && !['production','dev','staging'].includes(input.environment))
    throw Error('CLI environment required');
  if (['open-web', 'open-console'].includes(input.action) && input.browser !== undefined && !['automation', 'default'].includes(input.browser))
    throw Error('Console browser must be automation or default');
  if (input.action === 'open-console') {
    for (const field of ['employee_id', 'device_id']) {
      const id = input[field];
      if (id !== undefined && (typeof id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/.test(id)))
        throw Error('An exact employee or device ID is required');
    }
  }
  if (input.action.startsWith('ssh-')) {
    if (Object.values(input).some(value => typeof value !== 'string')) throw Error('SSH control fields must be strings');
    if (input.action === 'ssh-configure')
      throw Error('Incoming SSH uses Remote Control on the target computer. There is no separate SSH switch.');
    if (input.action === 'ssh-connect' && (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(input.device_id ?? '') ||
        input.identity_fingerprint !== undefined && !/^[a-f0-9]{64}$/.test(input.identity_fingerprint) ||
        input.project_id !== undefined && (input.purpose !== 'smb3' || !/^[0-9a-f-]{36}$/.test(input.project_id)) ||
        input.foreground !== undefined && input.foreground !== 'true' ||
        input.purpose !== undefined && input.purpose !== 'smb3' && input.purpose !== 'exec' || Boolean(input.challenge_id) !== Boolean(input.code) ||
        input.code && (!/^[0-9]{4,12}$/.test(input.code) || !/^[A-Za-z0-9._:-]{1,256}$/.test(input.challenge_id)))) throw Error('A registered SSH device and valid challenge are required');
    if (['ssh-exchange', 'ssh-close'].includes(input.action) && !/^[a-f0-9-]{36}$/.test(input.tunnel_id ?? '')) throw Error('SSH tunnel ID required');
    if (input.action === 'ssh-exchange' && (!/^(0|[1-9][0-9]{0,15})$/.test(input.sequence ?? '') || !Number.isSafeInteger(Number(input.sequence)) ||
        (input.wide_read !== undefined && (input.wide_read !== 'true' || input.wake !== undefined)) ||
        (input.wake !== undefined && (input.wake !== 'true' || input.data !== '' || input.eof !== 'false')) ||
        !['true', 'false'].includes(input.eof) || typeof input.data !== 'string' || input.data.length > 21848 ||
        Buffer.from(input.data, 'base64').toString('base64') !== input.data || Buffer.from(input.data, 'base64').length > 16384)) throw Error('Invalid SSH stream data');
  }
  if (['application-prepare', 'application-activate'].includes(input.action) &&
      (typeof input.archive_sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(input.archive_sha256)))
    throw new Error('Application archive SHA-256 required');
  if (input.action === 'application-accept' && (typeof input.source !== 'string' || !/^[a-f0-9]{40}$/.test(input.source)))
    throw new Error('Application source required');
  if (input.action === 'pipelines-init' && (typeof input.repository_url !== 'string' || !input.repository_url || input.repository_url.length > 2048 || /[\r\n\0]/.test(input.repository_url) || typeof input.branch !== 'string' || !input.branch || input.branch.length > 256 || /[\r\n\0]/.test(input.branch)))
    throw new Error('Expected repository URL and branch');
  if(input.action==='pipelines-cli-acceptance'&&(!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(input.run_id||'')||!/^[a-f0-9]{40}$/.test(input.source||'')))throw Error('Invalid original CLI acceptance input');
  if (input.action === 'login') {
    const provider = input.provider_id;
    const invalidProvider = provider !== undefined && (typeof provider !== 'string' || !/^[A-Za-z0-9._:-]{1,128}$/.test(provider));
    const invalidEmail = provider === 'email'
      ? typeof input.email !== 'string' || input.email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input.email) ||
        input.code !== undefined && (typeof input.code !== 'string' || !/^\d{6}$/.test(input.code))
      : input.email !== undefined || input.code !== undefined;
    if (invalidProvider || invalidEmail) throw Error('Choose a sign-in provider; email sign-in needs an address and, to finish, its 6-digit code');
  }
  if (input.action === 'project-sync' && !['true', 'false'].includes(input.enabled))
    throw Error('Choose whether to enable project sync');
  if (input.action === 'enable' && input.requireTwoFactor !== undefined && input.requireTwoFactor !== 'true')
    throw new Error('Security codes are required and cannot be disabled');
  if (input.action.startsWith('models-') && Object.entries(input).some(([key,value]) => typeof value !== 'string' || value.length > (key === 'connection_ids' ? 8192 : key === 'home' ? 4096 : 512) || /[\x00-\x1f\x7f]/.test(value)))
    throw new Error('Invalid model connection control input');
  if(input.action==='models-setup' && (typeof input.connection_id!=='string'||! /^(?:(?:local|remote):[A-Za-z0-9._:-]{1,180}|account:[a-f0-9]{64})$/.test(input.connection_id)))throw Error('Choose a model connection');
  if(input.action==='models-import' && (!['codex','grok'].includes(input.provider_id)||typeof input.home!=='string'||!input.home||typeof input.name!=='string'||!input.name.trim()||input.name.length>100))throw Error('Choose a provider home and account name');
  if (input.action === 'models-list' && input.local_only !== undefined && input.local_only !== 'true')
    throw Error('Invalid local model catalog request');
  if(input.action==='models-proxying'&&!['true','false'].includes(input.enabled))throw Error('Choose whether model proxying is enabled');
  if(['models-login','models-login-status'].includes(input.action)&&(input.provider_id!=='copilot'||input.action==='models-login-status'&&!/^[a-f0-9-]{36}$/.test(input.attempt_id??'')))throw Error('Invalid model login request');
  if(input.action==='models-login'&&input.reauth!==undefined&&input.reauth!=='true')throw Error('Invalid model reauthentication request');
  if (input.action === 'configure' && (typeof input.name !== 'string' || !input.name.trim() || input.name.length > 100 || /[\x00-\x1f\x7f]/.test(input.name)))
    throw new Error('Computer name must contain 1–100 printable characters');
  if (Object.hasOwn(input, 'model_id') && !/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,255}$/.test(input.model_id)) throw new Error('Invalid model');
  if (input.action === 'configure' && input.model_id && !input.model_connection_id) throw new Error('Choose a model connection');
  if (Object.hasOwn(input, 'provider') && !(input.model_id && (input.action === 'models-setup' || input.model_connection_id)
      ? /^[a-z0-9._-]{1,64}$/.test(input.provider) : ['aglit', 'codex', 'claude'].includes(input.provider))) throw new Error('Unsupported provider');
  if (input.action === 'status' && input.repair_activity !== undefined && input.repair_activity !== 'true')
    throw Error('Invalid repair activity inspection input');
  if (input.action === 'status' && input.continuity !== undefined && (input.continuity !== 'true' || input.repair_activity !== undefined))
    throw Error('Invalid continuity status input');
  if (input.action === 'permissions' && input.permission !== undefined && !['screen-recording', 'accessibility', 'chrome-profile-access'].includes(input.permission))
    throw Error('Unknown permission setup step');
  if (input.action === 'window' && !['headless', 'headed'].includes(input.mode)) throw new Error('Window mode must be headless or headed');
  if (Object.hasOwn(input, 'teamId') && (typeof input.teamId !== 'string' || !/^[A-Za-z0-9._:-]{1,128}$/.test(input.teamId)))
    throw new Error('Invalid team ID');
  if (input.expectedDeviceId !== undefined &&
      (typeof input.expectedDeviceId !== 'string' || !/^[A-Za-z0-9._:-]{1,128}$/.test(input.expectedDeviceId)))
    throw Error('Provide the enrolled computer ID.');
  if (input.action === 'register-team' &&
      (!input.teamId || !/^[A-Za-z0-9._:-]{1,128}$/.test(input.deviceId || '') ||
       input.sourceTeamId !== undefined && !/^[A-Za-z0-9._:-]{1,128}$/.test(input.sourceTeamId) ||
       typeof input.accountEmail !== 'string' || input.accountEmail.length > 254 ||
       !/^[^\s@]+@[^\s@]+$/.test(input.accountEmail))) {
    throw Error('A team, this computer and its signed-in account are required');
  }
  if (input.action === 'enroll-team') {
    if (typeof input.teamId !== 'string' || !/^[A-Za-z0-9._:-]{1,128}$/.test(input.teamId) ||
      typeof input.codes !== 'string' || input.codes.length > 8192) throw Error('Team and bounded security codes required');
    const codes = JSON.parse(input.codes);
    if (!codes || typeof codes !== 'object' || Array.isArray(codes) || Object.keys(codes).length > 1 ||
      Object.entries(codes).some(([id, code]) => !/^[A-Za-z0-9._:-]{1,128}$/.test(id) || typeof code !== 'string' || !/^\d{6}$/.test(code)))
      throw Error('Provide one computer security code');
  }
  return input;
}

type ControlRequest = { method: string; path: string; body?: unknown; params?: unknown; headers?: unknown };

export function executeComputerUseControl(request: ControlRequest, clientSignal?: AbortSignal): Promise<unknown> {
  // Status and discovery can run independently of commands that change desktop
  // settings. Catalog discovery can wait on providers and remote devices.
  const action = (request.body as { action?: string })?.action;
  const sshTransport = action === 'ssh-connect' || action === 'ssh-exchange' || action === 'ssh-close';
  if (sshTransport || action && ['status','update-status','remote-codes','models-list','teams','vm-list','vm-status','vm-view','vm-ssh'].includes(action)) {
    if (state.retiring) return Promise.reject(new Error('Computer Use is uninstalling'));
    return dispatch(request);
  }
  // Reserve before waiting on the command queue. A retry (or a stop from a
  // terminal that has since gone away) must not run after a long VM install.
  const lifecycle = action && ['vm-init','vm-start','vm-stop','vm-resize',
    'computers-add','computers-start','computers-stop','computers-remove'].includes(action);
  if (lifecycle && state.changingVm)
    return Promise.reject(new Error('A VM change is already in progress. This command was not queued. Check vm list or vm status VM_ID.'));
  if (lifecycle) state.changingVm = true;
  const command = state.commandTail.then(async () => {
    if (lifecycle || action === 'disable') clientSignal?.throwIfAborted();
    if (state.retiring) throw new Error('Computer Use is uninstalling');
    const permissionSignal = action === 'disable' || action === 'permissions' || action === 'project-sync' || action === 'enroll-client' || action === 'enable' || action === 'login' || action === 'register-team' ? clientSignal : undefined;
    permissionSignal?.throwIfAborted();
    const result = await dispatch(request, action === 'update-prepare' ? clientSignal : permissionSignal);
    if (action === 'uninstall') state.retiring = true;
    return result;
  }).finally(() => { if (lifecycle) state.changingVm = false; });
  state.commandTail = command.then(() => undefined, () => undefined);
  return command;
}

async function dispatch(request: ControlRequest, permissionSignal?: AbortSignal): Promise<unknown> {
  if(['owner-passwords-bootstrap','owner-passwords-bootstrap-preflight','owner-passwords-focus-probe'].includes(String((request.body as {action?:unknown}|undefined)?.action))){
    const input=request.body as Record<string,string>;
    if(request.method!=='POST'||request.path!==COMPUTER_USE_CONTROL_PATH||
      Object.keys(request).some(key=>!['method','path','body','params','headers'].includes(key))||
      [request.params,request.headers].some(value=>value!==undefined&&(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).length))||
      Object.keys(input).some(key=>!['action','pipe','username','hardware_uuid'].includes(key))||
      Object.values(input).some(value=>typeof value!=='string'))throw Error('Invalid owner native bootstrap request');
    const {bootstrapOriginalHostPasswords}=await import('./original-host-passwords-bootstrap');
    return bootstrapOriginalHostPasswords(input);
  }

  // The existing native SDK handshake admits only this closed read-only action
  // on an ordinary original runtime; Computer Use mutation mode guards remain below.
  if((request.body as {action?:unknown}|undefined)?.action==='pipelines-cli-acceptance'){
    if(request.method!=='POST'||request.path!==COMPUTER_USE_CONTROL_PATH||Object.keys(request).some(key=>!['method','path','body','params','headers'].includes(key))||
      [request.params,request.headers].some(value=>value!==undefined&&(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).length)))throw Error('Invalid native CLI acceptance request');
    const input=validateComputerUseInput(request.body);
    const {getDevicePipelineRuntime}=await import('../core/device-pipeline-runtime');
    return getDevicePipelineRuntime().readNativeCliAcceptanceProjection({runId:input.run_id,sourceCommit:input.source});
  }
  const { nativeControl, accessControl } = state;
  const localAction = String((request.body as { action?: unknown } | undefined)?.action);
  const vmCli = Object.hasOwn(vmCliControlFields, localAction);
  if (vmCli || Object.hasOwn(computerControlFields, localAction)) {
    if (state.miniComputerControl || process.env.AGLIT_LOCAL_GUEST === '1')
      throw Error('The computers catalog is only available in the owning Desktop runtime.');
    if (request.method !== 'POST' || request.path !== COMPUTER_USE_CONTROL_PATH ||
      Object.keys(request).some(key => !['method', 'path', 'body', 'params', 'headers'].includes(key)) ||
      [request.params, request.headers].some(value => value !== undefined &&
        (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length)))
      throw Error('Invalid native computers request');
    const input = validateComputerUseInput(request.body);
    if (!vmCli) return executeComputerCatalogControl(input);
    if (!state.vmCliControl) throw Error('VM management requires the local Desktop runtime with native VM support.');
    return state.vmCliControl(input);
  }
  if (state.miniComputerControl) {
    if (request.method !== 'POST' || request.path !== COMPUTER_USE_CONTROL_PATH ||
      Object.keys(request).some(key=>!['method','path','body','params','headers'].includes(key)) ||
      [request.params,request.headers].some(value=>value!==undefined&&(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).length)))
      throw Error('Invalid native mini computer request');
    const input = validateComputerUseInput(request.body);
    // A VM computer signs in, registers and joins teams from its own runtime, like this machine.
    // The host-access grant is verified in the mini computer runtime against its enrolled host key.
    const browser = ['darwin','win32'].includes(process.platform) && ['browser-setup','browser-status'].includes(input.action);
    const hostGrant = process.platform === 'darwin' && input.action === 'host-access-grant';
    // The detached Mac project worker uses the local SDK. A guest can only
    // create project-bound SMB tunnels, never a shell or a generic forward.
    const mount = process.platform === 'darwin' && (input.action === 'projects-mount-source' ||
      (input.action === 'ssh-connect' && input.purpose === 'smb3' && Boolean(input.project_id)) ||
      input.action === 'ssh-exchange' || input.action === 'ssh-close');
    if (!mount && !browser && !hostGrant && !['status','transport-status','update-status','update-prepare','update-accept',...COMPUTER_ACCOUNT_ACTIONS].includes(input.action))
      throw Error('This command is not available on a VM computer');
    return state.miniComputerControl(input, permissionSignal);
  }
  if (!process.argv.includes('--computer-use') || process.env.AGLIT_LOCAL_GUEST === '1' || !nativeControl || !accessControl)
    throw new Error('This runtime is not an initialized Computer Use installation');
  if (request.method !== 'POST' || request.path !== COMPUTER_USE_CONTROL_PATH ||
      Object.keys(request).some(key => !['method', 'path', 'body', 'params', 'headers'].includes(key)) ||
      [request.params, request.headers].some(value => value !== undefined &&
        (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length > 0)))
    throw new Error('Invalid native Computer Use request');
  const input = validateComputerUseInput(request.body);
  return nativeControl(input, permissionSignal);
}
