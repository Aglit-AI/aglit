'use strict';

const { validateControl } = require('./contract.cjs');

function createPhoneController(binding, { bridgeToken = '', signal, assertCurrent = async () => {} } = {}) {
  let frame;
  const bridgeUrl = new URL(binding.bridge_url);
  if (!['http:', 'https:'].includes(bridgeUrl.protocol) || bridgeUrl.username ||
      bridgeUrl.password || bridgeUrl.pathname !== '/' || bridgeUrl.search || bridgeUrl.hash) {
    throw Error('A fixed bridge origin is required');
  }
  const bridge = async (route, payload) => {
    await assertCurrent();
    const response = await fetch(new URL(route, bridgeUrl), {
      method: 'POST', redirect: 'error',
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(35000)]) : AbortSignal.timeout(35000),
      headers: { 'content-type': 'application/json', ...(bridgeToken ? { authorization: `Bearer ${bridgeToken}` } : {}) },
      body: JSON.stringify({ ...payload, udid: binding.device_id }),
    });
    if (!response.ok) throw Error('Phone bridge rejected the operation: HTTP ' + response.status);
    const result = await response.json();
    if (result.ok !== true || result.error || result.success === false) throw Error('Phone operation failed');
    return result;
  };
  const capture = async () => {
    const bytes = Buffer.from((await bridge('/screenshot', { allowWda: false, systemUi: false })).pngBase64 || '', 'base64');
    if (bytes.length < 24 || bytes.length > 24 * 1024 * 1024 ||
        !bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) {
      throw Error('Phone did not return a PNG screenshot');
    }
    const width = bytes.readUInt32BE(16), height = bytes.readUInt32BE(20);
    if (!width || !height || width > 16384 || height > 16384) throw Error('Invalid phone dimensions');
    frame = { width, height };
    return { width, height, image: { type: 'image', mimeType: 'image/png', data: bytes.toString('base64') } };
  };
  const point = (x, y) => {
    if (!frame || x < 0 || y < 0 || x >= frame.width || y >= frame.height) {
      throw Error('View the phone first; coordinates must be within that screenshot');
    }
  };
  const perform = async input => {
    validateControl(input);
    if (['view', 'screenshot'].includes(input.action)) return capture();
    if (!frame) throw Error('View the phone before input');
    // Capture again before mutation: never apply coordinates from an old orientation.
    const previous = frame;
    await capture();
    if (previous.width !== frame.width || previous.height !== frame.height) {
      frame = undefined;
      throw Error('Phone orientation changed; view again before input');
    }
    let action, payload;
    if (input.action === 'click') {
      point(input.x, input.y);
      action = 'tap'; payload = { x: input.x, y: input.y };
    } else if (input.action === 'drag' || input.action === 'scroll') {
      let sx, sy, ex, ey;
      if (input.action === 'drag') {
        ({ start_x: sx, start_y: sy, end_x: ex, end_y: ey } = input);
      } else {
        sx = ex = Math.floor(frame.width / 2); sy = ey = Math.floor(frame.height / 2);
        const vertical = ['up', 'down'].includes(input.direction);
        const distance = Math.floor((vertical ? frame.height : frame.width) / 4);
        const sign = ['down', 'right'].includes(input.direction) ? -1 : 1;
        if (vertical) { sy -= sign * distance; ey += sign * distance; }
        else { sx -= sign * distance; ex += sign * distance; }
      }
      point(sx, sy); point(ex, ey);
      action = 'swipe'; payload = { startX: sx, startY: sy, endX: ex, endY: ey, duration: (input.duration_ms ?? 350) / 1000 };
    } else if (input.action === 'type') {
      action = 'type'; payload = { text: input.text };
    } else {
      const keys = {
        Home: 'home', Enter: '\n', Backspace: '\uE003',
        VolumeUp: 'volume-up', VolumeDown: 'volume-down',
      };
      const value = keys[input.key];
      action = ['Enter', 'Backspace'].includes(input.key) ? 'type' : 'press';
      payload = action === 'type' ? { text: value } : { button: value };
    }
    try {
      await bridge('/mobile-action', { action, ...payload, coordinateSpaceWidth: frame.width, coordinateSpaceHeight: frame.height });
    } catch (error) {
      frame = undefined;
      throw error;
    }
    // A post-action frame is proof, never an excuse to replay an uncertain mutation.
    try { return { success: true, action: input.action, ...await capture() }; }
    catch { frame = undefined; return { success: true, action: input.action, proof_unavailable: true }; }
  };
  let queue = Promise.resolve();
  return input => {
    const result = queue.then(() => perform(input));
    queue = result.catch(() => {});
    return result;
  };
}

module.exports = { createPhoneController };
