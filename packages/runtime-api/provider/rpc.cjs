/** Provider protocol only: never starts processes, reads credentials or grants approvals. */
class ProviderRpc {
  constructor(write) {
    this.write = write;
    this.sequence = 0;
    this.pending = new Map();
    this.late = new Map();
  }

  get pendingCount() { return this.pending.size; }

  request(method, params, options) {
    const id = ++this.sequence;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        if (options.onLateResult) {
          this.late.set(id, {
            receive: options.onLateResult,
            timer: setTimeout(() => this.late.delete(id), options.lateTimeoutMs ?? 60000),
          });
        }
        reject(new Error(options.timeoutMessage ?? `${method} timed out`));
      }, options.timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      const failed = error => {
        const request = this.pending.get(id);
        if (request) {
          clearTimeout(request.timer);
          this.pending.delete(id);
          request.reject(error);
        }
        const late = this.late.get(id);
        if (late) { clearTimeout(late.timer); this.late.delete(id); }
      };
      try {
        // Handle synchronous stdio writes and asynchronous native bridges alike.
        const sent = this.write({ id, method, params });
        if (sent) Promise.resolve(sent).catch(failed);
      } catch (error) { failed(error); }
    });
  }

  /** Responses only. Server requests (including approvals) must reach host policy. */
  receive(message) {
    if (message.method || typeof message.id !== 'number') return false;
    const late = this.late.get(message.id);
    if (late) {
      clearTimeout(late.timer); this.late.delete(message.id);
      if (!message.error) late.receive(message.result);
    }
    const request = this.pending.get(message.id);
    if (request) {
      clearTimeout(request.timer); this.pending.delete(message.id);
      if (message.error) {
        const error = new Error(message.error.message);
        if (typeof message.error.code === 'number') error.code = message.error.code;
        request.reject(error);
      } else request.resolve(message.result);
    }
    return Boolean(late || request);
  }

  /** Invalidate a transport generation without reusing request IDs on reconnect. */
  reset(error) {
    for (const request of this.pending.values()) {
      clearTimeout(request.timer); request.reject(error);
    }
    this.pending.clear();
    for (const request of this.late.values()) clearTimeout(request.timer);
    this.late.clear();
  }
}
module.exports = { ProviderRpc };
