'use strict';

const { callbacks, methods } = require('./pipeline-controller-protocol.cjs');
const { connectToControllerHost, listenForControllerClients } = require('./pipeline-controller-rendezvous.cjs');

const desktopCallbackNames = new Set(callbacks.filter(name => !['controllerOwnershipTransfer', 'onError'].includes(name)));
desktopCallbackNames.add('getLocalDeviceId');
desktopCallbackNames.add('revalidateExternalAdmission');
const privateWorkerMethods = new Set([
  'beginControllerDrain', 'cancelControllerDrain', 'inspectControllerDrain', 'closeControllerForHandoff',
  'resumeControllerAfterHandoff', 'getControllerActivation', 'prepareControllerActivation',
]);
const serviceMethods = methods.filter(name => !privateWorkerMethods.has(name));
const serviceMethodNames = new Set(serviceMethods);
const own = (value, key) => Object.prototype.hasOwnProperty.call(value, key) ? value[key] : undefined;

function defineOptions(source, resolveCurrent, keys = []) {
  if (typeof source === 'function') return (...args) => {
    let callback = resolveCurrent();
    for (const key of keys) callback = callback && own(callback, key);
    if (typeof callback !== 'function') {
      if (keys.length === 1 && ['admissionPolicy', 'externalAdmissionPolicy'].includes(keys[0]))
        return { allowed: false, reason: 'Waiting for the enrolled Pipeline owner inventory' };
      const error = Error('Waiting for the enrolled Pipeline owner inventory');
      error.pipelineAdmissionNotStarted = true;
      throw error;
    }
    return callback(...args);
  };
  if (typeof source === 'boolean' && ['agentAdapter.tracksSubmission', 'executionAdapter.tracksSubmission'].includes(keys.join('.'))) return source;
  if (!source || Object.getPrototypeOf(source) !== Object.prototype || keys.length > 1)
    throw Error('Invalid Desktop Pipeline callback');
  return Object.fromEntries(Object.entries(source).map(([key, value]) => [key, defineOptions(value, resolveCurrent, [...keys, key])]));
}

function callbackShape(source) {
  if (typeof source === 'function') return 'callback';
  if (typeof source === 'boolean') return source;
  return Object.entries(source).sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0)
    .map(([key, value]) => [key, callbackShape(value)]);
}

async function startResidentController({ stateRoot, createSupervisor, adoptCandidate, heldInstalledRoot }) {
  let current, supervisor, shape;
  let transition = Promise.resolve(), retiring = false;
  const resolveCurrent = () => current?.connection.connected() ? current.options : undefined;
  const status = () => ({ hostPid: process.pid, ...supervisor?.inspect() });
  // A replaced host used to stay alive after closing its listener whenever any handle was
  // left open: five hosts from retired runtimes ran for days on one computer and pinned
  // their runtime folders. Once the successor is asked for, this process ends itself, but
  // only when its own supervisor proves the worker closed without owners and has exited.
  async function retire() {
    let closeError;
    try { await listener.close(); } catch (error) { closeError = error; }
    const { phase, workerPid } = supervisor.inspect();
    const runtime = /[\\/]runtimes[\\/](\d+\.\d+\.\d+)-/.exec(process.argv[1] || '')?.[1] || process.argv[1];
    const identity = `pid=${process.pid}, runtime=${runtime}`;
    if (closeError) console.warn(`[Pipelines] Retired resident controller could not close its listener (${identity}):`, closeError);
    if (phase !== 'closed' || workerPid !== undefined) {
      process.exitCode = 1;
      console.warn(`[Pipelines] Retired resident controller stays alive: its worker still owns work (${identity}, phase=${phase}, workerPid=${workerPid})`);
      return;
    }
    console.info(`[Pipelines] Resident controller exiting: a newer generation owns the controller and this host holds no lease, run or step (${identity})`);
    process.exit(closeError ? 1 : 0);
  }

  const listener = await listenForControllerClients({ stateRoot, dispatch: async (connection, method, args) => {
    if (retiring) throw Error('Pipeline host is retiring');
    if (method === 'initialize') {
      if (current?.connection.connected() || args.length !== 1) throw Error('A live Desktop Pipeline attachment already owns the host');
      const [options] = args;
      if (!options || Object.getPrototypeOf(options) !== Object.prototype ||
          Object.keys(options).some(name => !desktopCallbackNames.has(name))) throw Error('Invalid Desktop Pipeline callback set');
      const forwarded = defineOptions(options, resolveCurrent);
      const nextShape = JSON.stringify(callbackShape(options));
      if (supervisor && nextShape !== shape) throw Error('Desktop Pipeline callback contract differs from the resident generation');
      if (!supervisor) {
        const { revalidateExternalAdmission, ...workerOptions } = forwarded;
        if (revalidateExternalAdmission && workerOptions.externalAdmissionPolicy) {
          const admit = workerOptions.externalAdmissionPolicy;
          workerOptions.externalAdmissionPolicy = async context => {
            const decision = await admit(context);
            if (!decision?.allowed) return decision;
            if (decision.close || decision.revalidate) throw Error('External admission custody must be owned by the Pipeline host');
            return { ...decision, revalidate: () => revalidateExternalAdmission(context.authorization.id) };
          };
        }
        supervisor = createSupervisor(workerOptions);
        shape = nextShape;
        supervisor.service.start();
      }
      current = { connection, options };
      return { ...status(), canInspectHeldInstallation: Boolean(heldInstalledRoot) };
    }
    if (!supervisor || current?.connection !== connection || !connection.connected())
      throw Error('Original Desktop Pipeline attachment required');
    if (method === 'inspect' && args.length === 0) return status();
    if (method === 'inspect' && args.length === 1 && heldInstalledRoot) {
      const [candidate] = args;
      // This read can only report an existing worker. It cannot launch a host,
      // change the selection, acquire custody or admit a candidate.
      if (candidate?.root !== heldInstalledRoot || !supervisor.hasActiveCustodyFor(candidate)) return null;
      return status();
    }
    if (method === 'adopt' && args.length === 1) {
      const operation = transition.then(async () => {
        if (retiring || current?.connection !== connection || !connection.connected())
          throw Error('Original Desktop Pipeline attachment required');
        if (await adoptCandidate(supervisor, args[0]) === 'replace-host') {
          retiring = true;
          setImmediate(() => { void retire(); });
        }
        return status();
      });
      transition = operation.catch(() => {});
      return operation;
    }
    if (!serviceMethodNames.has(method)) throw Error('Unsupported resident Pipeline operation');
    return supervisor.service[method](...args);
  } });
  return listener;
}

