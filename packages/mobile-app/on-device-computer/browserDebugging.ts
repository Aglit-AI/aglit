import type { ExecuteOnDeviceComputerToolInput } from '@aglit-ai/types/generated/runtime-api-types';

type DebugAction = Extract<ExecuteOnDeviceComputerToolInput, { action: 'browser_evaluate' | 'browser_debug_console' | 'browser_debug_network' | 'browser_debug_frames' | 'browser_debug_scripts' | 'browser_script_source' }>;

/** Authored page-world source, kept as a literal so Metro/Hermes transforms cannot
 * introduce out-of-realm helper references. Privileged instrumentation, not a sandbox.
 */
const BROWSER_DEBUGGER_SOURCE = String.raw`function browserDebugger(query, expression) {
    const root = window;
    const key = '__aglitBrowserDebuggerV1';
    const cap = 100;
    const truncate = (value, length = 2000) => {
        try {
            return String(value).slice(0, length);
        }
        catch {
            return '[unprintable]';
        }
    };
    const url = (value, base = document.baseURI) => {
        try {
            const u = new URL(String(value), base);
            u.username = '';
            u.password = '';
            u.search = '';
            u.hash = '';
            return u.href.slice(0, 2048);
        }
        catch {
            return '[invalid URL]';
        }
    };
    const install = (w) => {
        if (w[key]?.document === w.document)
            return w[key];
        const d = w.document;
        const destinationURL = (value) => url(value, d.baseURI);
        const token = 'doc-' + Array.from(w.crypto.getRandomValues(new w.Uint32Array(4))).map(value => value.toString(16).padStart(8, '0')).join('');
        const state = { document: d, token, console: [], network: [], frames: new Map(), scripts: new Map(), seq: 0,
            started_at: Date.now(), console_dropped: 0, network_dropped: 0, hooks: { console: [], fetch: false, xhr: false } };
        Object.defineProperty(w, key, { configurable: true, value: state });
        const push = (kind, entry) => {
            entry.id = ++state.seq;
            entry.time = Date.now();
            state[kind].push(entry);
            if (state[kind].length > cap) {
                state[kind].shift();
                state[kind + '_dropped']++;
            }
        };
        // Do not stringify arbitrary objects: getters/toJSON/proxies can execute page code.
        const printable = (v) => v === null ? 'null' : ['string', 'number', 'boolean', 'undefined', 'bigint'].includes(typeof v)
            ? truncate(v) : '[' + typeof v + ']';
        for (const level of ['debug', 'log', 'info', 'warn', 'error']) {
            const original = w.console[level];
            if (typeof original !== 'function') continue;
            const hook = function (...args) {
                try {
                    push('console', { level, text: args.slice(0, 12).map(printable).join(' ').slice(0, 2000) });
                }
                catch { }
                return Reflect.apply(original, this, args);
            };
            try { w.console[level] = hook; if (w.console[level] === hook) state.hooks.console.push(level); } catch {}
        }
        w.addEventListener('error', (event) => push('console', { level: 'error', text: truncate(event.message), source: destinationURL(event.filename), line: event.lineno }));
        w.addEventListener('unhandledrejection', (event) => push('console', { level: 'error', text: 'Unhandled rejection: ' + printable(event.reason) }));
        if (typeof w.fetch === 'function') {
            const original = w.fetch;
            const hook = function (...args) {
                const started = Date.now();
                const input = args[0];
                // Request bodies, headers, cookies, query strings and response bodies are not retained.
                const destination = destinationURL(typeof input === 'string' || input instanceof w.URL ? input : input?.url);
                const method = truncate(args[1]?.method || input?.method || 'GET', 20);
                const entry = { transport: 'fetch', url: destination, method, status: null, outcome: 'pending', duration_ms: 0 };
                push('network', entry);
                let result;
                try {
                    result = Reflect.apply(original, this, args);
                }
                catch (error) {
                    entry.outcome = 'failed';
                    entry.duration_ms = Date.now() - started;
                    throw error;
                }
                // Preserve fulfillment values and rejection; instrumentation wraps the promise.
                return result.then((response) => { entry.status = response.status; entry.outcome = 'response'; entry.duration_ms = Date.now() - started; return response; }, (error) => { entry.outcome = 'failed'; entry.duration_ms = Date.now() - started; throw error; });
            };
            try { w.fetch = hook; state.hooks.fetch = w.fetch === hook; } catch {}
        }
        const proto = w.XMLHttpRequest?.prototype;
        if (proto) {
            const open = proto.open, send = proto.send, requests = new WeakMap();
            const openHook = function (...args) { const result = Reflect.apply(open, this, args); requests.set(this, { transport: 'xhr', method: truncate(args[0], 20), url: destinationURL(args[1]) }); return result; };
            const sendHook = function (...args) {
                const entry = { ...requests.get(this), status: null, outcome: 'pending', duration_ms: 0 };
                const started = Date.now();
                push('network', entry);
                const finished = () => { entry.status = this.status; entry.outcome = this.status ? 'response' : 'failed'; entry.duration_ms = Date.now() - started; };
                this.addEventListener('loadend', finished, { once: true });
                try {
                    return Reflect.apply(send, this, args);
                }
                catch (error) {
                    this.removeEventListener('loadend', finished);
                    entry.outcome = 'failed';
                    throw error;
                }
            };
            try {
                proto.open = openHook; proto.send = sendHook;
                state.hooks.xhr = proto.open === openHook && proto.send === sendHook;
                if (!state.hooks.xhr) { if (proto.open === openHook) proto.open = open; if (proto.send === sendHook) proto.send = send; }
            } catch { try { if (proto.open === openHook) proto.open = open; if (proto.send === sendHook) proto.send = send; } catch {} }
        }
        return state;
    };
    const top = install(root);
    const resolveFrame = (ref, depth = 0) => {
        const binding = top.frames.get(ref);
        if (depth > 16) throw new Error('Frame nesting limit exceeded.');
        const parentDocument = binding?.parent_ref ? resolveFrame(binding.parent_ref, depth + 1).document : root.document;
        if (depth > 16 || !binding || !binding.element.isConnected || binding.element.ownerDocument !== parentDocument ||
            binding.element.contentDocument !== binding.document || !binding.document) {
            throw new Error('Frame is stale or cross-origin. List frames again.');
        }
        return binding;
    };
    let w = query.frame_ref ? resolveFrame(query.frame_ref).element.contentWindow : root;
    const state = install(w), d = w.document;
    const base = { version: 1, document_ref: state.token, url: url(d.URL), privileged: true, observations_untrusted: true,
        capture_started_at: state.started_at, capture_hooks: state.hooks };
    const page = (values, dropped = 0) => {
        const offset = query.offset || 0, limit = query.limit || 50;
        return { ...base, entries: values.slice(offset, offset + limit), total: values.length, dropped, next_offset: offset + limit < values.length ? offset + limit : null };
    };
    if (query.action === 'browser_evaluate') {
        // expression is constructed as source at the call site so it executes in the target realm.
        return Promise.resolve(w === root && expression ? expression() : w.eval('(' + query.script + '\n)')).then((value) => {
            let json;
            try {
                json = JSON.stringify(value);
            }
            catch {
                throw new Error('Result must be JSON serializable. Return a bounded projection.');
            }
            if (json !== undefined && json.length > 64000)
                throw new Error('Result exceeds 64000 characters. Return a smaller projection.');
            return { ...base, value: json === undefined ? null : JSON.parse(json), undefined: json === undefined };
        });
    }
    if (query.action === 'browser_debug_console')
        return page(state.console, state.console_dropped);
    if (query.action === 'browser_debug_network')
        return { ...page(state.network, state.network_dropped),
            coverage: 'Page fetch/XHR after capture starts. No bodies/headers, workers, WebSockets, redirects or full native network log.',
            resources: w.performance.getEntriesByType('resource').slice(-100).map((e) => ({ url: url(e.name), initiator: e.initiatorType, duration_ms: Math.round(e.duration), status: e.responseStatus || null })) };
    if (query.action === 'browser_debug_frames') {
        const entries = Array.from(d.querySelectorAll('iframe,frame')).slice(0, 100).map((element) => {
            let child = null;
            try {
                child = element.contentDocument;
            }
            catch { }
            let ref;
            for (const [id, binding] of top.frames)
                if (binding.element === element && binding.document === child && binding.parent_ref === query.frame_ref)
                    ref = id;
            if (!ref) {
                ref = top.token + '/frame-' + (++top.seq);
                top.frames.set(ref, { element, document: child, parent_ref: query.frame_ref });
            }
            return { frame_ref: ref, url: url(element.src), name: truncate(element.name, 100), same_origin: !!child, evaluable: !!child };
        });
        // Bound the registry while retaining current references; old evicted refs fail closed.
        while (top.frames.size > 200)
            top.frames.delete(top.frames.keys().next().value);
        return { ...page(entries), coverage: 'Direct child frames. Same-origin frames are evaluable; cross-origin frames are metadata only.' };
    }
    if (query.action === 'browser_debug_scripts') {
        const entries = Array.from(d.scripts).slice(0, 1000).map((element) => {
            let ref;
            for (const [id, binding] of state.scripts)
                if (binding.element === element && binding.src === element.src)
                    ref = id;
            if (!ref) {
                ref = state.token + '/script-' + (++state.seq);
                state.scripts.set(ref, { element, src: element.src });
            }
            return { source_ref: ref, url: element.src ? url(element.src) : null, kind: element.src ? 'external' : 'inline', type: element.type || 'text/javascript' };
        });
        while (state.scripts.size > 1000)
            state.scripts.delete(state.scripts.keys().next().value);
        return { ...page(entries), coverage: 'DOM script elements; excludes dynamic imports, eval-generated code and removed scripts.' };
    }
    if (query.action === 'browser_script_source') {
        const binding = state.scripts.get(query.source_ref);
        if (!binding || !binding.element.isConnected || binding.element.ownerDocument !== d || binding.element.src !== binding.src) {
            throw new Error('Script reference is stale. List scripts again.');
        }
        const read = (source, provenance) => {
            if (w.document !== d || !binding.element.isConnected || binding.element.src !== binding.src)
                throw new Error('Document or script changed during source read.');
            const offset = query.offset || 0, limit = query.limit || 8000;
            return { ...base, source_ref: query.source_ref, provenance, text: source.slice(offset, offset + limit), total: source.length,
                next_offset: offset + limit < source.length ? offset + limit : null };
        };
        if (!binding.src) {
            if (binding.element.textContent.length > 1048576) throw new Error('Inline source exceeds 1 MiB limit.');
            return read(binding.element.textContent, 'Current inline DOM text');
        }
        const destination = new w.URL(binding.src, d.baseURI);
        if (destination.origin !== w.location.origin)
            throw new Error('Cross-origin script source requires an external debugger; source read does not bypass CORS.');
        return w.fetch(destination.href, { credentials: 'same-origin', redirect: 'error' }).then(async (response) => {
            if (!response.ok)
                throw new Error('Source request failed: ' + response.status);
            // Read a bounded stream; never load an unlimited response merely to paginate it.
            const reader = response.body?.getReader();
            if (!reader)
                throw new Error('Streaming source read unavailable.');
            const decoder = new w.TextDecoder();
            let source = '', bytes = 0;
            try {
                while (true) {
                    const item = await reader.read();
                    if (item.done)
                        break;
                    bytes += item.value.byteLength;
                    if (bytes > 1048576)
                        throw new Error('Source exceeds 1 MiB limit.');
                    source += decoder.decode(item.value, { stream: true });
                }
                source += decoder.decode();
            }
            finally {
                await reader.cancel();
            }
            return read(source, 'Re-fetched same-origin source; may differ from originally executed bytes');
        });
    }
    throw new Error('Unsupported browser debugger action');
}`;

export function browserDebuggerScript(action: DebugAction): string {
  // Caller script is data until the privileged evaluator explicitly executes it.
  return `(${BROWSER_DEBUGGER_SOURCE})(${JSON.stringify(action)}${action.action === 'browser_evaluate' ? ',()=>(' + action.script + '\n)' : ''})`;
}
