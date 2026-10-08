import assert from 'node:assert/strict';
import test from 'node:test';
import { EventEmitter, getEventListeners } from 'node:events';
import {
  readHttpRouteAdmission,
  readRouteAdmission,
  RouteAdmissionTimeoutError,
} from './route-admission';

const deferred = <T>() => {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
};

test('stalled routing settings fail closed before admission and cannot execute when the read finishes later', async () => {
  const settings = deferred<{ runInVirtualMachine: boolean }>();
  let actions = 0;
  const request = readRouteAdmission(() => settings.promise, {
    timeoutMs: 10,
  }).then(() => {
    actions++;
  });
  await assert.rejects(request, RouteAdmissionTimeoutError);
  settings.resolve({ runInVirtualMachine: false });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(actions, 0);
});

test('a disconnected request releases admission while the shared settings read remains usable', async () => {
  const settings = deferred<number>();
  const controller = new AbortController();
  let actions = 0;
  const abandoned = readRouteAdmission(() => settings.promise, {
    signal: controller.signal,
  }).then(() => {
    actions++;
  });
  const another = readRouteAdmission(() => settings.promise);
  const reason = new Error('caller disconnected');
  controller.abort(reason);
  await assert.rejects(abandoned, (error) => error === reason);
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
  settings.resolve(42);
  assert.equal(await another, 42);
  assert.equal(actions, 0);
});

test('successful settings reads and definitive failures retain their result and clean up listeners', async () => {
  const controller = new AbortController();
  assert.equal(await readRouteAdmission(async () => 42, { signal: controller.signal }), 42);
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
  const denied = new Error('settings access denied');
  await assert.rejects(
    readRouteAdmission(async () => {
      throw denied;
    }),
    (error) => error === denied
  );
});

test('an already disconnected caller never starts the admission read', async () => {
  const controller = new AbortController();
  controller.abort(new Error('disconnected'));
  let reads = 0;
  await assert.rejects(
    readRouteAdmission(
      async () => {
        reads++;
        return 42;
      },
      { signal: controller.signal }
    )
  );
  assert.equal(reads, 0);
});

test('HTTP disconnect during admission releases request/response listeners and never admits late settings', async () => {
  const req = new EventEmitter();
  const res = new EventEmitter();
  const settings = deferred<number>();
  let actions = 0;
  const admission = readHttpRouteAdmission(req, res, () => settings.promise).then(() => {
    actions++;
  });
  res.emit('close');
  await assert.rejects(admission, /disconnected during routing admission/);
  assert.equal(req.listenerCount('aborted'), 0);
  assert.equal(res.listenerCount('close'), 0);
  settings.resolve(42);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(actions, 0);
});

test('HTTP admission cleans up listeners after success and definitive read failure', async () => {
  const req = new EventEmitter();
  const res = new EventEmitter();
  assert.equal(await readHttpRouteAdmission(req, res, async () => 42), 42);
  await assert.rejects(
    readHttpRouteAdmission(req, res, async () => {
      throw new Error('denied');
    }),
    /denied/
  );
  assert.equal(req.listenerCount('aborted'), 0);
  assert.equal(res.listenerCount('close'), 0);
});
