"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.validateCodexMemorySearchQuery = validateCodexMemorySearchQuery;
exports.validateCodexMemoryReadQuery = validateCodexMemoryReadQuery;
exports.createCodexNativeMemoryBackend = createCodexNativeMemoryBackend;
function encodedByteLength(value) {
    let bytes = 0;
    for (const character of JSON.stringify(value)) {
        const point = character.codePointAt(0);
        bytes += point <= 0x7f ? 1 : point <= 0x7ff ? 2 : point <= 0xffff ? 3 : 4;
    }
    return bytes;
}
const isRecord = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const integer = (v, low, high) => Number.isSafeInteger(v) && v >= low && v <= high;
const deviceId = (v) => typeof v === 'string' && /^[A-Za-z0-9._-]{1,128}$/.test(v) && v !== '.' && v !== '..';
const memoryPath = (v) => typeof v === 'string' && v.length > 0 && v.length <= 4096 &&
    !v.includes(String.fromCharCode(92)) && !Array.from(v).some(c => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127) &&
    v.split('/').every(part => !!part && part !== '.' && part !== '..');
function closed(value, keys) {
    if (Object.keys(value).some(key => !keys.includes(key)))
        throw Error('Unsupported native memory argument');
}
function validateCodexMemorySearchQuery(value) {
    if (!isRecord(value))
        throw Error('Invalid native memory query');
    closed(value, ['queries', 'match_mode', 'path', 'cursor', 'context_lines', 'case_sensitive', 'normalized', 'max_results']);
    if (!Array.isArray(value.queries) || !value.queries.length || value.queries.length > 32 ||
        value.queries.some(q => typeof q !== 'string' || !q.trim() || q.length > 4096) ||
        value.cursor != null || value.path != null && !memoryPath(value.path) ||
        value.context_lines != null && !integer(value.context_lines, 0, 100) ||
        value.max_results != null && !integer(value.max_results, 1, 200) ||
        value.case_sensitive != null && typeof value.case_sensitive !== 'boolean' ||
        value.normalized != null && typeof value.normalized !== 'boolean')
        throw Error('Invalid native memory search');
    if (value.match_mode != null) {
        if (!isRecord(value.match_mode))
            throw Error('Invalid native memory match mode');
        const mode = value.match_mode;
        closed(mode, mode.type === 'all_within_lines' ? ['type', 'line_count'] : ['type']);
        if (!['any', 'all_on_same_line', 'all_within_lines'].includes(String(mode.type)) ||
            mode.type === 'all_within_lines' && !integer(mode.line_count, 1, 1000))
            throw Error('Invalid native memory match mode');
    }
    // Copy data across the authority boundary; never retain mutable model objects.
    const result = JSON.parse(JSON.stringify(value));
    delete result.cursor;
    return result;
}
function validateCodexMemoryReadQuery(value, requireDevicePrefix = true) {
    if (!isRecord(value))
        throw Error('Invalid native memory read');
    closed(value, ['path', 'line_offset', 'max_lines', 'max_tokens']);
    if (!memoryPath(value.path) || requireDevicePrefix && !value.path.startsWith('devices/') ||
        value.line_offset != null && !integer(value.line_offset, 1, Number.MAX_SAFE_INTEGER) ||
        value.max_lines != null && !integer(value.max_lines, 1, 10000) ||
        value.max_tokens != null && !integer(value.max_tokens, 1, 20000))
        throw Error('Invalid native memory read');
    return JSON.parse(JSON.stringify(value));
}
function validateSnapshot(snapshot) {
    if (!snapshot.ownerId || !Array.isArray(snapshot.peers))
        throw Error('Native memory account unavailable');
    const seen = new Set();
    return snapshot.peers.filter(peer => {
        if (!deviceId(peer.deviceId) || !/^[a-f0-9]{64}$/.test(peer.identityFingerprint) ||
            seen.has(peer.deviceId))
            return false;
        seen.add(peer.deviceId);
        return true;
    }).sort((a, b) => a.deviceId.localeCompare(b.deviceId));
}
/** No listener, process environment changes, or model-facing tool registration. */
function createCodexNativeMemoryBackend(authority, options) {
    // Trusted mobile factory configuration, never a model/tool argument.
    if (options !== undefined && (!isRecord(options) || Object.keys(options).some(key => key !== 'snapshotTimeoutMs') || options.snapshotTimeoutMs !== 10000))
        throw Error('Unsupported native memory authority configuration');
    return async (tool, body, parentSignal) => {
        if (!isRecord(body) || body.version !== 1)
            throw Error('Unsupported native memory backend version');
        closed(body, ['version', 'query']);
        const query = tool === 'search' ? validateCodexMemorySearchQuery(body.query) : tool === 'read' ? validateCodexMemoryReadQuery(body.query) : null;
        if (!query)
            throw Error('Unsupported native memory backend operation');
        const abort = new AbortController();
        let memoryPhase = 'snapshot';
        let deadline;
        const cancel = () => abort.abort();
        parentSignal.addEventListener('abort', cancel, { once: true });
        if (parentSignal.aborted)
            abort.abort();
        const expired = new Promise((_, reject) => {
            const stop = () => reject(Object.assign(Error('Native memory retrieval unavailable'), {memoryPhase}));
            abort.signal.addEventListener('abort', stop, { once: true });
            if (abort.signal.aborted)
                stop();
            deadline = setTimeout(() => abort.abort(), options?.snapshotTimeoutMs ?? 3000);
        });
        const bounded = (pending) => Promise.race([pending, expired]);
        try {
            const snapshot = await bounded(authority.snapshot(abort.signal));
            const peers = validateSnapshot(snapshot);
            if (options?.snapshotTimeoutMs) {
                clearTimeout(deadline);
                deadline = setTimeout(() => abort.abort(), 3000);
            }
            memoryPhase = 'initial-authority';
            await bounded(authority.assertCurrent(snapshot, abort.signal));
            if (tool === 'read') {
                memoryPhase = 'read';
                const input = query;
                const [, origin, ...parts] = input.path.split('/');
                const peer = peers.find(peer => peer.deviceId === origin);
                if (!peer || !parts.length)
                    throw Error('Originating memory device unavailable');
                const path = parts.join('/');
                await bounded(authority.assertCurrent(snapshot, abort.signal));
                const response = await bounded(authority.read(peer, { ...input, path }, abort.signal));
                await bounded(authority.assertCurrent(snapshot, abort.signal));
                if (response.path !== path || !integer(response.start_line_number, 1, Number.MAX_SAFE_INTEGER) ||
                    typeof response.content !== 'string' || response.content.length > 128 * 1024 ||
                    typeof response.truncated !== 'boolean')
                    throw Error('Invalid originating memory response');
                return { version: 1, ...response, path: input.path };
            }
            const input = query;
            memoryPhase = 'search';
            const scoped = input.path?.startsWith('devices/') === true;
            let searchInput = input;
            let selected = peers.slice(0, 64);
            if (scoped) {
                const [, origin, ...parts] = input.path.split('/');
                const peer = peers.find(peer => peer.deviceId === origin);
                if (!peer)
                    throw Error('Originating memory device unavailable');
                selected = [peer];
                searchInput = { ...input, path: parts.length ? parts.join('/') : null };
            }
            const results = [];
            let cursor = 0;
            let partial = (snapshot.unavailablePeers ?? 0) > 0 || !scoped && peers.length > selected.length;
            // Every bounded enrolled peer starts within the same deadline.
            // An offline first batch must not starve later online computers.
            await Promise.all(Array.from({ length: selected.length }, async () => {
                while (cursor < selected.length && !abort.signal.aborted) {
                    const index = cursor++;
                    const peer = selected[index];
                    try {
                        await bounded(authority.assertCurrent(snapshot, abort.signal));
                        const response = await bounded(authority.search(peer, searchInput, abort.signal));
                        await bounded(authority.assertCurrent(snapshot, abort.signal));
                        results[index] = response;
                    }
                    catch {
                        partial = true;
                    }
                }
            }));
            // Revocation discards every result, including successes from earlier peers.
            let revocationDeadline;
            const revocationAbort = new AbortController();
            const revoke = () => revocationAbort.abort();
            parentSignal.addEventListener('abort', revoke, { once: true });
            if (parentSignal.aborted)
                revoke();
            try {
                await Promise.race([authority.assertCurrent(snapshot, revocationAbort.signal), new Promise((_, reject) => {
                        revocationDeadline = setTimeout(() => { revoke(); reject(Error('Native memory authority unavailable')); }, 500);
                    })]);
            }
            finally {
                if (revocationDeadline)
                    clearTimeout(revocationDeadline);
                parentSignal.removeEventListener('abort', revoke);
                revoke();
            }
            if (parentSignal.aborted)
                throw Error('Native memory retrieval cancelled');
            const matches = [];
            const seen = new Set();
            let bytes = 0;
            let truncated = false;
            for (let index = 0; index < selected.length; index++) {
                const response = results[index];
                if (!response) {
                    partial = true;
                    continue;
                }
                if (!Array.isArray(response.matches)) {
                    partial = true;
                    continue;
                }
                truncated ||= response.truncated === true || response.matches.length > 200;
                for (const match of response.matches.slice(0, 200)) {
                    if (!match || !memoryPath(match.path) || match.path.startsWith('devices/') ||
                        !integer(match.match_line_number, 1, Number.MAX_SAFE_INTEGER) ||
                        !integer(match.content_start_line_number, 1, Number.MAX_SAFE_INTEGER) ||
                        typeof match.content !== 'string' || match.content.length > 32768 ||
                        !Array.isArray(match.matched_queries) || !match.matched_queries.length ||
                        match.matched_queries.some(q => typeof q !== 'string' || !input.queries.includes(q))) {
                        partial = true;
                        continue;
                    }
                    const key = JSON.stringify([match.content, match.matched_queries]);
                    if (seen.has(key))
                        continue;
                    const candidate = { path: `devices/${selected[index].deviceId}/${match.path}`,
                        match_line_number: match.match_line_number, content_start_line_number: match.content_start_line_number,
                        content: match.content, matched_queries: [...match.matched_queries] };
                    const encodedBytes = encodedByteLength(candidate);
                    if (bytes + encodedBytes > 256 * 1024) {
                        truncated = true;
                        continue;
                    }
                    seen.add(key);
                    bytes += encodedBytes;
                    matches.push(candidate);
                }
            }
            matches.sort((a, b) => b.matched_queries.length - a.matched_queries.length || a.path.localeCompare(b.path) ||
                a.match_line_number - b.match_line_number);
            const limit = input.max_results ?? 200;
            truncated ||= matches.length > limit;
            return { version: 1, matches: matches.slice(0, limit), truncated, partial };
        }
        finally {
            if (deadline)
                clearTimeout(deadline);
            parentSignal.removeEventListener('abort', cancel);
            abort.abort();
        }
    };
}
