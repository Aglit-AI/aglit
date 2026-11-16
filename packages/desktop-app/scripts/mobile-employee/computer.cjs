'use strict';

const vm = require('node:vm');
const { validateComputer, validateControl } = require('./contract.cjs');

const documentation = `Mobile cua API (this employee's assigned iPhone only):
Initialize with globalThis.phone = await cua.getApp('iPhone'); or await cua.getState().
Store persistent targets on globalThis; later calls can use phone directly. Supported phone methods:
await phone.screenshot();
await phone.click({x: 100, y: 200});
await phone.typeText({text: 'hello'});
await phone.pressKey({key: 'Home'}); keys: Home, Enter, Backspace, VolumeUp, VolumeDown.
await phone.scroll({direction: 'down'}); directions: up, down, left, right.
await phone.drag({start_x: 100, start_y: 200, end_x: 100, end_y: 500, duration_ms: 350});
Coordinates are pixels of the last screenshot. View before input; inspect returned proof.
Actions automatically return the original phone screenshot. Use capture with target_variable: 'phone' for final proof.
There are no host filesystem, shell, browser, application installation or device-selection APIs.
Code executes on the authorized employee computer; phone operations retain their registered-device authorization.
Do not retry uncertain mutations automatically. close discards JavaScript bindings without closing phone apps.`;

function createComputer(control) {
  let context, busy = false, output, lastResult;
  let targets;
  const perform = async args => {
    validateControl(args);
    const result = await control(args);
    lastResult = result;
    return { ...result, image: undefined };
  };
  function initialize() {
    targets = new WeakSet();
    const phone = Object.freeze({
      screenshot: () => perform({ action: 'view' }),
      click: args => perform({ ...args, action: 'click' }),
      typeText: args => perform({ ...args, action: 'type' }),
      pressKey: args => perform({ ...args, action: 'key' }),
      scroll: args => perform({ ...args, action: 'scroll' }),
      drag: args => perform({ ...args, action: 'drag' }),
    });
    targets.add(phone);
    const describe = async () => { output.push(documentation); await phone.screenshot(); return phone; };
    context = vm.createContext({
      cua: Object.freeze({
        getApp: async name => { if (name !== 'iPhone') throw Error('Only the assigned iPhone is available'); return describe(); },
        getState: async () => { await describe(); return { apps: [{ name: 'iPhone', platform: 'ios' }], documentation }; },
      }),
      console: Object.freeze({ log: (...values) => { if (output.join('\n').length < 4096) output.push(values.map(String).join(' ').slice(0, 4096)); } }),
    });
  }
  return async args => {
    validateComputer(args);
    if (busy) throw Error('Computer runtime is busy');
    busy = true;
    output = []; lastResult = undefined;
    try {
      if (args.action === 'close') { context = undefined; targets = undefined; return { success: true }; }
      if (!context) initialize();
      if (args.action === 'capture') {
        const target = vm.runInContext(args.target_variable, context, { timeout: 1000 });
        if (!targets.has(target)) throw Error('Capture requires an initialized iPhone variable');
        await target.screenshot();
      } else {
        // Node's vm context is not a security boundary. The caller requires
        // unrestricted control profiles and revalidates every phone operation.
        await vm.runInContext(`(async () => { ${args.code}\n })()`, context, { timeout: 1000 });
      }
      return { success: true, ...lastResult, output: output.join('\n').slice(0, 8192) };
    } finally { busy = false; }
  };
}

module.exports = { createComputer };
