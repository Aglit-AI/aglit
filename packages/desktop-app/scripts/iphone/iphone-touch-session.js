const path = require('node:path');
const { spawn } = require('node:child_process');
const readline = require('node:readline');

const IDLE_CLOSE_MS = 300_000;

/** One long-lived CoreDevice touch process per iPhone. It never starts XCTest. */
class IphoneTouchSessions {
  constructor({ python, tunnelPort }) {
    this.python = python;
    this.tunnelPort = tunnelPort;
    this.sessions = new Map();
  }

  open(udid) {
    const existing = this.sessions.get(udid);
    if (existing) return existing;
    const child = spawn(this.python, [path.join(__dirname, 'iphone-touch-session.py'), udid, String(this.tunnelPort)],
      { stdio: ['pipe', 'pipe', 'ignore'] });
    const session = { child, pending: new Map(), nextId: 1, idleTimer: null, display: null, error: '' };
    this.sessions.set(udid, session);
    session.ready = new Promise((resolve, reject) => {
      const end = () => {
        if (this.sessions.get(udid) === session) this.sessions.delete(udid);
        clearTimeout(session.idleTimer);
        const message = session.error || 'iPhone touch connection closed';
        reject(new Error(message));
        for (const settle of session.pending.values()) settle({ ok: false, sent: true, error: message });
        session.pending.clear();
      };
      child.once('error', error => { session.error = error.message; end(); });
      child.once('close', end);
      child.stdin.on('error', () => {});
      readline.createInterface({ input: child.stdout }).on('line', line => {
        let message;
        try { message = JSON.parse(line); } catch { return; }
        if (message.event === 'ready') {
          session.display = message.display;
          resolve(session);
        } else if (message.event) {
          session.error = message.error || message.event;
        } else {
          session.pending.get(message.id)?.(message);
          session.pending.delete(message.id);
        }
      });
    });
    session.ready.catch(() => {});
    return session;
  }

  close(udid) {
    const session = this.sessions.get(udid);
    if (!session) return;
    this.sessions.delete(udid);
    // Closing stdin (also when the bridge exits) lets the process stop the screen
    // stream. Killing it can leave the phone's camera and microphone blocked.
    session.child.stdin.end();
    setTimeout(() => session.child.kill(), 12_000).unref();
  }

  /** `build` receives the display size and returns the request. Nothing is sent after `timeoutMs`. */
  async send(udid, build, timeoutMs) {
    const deadline = Date.now() + timeoutMs;
    let result;
    // A second attempt is made only when the phone received nothing.
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const session = this.open(udid);
      clearTimeout(session.idleTimer);
      let timer;
      const expired = new Promise(resolve => {
        timer = setTimeout(() => resolve(null), Math.max(1, deadline - Date.now()));
      });
      try {
        const ready = await Promise.race([session.ready, expired]);
        if (!ready) throw new Error('iPhone touch connection did not open in time; no input was sent');
        const id = session.nextId++;
        const answer = new Promise(resolve => session.pending.set(id, resolve));
        session.child.stdin.write(`${JSON.stringify({ ...build(session.display), id })}\n`);
        result = await Promise.race([answer, expired]);
        if (!result) {
          this.close(udid);
          return { ok: false, backend: 'coredevice-touch', error: 'iPhone did not confirm the input in time; it was not repeated' };
        }
      } catch (error) {
        this.close(udid);
        result = { ok: false, sent: false, error: error.message };
      } finally {
        clearTimeout(timer);
      }
      if (result.ok) {
        session.idleTimer = setTimeout(() => this.close(udid), IDLE_CLOSE_MS);
        session.idleTimer.unref();
        return { ok: true, backend: 'coredevice-touch', ...(result.backlightState ? { backlightState: result.backlightState } : {}) };
      }
      console.warn('[host-ios-device-bridge] iPhone touch failed', { udid, attempt, sent: result.sent, error: result.error });
      if (result.sent !== false || Date.now() >= deadline) break;
      this.close(udid);
    }
    return { ok: false, backend: 'coredevice-touch', error: result.error };
  }
}

/** Convert the caller's coordinates to fractions of the portrait panel. */
function panelFraction(display, payload, x, y) {
  const numbers = [Number(x), Number(y)];
  if (!numbers.every(Number.isFinite)) throw new Error('iPhone touch requires numeric x and y coordinates');
  const width = Number(payload.coordinateSpaceWidth);
  const height = Number(payload.coordinateSpaceHeight);
  if (width > 0 && height > 0) return { x: numbers[0] / width, y: numbers[1] / height };
  if (payload.coordinateSpaceWidth !== undefined || payload.coordinateSpaceHeight !== undefined) {
    throw new Error('Cannot map iPhone screenshot coordinates without valid display dimensions');
  }
  const points = { width: display.width / display.scale, height: display.height / display.scale };
  const pixels = payload.coordinatesArePoints !== true && (numbers[0] > points.width || numbers[1] > points.height);
  const size = pixels ? display : points;
  return { x: numbers[0] / size.width, y: numbers[1] / size.height };
}

/** Map a bridge action to touch input, or null when touch alone cannot perform it. */
function touchRequest(payload) {
  const { action } = payload;
  if (Number(payload.coordinateSpaceWidth) > Number(payload.coordinateSpaceHeight)) return null;
  const at = (display, x, y) => panelFraction(display, payload, x, y);
  if (action === 'tap' && !String(payload.selector || '').trim()) {
    return display => ({ action: 'touch', ...at(display, payload.x, payload.y) });
  }
  if (action === 'swipe' || action === 'drag') {
    return display => {
      const end = at(display, payload.endX, payload.endY);
      return { action: 'touch', ...at(display, payload.startX, payload.startY), endX: end.x, endY: end.y,
        duration: Number(payload.duration ?? 0.2) };
    };
  }
  if (action === 'press' && payload.x !== undefined && payload.y !== undefined) {
    return display => ({ action: 'touch', ...at(display, payload.x, payload.y), duration: Number(payload.duration) || 1.25 });
  }
  if (action === 'press' && String(payload.button || 'home').trim().toLowerCase() === 'home') {
    return () => ({ action: 'button', button: 'home' });
  }
  if (action === 'type' && /^[\x20-\x7e\n\t\x08\x7f]+$/.test(String(payload.text ?? ''))) {
    return () => ({ action: 'type', text: String(payload.text) });
  }
  return null;
}

module.exports = { IphoneTouchSessions, touchRequest };
