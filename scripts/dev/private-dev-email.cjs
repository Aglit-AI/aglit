'use strict';
// The local API owns this process over IPC. Only the configured sender secrets
// enter the remote development preview; no production routes or data are bound.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const {spawn, fork} = require('node:child_process');

function writePrivateFile(file, contents) {
  if (fs.existsSync(file)) {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.uid !== process.getuid() || stat.mode & 0o077)
      throw Error('Private development email file required');
  }
  const temporary = file + '.' + crypto.randomUUID() + '.tmp';
  fs.writeFileSync(temporary, contents, {flag: 'wx', mode: 0o600});
  fs.renameSync(temporary, file);
}

function startPrivateDevEmail() {
  const child = fork(__filename, [], {stdio: ['ignore', 'inherit', 'inherit', 'ipc']});
  let ready = false;
  const closed = new Promise(resolve => child.once('exit', resolve));
  const stop = async () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    if (child.connected) child.send({type: 'stop'});
    else child.kill('SIGTERM');
    await closed;
  };
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      void stop(); reject(Error('Real development email startup timed out'));
    }, 125000);
    child.once('error', error => {clearTimeout(timeout); reject(error);});
    child.once('exit', () => {
      clearTimeout(timeout);
      if (!ready) reject(Error('Real development email is unavailable; inspect the private email log'));
    });
    child.on('message', message => {
      if (ready || message?.type !== 'ready') return;
      ready = true; clearTimeout(timeout);
      resolve({url: message.url, token: message.token, sender: message.sender, stop,
        onExit: callback => child.exitCode !== null || child.signalCode !== null
          ? queueMicrotask(callback) : child.once('exit', callback)});
    });
  });
}

async function serve() {
  if (!process.send) throw Error('The development API must own the email transport');
  const root = path.resolve(__dirname, '../..');
  const state = path.join(os.homedir(), '.aglit-ai/development/private-dev-api/email');
  fs.mkdirSync(state, {recursive: true, mode: 0o700});
  const stat = fs.lstatSync(state);
  if (fs.realpathSync(state) !== state || !stat.isDirectory() || stat.uid !== process.getuid() || stat.mode & 0o077)
    throw Error('Private development email directory required');
  const token = crypto.randomBytes(32).toString('base64url');
  const helper = path.join(root, 'packages/public-api/src/worker/gmail-send-service.ts');
  const source = `import {sendGmailRawMessage, getGmailSendFromEmail, hasGmailSendCredentials} from ${JSON.stringify(helper)};
export default {async fetch(request, env) {
  if (request.headers.get('authorization') !== 'Bearer ' + env.DEV_EMAIL_TOKEN)
    return new Response('Denied', {status:403});
  const pathname = new URL(request.url).pathname;
  const sender = getGmailSendFromEmail(env, '');
  if (request.method === 'GET' && pathname === '/health')
    return Response.json({ready:hasGmailSendCredentials(env),sender});
  if (request.method !== 'POST' || pathname !== '/send') return new Response('Not found', {status:404});
  const text = await request.text();
  if (text.length > 131072) return new Response('Too large', {status:413});
  let input; try {input=JSON.parse(text);} catch {return new Response('Invalid input', {status:400});}
  if (!input || Array.isArray(input) || Object.keys(input).join(',') !== 'raw' || typeof input.raw !== 'string')
    return new Response('Invalid input', {status:400});
  const headers=input.raw.split('\\r\\n\\r\\n')[0].split('\\r\\n');
  const from=headers.filter(value=>/^From:/i.test(value));
  const to=headers.filter(value=>/^To:/i.test(value));
  if (!sender || from.length !== 1 || to.length !== 1 ||
      !/^To: [^\\s<>@,]+@[^\\s<>@,]+\\.[^\\s<>@,]+$/.test(to[0]) ||
      !(from[0].toLowerCase() === 'from: ' + sender.toLowerCase() || from[0].toLowerCase().endsWith(' <' + sender.toLowerCase() + '>')) ||
      headers.some(value=>/^(?:Cc|Bcc|Reply-To):/i.test(value)))
    return new Response('Public sender or recipient rejected', {status:403});
  try {return Response.json(await sendGmailRawMessage({...env,ENVIRONMENT:'production'},input.raw));}
  catch {return new Response('Delivery outcome unavailable; inspect Sent before retrying', {status:502});}
}};`;
  const workerFile = path.join(state, 'worker.mjs');
  const configFile = path.join(state, 'wrangler.json');
  // This transport is fixed for its lifetime. Build the authored sender once so
  // remote preview does not watch and rebundle the shared development checkout.
  const {outputFiles} = require('esbuild').buildSync({
    stdin: {contents: source, resolveDir: root, sourcefile: 'private-dev-email.mjs'},
    bundle: true, format: 'esm', platform: 'browser', target: 'es2022', write: false,
  });
  writePrivateFile(workerFile, outputFiles[0].contents);
  writePrivateFile(configFile, JSON.stringify({
    name: 'aglit-public-api', account_id: '8ccd8a0c0c37fbe50594937c55680004',
    main: workerFile, no_bundle: true, compatibility_date: '2024-09-23', compatibility_flags: ['nodejs_compat'],
    vars: {DEV_EMAIL_TOKEN: token},
    unsafe: {bindings: ['GOOGLE_GMAIL_SEND_SERVICE_ACCOUNT_JSON', 'GOOGLE_GMAIL_SEND_DELEGATED_USER_EMAIL',
      'GOOGLE_GMAIL_SEND_FROM_EMAIL'].map(name => ({name, type: 'inherit'}))},
  }));
  const log = fs.openSync(path.join(state, 'transport.log'), 'a', 0o600);
  const cli = path.join(path.dirname(require.resolve('wrangler/package.json', {
    paths: [path.join(root, 'packages/public-api')],
  })), 'bin/wrangler.js');
  const child = spawn(process.execPath, [cli, 'dev', '--remote', '--config', configFile,
    '--ip', '127.0.0.1', '--port', '58892', '--inspector-port', '58893', '--log-level', 'error'],
  {cwd: state, env: {...process.env, WRANGLER_SEND_METRICS: 'false'}, stdio: ['ignore', log, log]});
  fs.closeSync(log);
  let stopping = false;
  const stop = () => {if (!stopping) {stopping = true; child.kill('SIGTERM');}};
  process.once('disconnect', stop);
  process.once('SIGTERM', stop); process.once('SIGINT', stop);
  process.on('message', message => {if (message?.type === 'stop') stop();});
  child.once('error', () => {fs.rmSync(configFile, {force: true}); process.exit(1);});
  child.once('exit', code => {
    fs.unlinkSync(configFile); // The per-session loopback token is no longer useful.
    process.exit(stopping ? 0 : code || 1);
  });
  const deadline = Date.now() + 120000;
  while (!stopping && Date.now() < deadline) {
    try {
      const response = await fetch('http://127.0.0.1:58892/health', {
        headers: {authorization: `Bearer ${token}`}, signal: AbortSignal.timeout(2500), redirect: 'error',
      });
      const result = await response.json();
      if (response.ok && result.ready === true && typeof result.sender === 'string' && result.sender) {
        process.send({type: 'ready', url: 'http://127.0.0.1:58892/send', token, sender: result.sender});
        return;
      }
    } catch { /* Wait for the actual remote provider boundary, never substitute a mock. */ }
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  stop();
}

module.exports = {startPrivateDevEmail, writePrivateFile};
if (require.main === module) serve().catch(() => {
  console.error('Development real-email startup failed; credentials were not logged');
  process.exitCode = 1;
});
