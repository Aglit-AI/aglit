#!/usr/bin/env node
'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { parseArgs } = require('node:util');

async function startLocalToolConsole({ root, transport = 'http', sourceRoot = path.resolve(__dirname, '../..') }) {
  root = path.resolve(root || '');
  sourceRoot = path.resolve(sourceRoot);
  if (!['http', 'ipc'].includes(transport)) throw Error('Use http or explicitly select ipc');
  const receipt = require(path.join(sourceRoot, 'packages/desktop-app/shared/computer-use-development.cjs'))
    .readComputerUseDevelopment({ ...process.env, NODE_ENV: 'development', AGLIT_DEV_COMPUTER_USE_ROOT: root, AGLIT_DEV_SOURCE_ROOT: sourceRoot });
  if (!receipt) throw Error('Existing source development profile required');
  // Prepare only absent source-owned assets. Chrome installation/enabling and
  // its shared native-host registration remain owned by normal browser setup.
  const preparedManifest = path.join(receipt.profile, 'chrome-extension/manifest.json');
  const managedMetadata = path.join(receipt.profile, 'deploy/chrome-extension-managed/metadata.json');
  if (!fs.existsSync(preparedManifest) && !fs.existsSync(managedMetadata)) {
    require(path.join(sourceRoot, 'packages/chrome-extension/managed-unpacked.cjs'))
      .prepare(path.join(sourceRoot, 'packages/chrome-extension'), receipt.profile, false);
  }
  const sdk = require(path.join(sourceRoot, 'packages/sdk/dist/index.js'));
  // Selection is explicit. Never silently fall back after an authorization failure.
  const invoke = transport === 'ipc' ? sdk.callLocalSdkIpc : sdk.callLocalSdkHttp;
  if (typeof invoke !== 'function') throw Error('Matching built SDK required');
  const configPath = path.join(receipt.profile, 'ipc/sdk-ipc.json');
  const call = request => invoke(request, { configPath, timeoutMs: 120000 });
  const agents = await call({ method: 'GET', path: '/agents' });
  const rows = Array.isArray(agents) ? agents : agents.agents;
  if (!Array.isArray(rows)) throw Error('Authenticated agent inventory unavailable');
  const agentIds = new Set(rows.map(agent => agent.id || agent.agentId).filter(id => typeof id === 'string'));
  const sessions = new Map();
  const ticket = crypto.randomBytes(32).toString('hex');
  let remainingTicket = ticket;
  const expires = Date.now() + 15 * 60 * 1000;
  const ticketExpires = Date.now() + 60000;
  const cookie = crypto.randomBytes(32).toString('hex');
  const nonce = crypto.randomBytes(16).toString('hex');
  const page = fs.readFileSync(path.join(__dirname, 'local-tool-console.html'), 'utf8').replaceAll('__SCRIPT_NONCE__', nonce);
  let origin;
  const json = (res, status, data) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(data)); };
  const readBody = async req => {
    if (req.headers['content-type'] !== 'application/json') throw Error('JSON required');
    let body = '';
    for await (const chunk of req) { body += chunk; if (Buffer.byteLength(body) > 65536) throw Error('Request too large'); }
    return JSON.parse(body);
  };
  const server = http.createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; img-src data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`);
    if (!['127.0.0.1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress) || req.headers.host !== new URL(origin).host ||
        (['cross-site', 'same-site'].includes(req.headers['sec-fetch-site']) && !(req.method === 'GET' && req.url === '/'))) return json(res, 403, { error: 'local_console_origin_required' });
    if (req.method === 'GET' && req.url === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });res.end(page);return;
    }
    if (req.method !== 'POST' || req.headers.origin !== origin) return json(res, 403, { error: 'same_origin_required' });
    let stage = 'input', executionId;
    try {
      const body = await readBody(req);
      if (req.url === '/connect') {
        if (Date.now() > ticketExpires || !remainingTicket || typeof body.ticket !== 'string' || !/^[a-f0-9]{64}$/.test(body.ticket) ||
            body.ticket.length !== remainingTicket.length || !crypto.timingSafeEqual(Buffer.from(body.ticket), Buffer.from(remainingTicket)))
          return json(res, 401, { error: 'fresh_console_link_required' });
        remainingTicket = null;
        res.setHeader('Set-Cookie', `aglit_dev_console=${cookie}; HttpOnly; SameSite=Strict; Path=/; Max-Age=900`);
        return json(res, 200, { connected: true });
      }
      if (Date.now() > expires || !String(req.headers.cookie || '').split(/;\s*/).includes(`aglit_dev_console=${cookie}`))
        return json(res, 401, { error: 'console_session_required' });
      if (req.url !== '/tool') return json(res, 404, { error: 'unknown_console_route' });
      if (Object.keys(body).some(key => !['operation', 'agentId', 'name', 'arguments'].includes(key)))
        return json(res, 400, { error: 'unknown_console_input' });
      if (body.operation === 'agents') return json(res, 200, agents);
      if (!agentIds.has(body.agentId)) return json(res, 403, { error: 'original_agent_required' });
      const agent = encodeURIComponent(body.agentId);
      if (body.operation === 'devices') return json(res, 200, await call({ method: 'GET', path: `/agents/${agent}/devices` }));
      if (body.operation !== 'execute' || typeof body.name !== 'string' || !/^p1_[a-z0-9_]+$/.test(body.name) ||
          !body.arguments || typeof body.arguments !== 'object' || Array.isArray(body.arguments))
        return json(res, 400, { error: 'canonical_tool_input_required' });
      // A single console-owned chat per original agent. The browser cannot select
      // another chat, forge tool metadata or supply native owner credentials.
      if (!sessions.has(agent)) {
        stage = 'session';
        const init = call({ method: 'POST', path: '/chats/init', body: {
          agentId: body.agentId, context: 'Local development tool console', userInitiated: false,
        }}).then(result => {
          const id = result.sessionId || result.session?.id || result.session?.sessionId;
          if (typeof id !== 'string' || !id) throw Error('Console session unavailable');
          return id;
        }).catch(error => { sessions.delete(agent); throw error; });
        sessions.set(agent, init);
      }
      const sessionId = await sessions.get(agent);
      stage = 'tool';
      executionId = crypto.randomUUID();
      const result = await call({ method: 'POST', path: `/agents/${agent}/tools/execute`, body: {
        jsonrpc: '2.0', id: executionId, method: 'tools/call',
        context: { agentId: body.agentId, sessionId },
        params: { name: body.name, arguments: body.arguments },
        _meta: { sessionId, requestedToolExecutionId: executionId, useDesktopApprovals: true },
      }});
      return json(res, 200, result);
    } catch {
      // Do not return transport errors that might include native endpoints or credentials.
      return json(res, 502, { error: 'canonical_sdk_operation_failed', stage, executionId, outcome: stage === 'tool' ? 'unknown; inspect the original execution before retrying' : 'not dispatched' });
    }
  });
  server.requestTimeout = 35000;
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  origin = `http://127.0.0.1:${server.address().port}`;
  const timer = setTimeout(() => { void close(); }, 15 * 60 * 1000);
  const close = async () => { clearTimeout(timer); remainingTicket = null; server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); sdk.closeLocalSdkIpcConnections(); };
  return { origin, url: `${origin}/#${ticket}`, close };
}

if (require.main === module) {
  const { values } = parseArgs({ options: { root: { type: 'string' }, transport: { type: 'string', default: 'http' } } });
  startLocalToolConsole(values).then(console => {
    process.stdout.write(console.url + '\n');
    for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => { void console.close(); });
  }).catch(() => { process.stderr.write('Local Dev console could not authenticate. Check the existing profile and explicit transport.\n'); process.exitCode = 1; });
}
module.exports = { startLocalToolConsole };
