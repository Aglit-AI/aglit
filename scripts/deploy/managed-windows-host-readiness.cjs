#!/usr/bin/env node
// Deployment artifacts and public roster metadata only; never carries user credentials.
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { createPublicKey, createHash } = require('node:crypto');
const fingerprint = key => createHash('sha256').update(createPublicKey(key).export({ type: 'spki', format: 'der' })).digest('hex');
const fail = (code, message) => { const error = new Error(message); error.code = code; throw error; };
const read = file => JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
const one = (values, label) => values.length === 1 ? values[0] : fail('invalid_roster', `Expected exactly one ${label}.`);
function readinessReport(config, checks) {
  const ready = checks.length > 0 && checks.every(x => x.status === 'passed');
  return {
    status: ready ? 'awaiting-console-acceptance' : 'blocked',
    runtimeStatus: ready ? 'runtime-ready' : 'blocked',
    bootstrapComplete: false,
    deviceId: config.deviceId, team: config.teamName, checks,
    consoleAcceptance: 'not-verified',
    requiredConsoleChecks: [
      'team-and-device-identity',
      'advancing-live-video',
      'remote-click-visible-result-at-native-display-scaling',
      'remote-keyboard-visible-result',
      'viewer-reconnect-video-and-input',
      'model-response-and-read-only-tool',
    ].map(name => ({ name, status: 'not-verified' })),
    nextAction: ready
      ? 'Bootstrap is incomplete. In the authenticated Console verify the assigned team/device, advancing live video, a harmless click with a visible result, typing in a disposable field, then reconnect and repeat video/input checks. Verify a real model response and read-only tool. Record current results in the canonical task; service health, pointer movement, or a DataChannel acknowledgement alone is insufficient.'
      : 'Resolve the listed blockers and rerun this readiness command; local health alone is not completion.',
  };
}
function configuration(registry, workspaces, deviceId, catalog) {
  const device = one(registry.filter(x => x.deviceId === deviceId), 'registered device');
  if (device.platform !== 'win' || device.runtimeTarget !== 'host' || device.rolloutEnabled !== true || device.remoteAccess?.enabled !== true)
    fail('invalid_target', 'Expected an enabled native Windows managed runtime.');
  const reference = one(device.workspaces ?? [], 'registered workspace');
  const descriptor = one((catalog?.devices ?? []).filter(x => x.descriptor?.deviceId === deviceId), 'employee device catalog entry');
  if (descriptor.descriptor.kind !== 'laptop' || descriptor.descriptor.platform !== 'win' ||
      !descriptor.workspaceIds?.includes(reference.workspaceId))
    fail('invalid_device_catalog', 'Employee device catalog must bind this Windows laptop to the registered workspace before rollout.');
  const workspace = one(workspaces.workspaces.filter(x => x.workspaceId === reference.workspaceId), 'generated workspace');
  const team = one((workspace.employeeTeams ?? []).filter(x => [x.managerDeviceId, ...x.icDeviceIds].includes(deviceId)), 'team membership');
  const ids = [team.managerDeviceId, ...team.icDeviceIds];
  if (new Set(ids).size !== ids.length) fail('invalid_roster', 'Duplicate team member.');
  const members = ids.map(id => {
    const entry = one((workspace.deviceAssignments ?? []).filter(x => x.primaryLaptopDeviceId === id), 'signed employee assignment');
    const registered = one(registry.filter(x => x.deviceId === id), 'member device');
    if (fingerprint(entry.primaryLaptopPublicKey) !== fingerprint(registered.deviceIdentity.publicKey))
      fail('invalid_roster', 'Workspace employee key does not match the reviewed device registry.');
    one((workspace.employeeTeams ?? []).filter(x => [x.managerDeviceId, ...x.icDeviceIds].includes(id)), 'member team');
    return { deviceId: id, employeeId: entry.employeeId, agentId: entry.agentId, publicKeyFingerprint: fingerprint(entry.primaryLaptopPublicKey) };
  });
  const self = members.find(x => x.deviceId === deviceId);
  if (self.agentId !== reference.primaryAssistantAgentId) fail('invalid_roster', 'Registered assistant does not match the team assignment.');
  if (!Array.isArray(reference.remoteAccessAllowedEmailPatterns) || !reference.remoteAccessAllowedEmailPatterns.length ||
      reference.remoteAccessAllowedEmailPatterns.some(pattern => !(device.remoteAccessAllowedEmailPatterns ?? []).includes(pattern)))
    fail('invalid_access_policy', 'Workspace requires an explicit access allowlist within the registered device policy.');
  return { deviceId, deviceName: device.deviceName, workspaceId: workspace.workspaceId, slug: reference.slug,
    agentId: self.agentId, teamId: team.id, teamName: team.name, taskIdPrefix: team.taskIdPrefix,
    allowedEmails: reference.remoteAccessAllowedEmailPatterns, members,
    runtimeResources: read(path.join(__dirname, '../../packages/root-workspace/package.json')).files.filter(file => /^skills\/[^/]+\/(?:[^/]+\/)*[^/]+\.md$/.test(file)) };
}
function payload(resourcesRoot, config, baselineRoot) {
  if (!/^[a-z0-9][a-z0-9-]*$/.test(config.slug)) fail('invalid_configuration', 'Invalid workspace slug.');
  if (!Array.isArray(config.runtimeResources) || !config.runtimeResources.length)
    fail('invalid_configuration', 'Reviewed published skill resources are required.');
  for (const resource of config.runtimeResources) {
    if (!/^skills\/[^/]+\/(?:[^/]+\/)*[^/]+\.md$/.test(resource) || resource.includes('\\') || resource.includes(':') || resource.split('/').some(part => part === '..' || part === '.'))
      fail('invalid_configuration', 'Invalid published skill resource path.');
    const exists = root => root && ['dist-electron', 'app.asar.unpacked/dist-electron'].some(prefix => {
      const file = path.join(root, prefix, 'desktop-app/electron', resource);
      return fs.existsSync(file) && fs.statSync(file).isFile();
    });
    if (!exists(resourcesRoot) && !exists(baselineRoot))
      fail('runtime_resource_missing', `Published skill resource is missing: ${resource}. Rebuild the resource closure before installing.`);
  }
  const incomingWorkspace = path.join(resourcesRoot, 'workspaces', config.slug);
  // A fast delta can omit unchanged workspaces. Validate the installed roster
  // only when the incoming workspace is absent; never mask a damaged incoming tree.
  const root = !fs.existsSync(incomingWorkspace) && baselineRoot
    ? path.join(baselineRoot, 'workspaces', config.slug) : incomingWorkspace;
  const metadataPath = path.join(root, 'metadata.json');
  const agentsPath = path.join(root, 'agents', 'user-agents.json');
  const metadata = read(metadataPath), agents = read(agentsPath);
  if (metadata.workspaceId !== config.workspaceId) fail('workspace_mismatch', 'Payload workspace identity differs from the registered workspace.');
  const team = one((metadata.employeeTeams ?? []).filter(x => x.id === config.teamId), 'payload team');
  if (team.name !== config.teamName || JSON.stringify([team.managerDeviceId, ...team.icDeviceIds]) !== JSON.stringify(config.members.map(x => x.deviceId)))
    fail('team_mismatch', 'Payload team differs from the reviewed team roster; rebuild the workspace artifacts.');
  const assignments = config.members.map(member => {
    const assignment = one((metadata.deviceAssignments ?? []).filter(x => x.employeeId === member.employeeId && x.agentId === member.agentId && x.primaryLaptopDeviceId === member.deviceId), 'payload employee assignment');
    if (fingerprint(assignment.primaryLaptopPublicKey) !== member.publicKeyFingerprint)
      fail('identity_mismatch', 'Payload employee signing key does not match the registered identity.');
    if (!(metadata.employeeIds ?? []).includes(member.employeeId)) fail('invalid_roster', 'Payload employee is missing from its roster.');
    one(agents.filter(x => x.id === member.agentId), 'payload assistant');
    return assignment;
  });
  return { metadataPath, agentsPath, metadata, agents, team, assignments };
}
function installedIdentity(config, required) {
  const self = one(config.members.filter(x => x.deviceId === config.deviceId), 'self assignment');
  const keyPath = path.join(process.env.APPDATA, 'Aglit AI', 'app-rsa-key.pem');
  if (!required && !fs.existsSync(keyPath)) return;
  if (fingerprint(fs.readFileSync(keyPath)) !== self.publicKeyFingerprint)
    fail('identity_mismatch', 'Installed signing key differs from the reviewed device identity; preserve the existing identity and investigate.');
}
function configure(resourcesRoot, config) {
  const p = payload(resourcesRoot, config);
  // The loader restores this canonical bundled location on every refresh. An imported
  // pointer elsewhere cannot permanently override its default assistant/team.
  const metadata = { ...p.metadata, primaryAssistantAgentId: config.agentId, primaryAssistantName: config.deviceName,
    teamId: config.teamId, teamName: config.teamName, taskIdPrefix: config.taskIdPrefix,
    remoteAccessAllowedEmailPatterns: config.allowedEmails, employeeTeams: [p.team],
    employeeIds: p.assignments.map(x => x.employeeId), deviceAssignments: p.assignments };
  const backups = path.join(resourcesRoot, 'workspaces', '.bootstrap-backups', `${Date.now()}-${process.pid}`);
  fs.mkdirSync(backups, { recursive: true });
  for (const [file, value] of [[p.metadataPath, metadata], [p.agentsPath, p.agents.filter(x => config.members.some(m => m.agentId === x.id))]]) {
    fs.copyFileSync(file, path.join(backups, path.basename(file)));
    const temporary = `${file}.bootstrap-${process.pid}`;
    fs.writeFileSync(temporary, JSON.stringify(value, null, 2)); fs.renameSync(temporary, file);
  }
  payload(resourcesRoot, config);
}
async function nativeComponents(resourcesRoot, baselineRoot) {
  const unpacked = path.join(resourcesRoot, 'app.asar.unpacked');
  const nativePackage = name => {
    const incoming = path.join(unpacked, 'node_modules', name);
    // Fast deltas deliberately omit unchanged native packages. Only an absent
    // package may use the identity-verified installed baseline; damaged incoming
    // packages must fail rather than being masked by that baseline.
    return !fs.existsSync(incoming) && baselineRoot
      ? path.join(baselineRoot, 'app.asar.unpacked', 'node_modules', name) : incoming;
  };
  try {
    const relativeHelper = path.join('app.asar.unpacked', 'dist-electron', 'desktop-app', 'native', 'WindowsInputHelper.exe');
    // Match Resolve-IncomingDistElectron's install precedence. A supplied bad
    // helper must fail instead of being masked by the installed baseline.
    const incomingHelper = [path.join(resourcesRoot, 'dist-electron', 'desktop-app', 'native', 'WindowsInputHelper.exe'),
      path.join(resourcesRoot, relativeHelper)]
      .find(candidate => fs.existsSync(candidate)) || path.join(resourcesRoot, relativeHelper);
    const helper = !fs.existsSync(incomingHelper) && baselineRoot
      ? path.join(baselineRoot, relativeHelper) : incomingHelper;
    // Empty stdin checks the executable's contract without moving the pointer,
    // injecting input, or depending on an interactive desktop during staging.
    const probe = spawnSync(helper, [], { input: '', encoding: 'utf8', timeout: 10000, maxBuffer: 4096, windowsHide: true });
    const ready = (probe.stdout || '').split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line));
    if (probe.error || probe.status !== 0 || ready.length !== 1 || ready[0].type !== 'ready' || ready[0].coordinateSystem !== 'physical')
      throw new Error('Windows input helper must advertise physical-pixel coordinates. Rebuild the native helper; legacy DPI-virtualized input is not bootstrap-ready.');
    const Sqlite = require(nativePackage('better-sqlite3'));
    const db = new Sqlite(':memory:');
    try { if (db.prepare('SELECT 1 AS ready').get().ready !== 1) throw new Error('SQLite result mismatch'); }
    finally { db.close(); }
    const pty = require(nativePackage('node-pty'));
    await new Promise((resolve, reject) => {
      const child = pty.spawn('cmd.exe', ['/d', '/c', 'echo AGLIT_BOOTSTRAP_PTY_READY'], { cols: 80, rows: 24, env: process.env });
      let output = '';
      const timer = setTimeout(() => { child.kill(); reject(new Error('ConPTY timed out')); }, 10000);
      child.onData(data => { output = (output + data).slice(-512); });
      child.onExit(event => { clearTimeout(timer); event.exitCode === 0 && output.includes('AGLIT_BOOTSTRAP_PTY_READY') ? resolve() : reject(new Error('ConPTY failed')); });
    });
  } catch (error) {
    fail('native_components_not_ready', `Bundled runtime must pass the physical-coordinate input helper, SQLite, and ConPTY probes. Check the payload/native baseline and Microsoft-signed VC++ x64 runtime: ${String(error?.message || error).slice(0, 800)}`);
  }
}
function healthySupervisorOrigin(body, generationId, deviceId) {
  const health = body?.generationHealth;
  let alias;
  try { alias = new URL(body?.cloudflareTunnel?.publicAliasUrl); } catch { return false; }
  return body?.server === 'deploy-supervisor' && body.status === 'ok' && body.runtimeReady === true &&
    body.activeGenerationId === generationId && health?.ok === true && health.mainOk === true && health.remoteOk === true &&
    health.mainGenerationId === generationId && health.remoteGenerationId === generationId &&
    alias.protocol === 'https:' && !alias.username && !alias.password && !alias.port &&
    alias.hostname === `${deviceId}-api.aglit.ai` && alias.pathname === '/remote-access/api/health';
}
async function runtime(resourcesRoot, config) {
  const checks = [];
  let verifiedGenerationId = null;
  let verifiedRuntime = null;
  let verifiedSdk = null;
  async function check(name, fn) {
    try { await fn(); checks.push({ name, status: 'passed' }); }
    catch (error) { checks.push({ name, status: 'blocked', code: error.code || 'not_ready', message: error.message }); }
  }
  async function request(url, options = {}) {
    const response = await fetch(url, { ...options, signal: AbortSignal.timeout(10000) });
    let body = null; try { body = await response.json(); } catch {}
    return { response, body };
  }
  await check('native-components', () => nativeComponents(resourcesRoot));
  await check('device-signing-key', async () => installedIdentity(config, true));
  await check('workspace-team', async () => {
    const p = payload(resourcesRoot, config);
    if (p.metadata.teamId !== config.teamId || p.metadata.teamName !== config.teamName || p.metadata.primaryAssistantAgentId !== config.agentId)
      fail('workspace_not_configured', 'Canonical bundled workspace has not adopted the assigned team/assistant.');
    const sdk = require(path.join(resourcesRoot, 'app.asar.unpacked', 'node_modules', '@aglit-ai', 'sdk'));
    const result = await sdk.callLocalSdkIpc({ method: 'GET', path: '/workspaces?includeInternal=true' }, { timeoutMs: 10000 });
    const reference = one((result.references ?? []).filter(x => x.id === config.workspaceId), 'installed workspace reference');
    if (reference.teamId !== config.teamId || reference.teamName !== config.teamName ||
        reference.primaryAssistantAgentId !== config.agentId || reference.primaryAssistantName !== config.deviceName)
      fail('workspace_not_adopted', 'Running app has not adopted the registered team and assistant.');
  });
  await check('local-runtime', async () => {
    const { response, body } = await request('http://127.0.0.1:49118/remote-access/api/health');
    if (!response.ok || body?.status !== 'ok')
      fail('runtime_identity_mismatch', 'Remote API is unhealthy or belongs to another device.');
    if (body.server === 'deploy-supervisor') {
      const sdk = require(path.join(resourcesRoot, 'app.asar.unpacked', 'node_modules', '@aglit-ai', 'sdk'));
      // Control routes belong to the supervisor's HTTP listener, not the API's
      // IPC dispatch table. Pin its published localhost endpoint and token.
      const ipc = read(sdk.resolveLocalSdkConfigPath());
      const base = new URL(ipc.httpBaseUrl);
      if (base.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(base.hostname) ||
          base.username || base.password || base.search || base.hash || base.pathname !== '/' ||
          typeof ipc.token !== 'string' || !ipc.token)
        fail('runtime_identity_mismatch', 'Authenticated local supervisor endpoint is unavailable.');
      const control = await request(new URL('/__aglit/deploy/status', base).href, { headers: { 'x-aglit-sdk-authorization': ipc.token } });
      if (!control.response.ok) fail('runtime_identity_mismatch', 'Supervisor status authentication failed.');
      const status = control.body;
      const supervisor = status.supervisor ?? status;
      const id = supervisor.activeGenerationId;
      const active = supervisor.generations?.[id];
      if (!id || active?.status !== 'ready' || !Number.isInteger(active.remotePort) || active.remotePort < 1 || active.remotePort > 65535 ||
          !healthySupervisorOrigin(body, id, config.deviceId))
        fail('runtime_identity_mismatch', 'Stable controller does not match its authenticated active generation.');
      const direct = await request(`http://127.0.0.1:${active.remotePort}/remote-access/api/health`);
      if (!direct.response.ok || direct.body?.status !== 'ok' || direct.body.runtime?.deviceId !== config.deviceId || direct.body.runtime?.managedDevice !== true)
        fail('runtime_identity_mismatch', 'Authenticated active generation does not serve the registered device.');
      verifiedGenerationId = id;
      const inventory=await request(new URL('/__aglit/deploy/inventory',base).href,{headers:{'x-aglit-sdk-authorization':ipc.token}});
      const serving=inventory.body?.generations?.find(g=>g.id===id&&g.live);
      if(!inventory.response.ok||inventory.body?.deviceId!==config.deviceId||inventory.body?.activeGenerationId!==id||
          !Number.isSafeInteger(serving?.pid)||serving.pid<1||!/^[0-9a-f]{40}$/.test(serving.gitCommit))
        fail('runtime_identity_mismatch','Authenticated active native process identity is unavailable.');
      verifiedRuntime={deviceId:config.deviceId,generationId:id,sourceCommit:serving.gitCommit,pid:serving.pid};
      verifiedSdk=ipc;
    } else if (body.runtime?.deviceId !== config.deviceId || body.runtime?.managedDevice !== true) {
      fail('runtime_identity_mismatch', 'Remote API belongs to another device.');
    }
  });
  await check('authenticated-gateway', async () => {
    const health = await request('http://127.0.0.1:49281/health');
    if (!health.response.ok || health.body?.authMode !== 'managed-device' || health.body.deviceId !== config.deviceId)
      fail('signer_not_ready', 'Start the existing runtime-user managed signer task; preserve its device identity.');
    // Use Node fetch: Windows Invoke-WebRequest adds Expect: 100-continue, which
    // can fail at the local proxy before a real authenticated gateway request.
    const { response, body } = await request('http://127.0.0.1:49281/backend-api/codex/preflight', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    if (response.status !== 204 || response.headers.get('x-aglit-model-gateway-preflight') !== 'ready') {
      const unknown = response.status === 401 && JSON.stringify(body).includes('unknown_device');
      fail(unknown ? 'gateway_registration_not_published' : 'gateway_not_ready', unknown
        ? 'Production gateway does not recognize this device. Publish the reviewed registry through the authorized release workflow, then rerun readiness; do not replace keys or retry indefinitely.'
        : `Authenticated gateway preflight failed (HTTP ${response.status}); inspect the existing signer/gateway before continuing.`);
    }
  });
  await check('public-tunnel', async () => {
    const { response, body } = await request(`https://${config.deviceId}-api.aglit.ai/remote-access/api/health`);
    const actual = body?.upstreamHealth ?? body;
    const controllerMatches = verifiedGenerationId && healthySupervisorOrigin(actual, verifiedGenerationId, config.deviceId);
    if (!response.ok || actual?.status !== 'ok' || (!controllerMatches && actual.runtime?.deviceId !== config.deviceId))
      fail('public_tunnel_not_ready', `Public alias did not verify the expected device (HTTP ${response.status}). Check tunnel-token authentication and the existing connector logs.`);
  });
  await check('chrome-extension', async () => {
    // The old status endpoint is retired. Read actual native observation only
    // after the authenticated supervisor and exact configured SDK pipe owner join.
    if(!verifiedRuntime||verifiedSdk?.transport!=='pipe'||typeof verifiedSdk.endpoint!=='string'||
        !/^\\\\\.\\pipe\\aglit-ai-sdk-[0-9a-f]{12}(?:[0-9a-f]{4})?$/.test(verifiedSdk.endpoint))
      fail('chrome_extension_not_ready','Original active native SDK owner is unavailable.');
    const script=`$ErrorActionPreference='Stop';Add-Type -TypeDefinition 'using System;using System.Runtime.InteropServices;using Microsoft.Win32.SafeHandles;public static class AglitExtensionPipePeer{[DllImport("kernel32.dll",SetLastError=true)] public static extern bool GetNamedPipeServerProcessId(SafePipeHandle pipe,out uint pid);}';$p=[IO.Pipes.NamedPipeClientStream]::new('.',$env:AGLIT_EXTENSION_PIPE,[IO.Pipes.PipeDirection]::InOut);try{$p.Connect(3000);[uint32]$id=0;if(![AglitExtensionPipePeer]::GetNamedPipeServerProcessId($p.SafePipeHandle,[ref]$id)){exit 1};[Console]::Out.Write($id)}finally{$p.Dispose()}`;
    const owner=require('node:child_process').execFileSync('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
      ['-NoProfile','-NonInteractive','-Command',script],{env:{...process.env,AGLIT_EXTENSION_PIPE:verifiedSdk.endpoint.slice('\\\\.\\pipe\\'.length)},encoding:'utf8',timeout:5000,maxBuffer:4096,windowsHide:true});
    if(owner!==String(verifiedRuntime.pid))fail('chrome_extension_not_ready','Original active native SDK owner changed.');
    const inspect=require(path.join(resourcesRoot,'chrome-extension','managed-unpacked.cjs')).inspectManagedExtensionNative;
    if(typeof inspect!=='function')fail('chrome_extension_not_ready','Installed runtime lacks native extension observation support.');
    const userDataPath=path.join(process.env.APPDATA,'Aglit AI');
    const packaged=inspect({mode:'package',resourcesPath:resourcesRoot,userDataPath});
    const evidence=inspect({mode:'observation',resourcesPath:resourcesRoot,userDataPath,runtime:verifiedRuntime,expectedTree:packaged.extensionTreeOid});
    const sdk=require(path.join(resourcesRoot,'app.asar.unpacked','node_modules','@aglit-ai','sdk'));
    const current=read(sdk.resolveLocalSdkConfigPath());
    if(JSON.stringify(current)!==JSON.stringify(verifiedSdk))fail('chrome_extension_not_ready','Original native SDK discovery changed.');
    const fresh=await request(new URL('/__aglit/deploy/inventory',current.httpBaseUrl).href,{headers:{'x-aglit-sdk-authorization':current.token}});
    const active=fresh.body?.generations?.find(g=>g.id===verifiedRuntime.generationId&&g.live);
    if(!fresh.response.ok||fresh.body?.deviceId!==verifiedRuntime.deviceId||fresh.body?.activeGenerationId!==verifiedRuntime.generationId||
        active?.pid!==verifiedRuntime.pid||active?.gitCommit!==verifiedRuntime.sourceCommit||
        require('node:child_process').execFileSync('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
          ['-NoProfile','-NonInteractive','-Command',script],{env:{...process.env,AGLIT_EXTENSION_PIPE:current.endpoint.slice('\\\\.\\pipe\\'.length)},encoding:'utf8',timeout:5000,maxBuffer:4096,windowsHide:true})!==String(verifiedRuntime.pid))
      fail('chrome_extension_not_ready','Original native generation changed during extension observation.');
    if(!evidence.live.fileAccess||!evidence.live.userScriptsAvailable)
      fail('chrome_extension_not_ready','The current live extension needs file access or User Scripts permission. OS profile identity remains unproven.');
  });
  return readinessReport(config, checks);
}
async function main() {
  const [phase, first, second, third] = process.argv.slice(2);
  if (process.argv.length !== (phase === 'configuration' || (phase === 'payload' && third) ? 6 : 5)) fail('invalid_arguments', 'Unexpected or missing readiness arguments.');
  if (phase === 'configuration') {
    const catalogPath = path.join(path.dirname(first), 'registered-device-catalog.json');
    const config = configuration(read(first), read(second), third, read(catalogPath));
    process.stdout.write(Buffer.from(JSON.stringify(config)).toString('base64')); return;
  }
  if (!['payload', 'configure', 'runtime'].includes(phase)) fail('invalid_phase', 'Expected configuration, payload, configure, or runtime.');
  const config = JSON.parse(Buffer.from(second, 'base64').toString());
  if (!/^[a-f0-9]{16}$/.test(config.deviceId) || !Array.isArray(config.members) || !config.members.length)
    fail('invalid_configuration', 'Missing reviewed device/team configuration.');
  if (phase === 'runtime') {
    const report = await runtime(first, config); console.log(JSON.stringify(report)); process.exitCode = report.status === 'blocked' ? 1 : 0;
  } else {
    if (phase === 'configure') configure(first, config); else payload(first, config, third);
    if (phase === 'payload') { installedIdentity(config, Boolean(third)); await nativeComponents(first, third); }
    console.log(JSON.stringify({ status: phase === 'configure' ? 'workspace-configured' : 'payload-verified', deviceId: config.deviceId, team: config.teamName }));
  }
}
if (require.main === module) main().catch(error => { console.log(JSON.stringify({ status: 'blocked', code: error.code || 'validation_failed', message: error.message })); process.exitCode = 1; }).finally(() => { process.exit(process.exitCode || 0); });
module.exports = { configuration, payload, configure, runtime, readinessReport };