async function attachResidentController(stateRoot, options) {
  const { peer, disconnect } = await connectToControllerHost({ stateRoot });
  try {
    const initial = await peer.call('initialize', [options]);
    return {
      initial, disconnect, connected: () => peer.inspect().connected,
      inspect: () => peer.call('inspect'), adopt: candidate => peer.call('adopt', [candidate]),
      inspectHeld: initial.canInspectHeldInstallation === true
        ? candidate => peer.call('inspect', [candidate]) : undefined,
      service: Object.fromEntries(serviceMethods.map(method => [method, (...args) => peer.call(method, args)])),
    };
  } catch (error) {
    disconnect();
    throw error;
  }
}

function createResidentControllerClient({ stateRoot, options, getCandidate, readInstalledDescriptor, launch, onError, qualifyAttachment }) {
  let connection, current, timer, stopped = false;
  let status = { ready: false, phase: 'idle' };

  function disconnect() {
    connection?.disconnect();
    connection = undefined;
    status = { ready: false, phase: 'idle' };
  }

  async function mayAttach() {
    return !stopped && (!qualifyAttachment || await qualifyAttachment()) && !stopped;
  }

  async function attach(candidate) {
    try { return await attachResidentController(stateRoot, options); }
    catch (error) {
      if (!['ENOENT', 'ECONNREFUSED'].includes(error.code)) throw error;
    }
    if (!await mayAttach()) return;
    await launch(candidate);
    const deadline = Date.now() + 5000;
    for (;;) {
      if (!await mayAttach()) return;
      try { return await attachResidentController(stateRoot, options); }
      catch (error) {
        if (!['ENOENT', 'ECONNREFUSED'].includes(error.code) || Date.now() >= deadline) throw error;
      }
      await new Promise(resolve => setTimeout(resolve, 100));
    }
  }

  function tick() {
    if (stopped) return Promise.reject(Error('Desktop Pipeline attachment closed'));
    return current ??= (async () => {
      if (!await mayAttach()) { disconnect(); return; }
      // Re-proving an unchanged Windows installation every five seconds launches
      // two PowerShell helpers and hashes the worker on the Desktop event loop.
      // Ask the original resident about its live handles, never a cached status.
      if (readInstalledDescriptor && connection?.connected() && connection.inspectHeld && status.ready) {
        const attached = connection;
        const held = await attached.inspectHeld(readInstalledDescriptor());
        if (stopped) return;
        if (held?.ready && attached === connection && attached.connected()) {
          if (!await mayAttach()) { disconnect(); return; }
          status = held;
          return;
        }
      }
      const candidate = await getCandidate();
      if (stopped) return;
      if (!connection?.connected()) {
        const attached = await attach(candidate);
        if (!attached) return;
        if (stopped) { attached.disconnect(); return; }
        connection = attached;
        status = attached.initial;
      }
      if (!await mayAttach()) { disconnect(); return; }
      try { status = await connection.adopt(candidate); }
      catch (error) {
        if (connection?.connected()) status = await connection.inspect();
        throw error;
      }
    })().finally(() => { current = undefined; });
  }

  // A computer whose controller cannot start used to retry every five seconds for good. On Windows
  // each attempt launches PowerShell helpers that compile C#: a mini computer with no pipelines ran
  // six of them every ten seconds for days. Keep the five-second retry for the first six failures
  // in a row (an update or handoff), then double the wait up to five minutes. A request for the
  // service asks for the next attempt at once.
  let failures = 0, retryAt = 0;
  function start() {
    if (stopped || timer) return;
    const reconcile = () => {
      if (Date.now() < retryAt) return;
      void tick().then(() => { failures = 0; retryAt = 0; }, error => {
        failures++;
        retryAt = failures < 6 ? 0 : Date.now() + Math.min(300000, 5000 * 2 ** Math.min(failures - 5, 6));
        if (!stopped) onError(error);
      });
    };
    timer = setInterval(reconcile, 5000);
    timer.unref();
    reconcile();
  }

  function close() {
    stopped = true;
    clearInterval(timer);
    disconnect();
  }

  const service = Object.fromEntries(serviceMethods.map(method => [method, (...args) => {
    if (stopped || !connection?.connected()) {
      retryAt = 0;
      return Promise.reject(Object.assign(Error('Pipeline controller is unavailable'), { code: 'PIPELINE_STARTING' }));
    }
    return connection.service[method](...args);
  }]));
  return { start, close, tick, service: { ...service, start, close },
    inspect: () => connection?.connected() ? status : { ready: false, phase: 'idle' } };
}

module.exports = { startResidentController, attachResidentController, createResidentControllerClient, serviceMethods };
