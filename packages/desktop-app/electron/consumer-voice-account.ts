import https from 'node:https';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash, pbkdf2Sync, createDecipheriv, timingSafeEqual, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { app, net, session as electronSession } from 'electron';
import WebSocket from 'ws';
import type { NativeConsumerSession } from '@aglit-ai/runtime-api/node/providers/voice-bridge/consumer-account';
import { GEMINI_CONSUMER_VOICE_URL } from '@aglit-ai/runtime-api/node/providers/voice-bridge/providers/gemini-native-client';

const unavailable = () => Error('Original browser voice session unavailable; keep its account and authentication unchanged');
const profilePattern = /^(Default|Profile [1-9][0-9]{0,2})$/;
const chromeRoot = () => path.join(os.homedir(), 'Library/Application Support/Google/Chrome');
export function originalVoiceBrowserProfiles(email: string) {
  if (process.platform !== 'darwin') return [];
  const root = chromeRoot(), stat = fs.lstatSync(root);
  if (!stat.isDirectory() || stat.uid !== process.getuid?.() || fs.realpathSync(root) !== root) throw unavailable();
  const state = JSON.parse(fs.readFileSync(path.join(root, 'Local State'), 'utf8'));
  return Object.entries(state.profile?.info_cache ?? {}).filter(([id, value]: [string, any]) =>
    profilePattern.test(id) && value.user_name?.toLowerCase() === email.toLowerCase())
    .map(([id, value]: [string, any]) => ({ profile_id: id, name: String(value.name ?? id).slice(0, 100) }));
}
async function originalChromeKey(): Promise<Buffer> {
  return new Promise((resolve, reject) => execFile('/usr/bin/security',
    ['find-generic-password', '-s', 'Chrome Safe Storage', '-a', 'Chrome'],
    { encoding: 'buffer', timeout: 30000, maxBuffer: 16384 }, (error) => {
      // Metadata access alone does not authorize a credential read.
      if (error) { reject(unavailable()); return; }
      execFile('/usr/bin/security', ['find-generic-password', '-s', 'Chrome Safe Storage', '-a', 'Chrome', '-w'],
        { encoding: 'buffer', timeout: 30000, maxBuffer: 16384 }, (error, stdout) => {
          if (error) { reject(unavailable()); return; }
          try { const password = stdout.subarray(0, stdout.length - (stdout[stdout.length - 1] === 10 ? 1 : 0));
            resolve(pbkdf2Sync(password, 'saltysalt', 1003, 16, 'sha1')); } finally { stdout.fill(0); }
        });
    }));
}
/** Use explicit original-account cookies rather than Chromium's session jar.
 * session.fetch may replace a manual Cookie header when a POST has a body.
 * This private native request has no implicit cookie/account fallback. */
async function originalClaudeHttp(http: Electron.Session, url: string, options: {
  method: 'GET' | 'POST'; cookie: string; body?: string; signal: AbortSignal; maxBytes: number;
}): Promise<Response> {
  options.signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const request = net.request({ session: http, url, method: options.method,
      redirect: 'error', useSessionCookies: false });
    let settled = false;
    const fail = () => { if (settled) return; settled = true;
      options.signal.removeEventListener('abort', abort); reject(unavailable()); request.abort(); };
    const abort = () => fail();
    request.on('error', fail);
    request.on('abort', fail);
    request.on('response', incoming => {
      const chunks: Buffer[] = []; let bytes = 0;
      incoming.on('error', fail);
      incoming.on('aborted', fail);
      incoming.on('data', chunk => {
        bytes += chunk.length;
        if (bytes > options.maxBytes) fail(); else if (!settled) chunks.push(Buffer.from(chunk));
      });
      incoming.on('end', () => {
        if (settled) return;
        try {
          const headers = new Headers();
          if (incoming.headers['cf-mitigated']?.includes('challenge')) headers.set('cf-mitigated', 'challenge');
          const response = new Response([204, 205].includes(incoming.statusCode) ? null : Buffer.concat(chunks),
            { status: incoming.statusCode, headers });
          settled = true; options.signal.removeEventListener('abort', abort); resolve(response);
        } catch { fail(); }
      });
    });
    options.signal.addEventListener('abort', abort, { once: true });
    try {
      options.signal.throwIfAborted();
      request.setHeader('Cookie', options.cookie);
      request.setHeader('Origin', 'https://claude.ai');
      if (options.method === 'POST') request.setHeader('Content-Type', 'application/json');
      request.end(options.body);
    } catch { fail(); }
  });
}
/** Explicit native account setup; never called from provider discovery until the
 * owner has saved this exact profile/provider selection through the tool. */
export async function createOriginalBrowserVoiceReader(options: {
  ownerId: string; email: string; profileId: string; provider: 'claude' | 'gemini';
  signal: AbortSignal; expectedAccountId?: string; assertOwner(): Promise<unknown>;
}) {
  if (process.platform !== 'darwin' || !app?.isReady() || !options.ownerId ||
      !originalVoiceBrowserProfiles(options.email).some(p => p.profile_id === options.profileId)) throw unavailable();
  await options.assertOwner(); options.signal.throwIfAborted();
  const root = chromeRoot(), profile = path.join(root, options.profileId), cookieFile = path.join(profile, 'Cookies');
  const st = fs.lstatSync(profile), cs = fs.lstatSync(cookieFile);
  if (!st.isDirectory() || !cs.isFile() || st.uid !== process.getuid?.() || cs.uid !== st.uid ||
      fs.realpathSync(profile) !== profile || fs.realpathSync(cookieFile) !== cookieFile) throw unavailable();
  const key = await originalChromeKey();
  // A non-persistent native HTTP context must not inherit another account's
  // default-session cookies or write into the original Chrome profile.
  const http = electronSession.fromPartition('aglit-native-voice-' + randomUUID(), { cache: false });
  let disposed = false;
  const close = () => { if (disposed) return; disposed = true; key.fill(0); options.signal.removeEventListener('abort', close);
    void http.closeAllConnections().catch(() => {}); void http.clearStorageData({ storages: ['cookies'] }).catch(() => {}); };
  options.signal.addEventListener('abort', close, { once: true });
  const live = async () => {
    if (disposed) throw unavailable(); await options.assertOwner(); options.signal.throwIfAborted();
    if (!originalVoiceBrowserProfiles(options.email).some(p => p.profile_id === options.profileId)) throw unavailable();
    const current = fs.lstatSync(profile);
    if (current.dev !== st.dev || current.ino !== st.ino || current.uid !== st.uid || fs.realpathSync(profile) !== profile) throw unavailable();
  };
  let accountId: string | undefined = options.expectedAccountId;
  const bind = (subject: string) => {
    const current = createHash('sha256').update(JSON.stringify([options.provider, profile, subject])).digest('hex');
    if (accountId && accountId !== current) throw unavailable(); accountId = current;
  };
  let cached: { revision: string; expires: number; organizationId?: string; wiz?: Record<string, any> } | undefined;
  const read = async (): Promise<NativeConsumerSession> => {
    await live();
    const { DatabaseSync } = require('node:sqlite');
    const db = new DatabaseSync(cookieFile, { readOnly: true });
    let rows: Array<{host_key: string; name: string; encrypted_value: Uint8Array}>;
    try {
      rows = options.provider === 'claude'
        ? db.prepare("SELECT host_key,name,encrypted_value FROM cookies WHERE host_key IN ('.claude.ai','claude.ai') AND path IN ('/','/api') AND (expires_utc=0 OR expires_utc>?) ORDER BY length(path) DESC,creation_utc ASC").all((Date.now() + 11644473600000) * 1000)
        : db.prepare("SELECT host_key,name,encrypted_value FROM cookies WHERE host_key = '.google.com' AND path='/' AND (expires_utc=0 OR expires_utc>?) AND name IN ('SID','HSID','SSID','APISID','SAPISID','__Secure-1PAPISID','__Secure-3PAPISID','__Secure-1PSID','__Secure-3PSID','__Secure-1PSIDTS','__Secure-3PSIDTS','__Secure-1PSIDCC','__Secure-3PSIDCC','AEC','NID')").all((Date.now() + 11644473600000) * 1000);
    } finally { db.close(); }
    const values = new Map<string, string>(), pairs: string[] = [], authentication: string[] = [];
    for (const row of rows) {
      const encrypted = Buffer.from(row.encrypted_value);
      if (encrypted.subarray(0, 3).toString() !== 'v10') throw unavailable();
      const decoder = createDecipheriv('aes-128-cbc', key, Buffer.alloc(16, 32));
      const plain = Buffer.concat([decoder.update(encrypted.subarray(3)), decoder.final()]);
      try {
        const digest = createHash('sha256').update(row.host_key).digest();
        if (plain.length < 32 || !timingSafeEqual(plain.subarray(0, 32), digest)) throw unavailable();
        const value = plain.subarray(32).toString('utf8');
        if (!values.has(row.name)) values.set(row.name, value);
        pairs.push(row.name + '=' + value);
        if (options.provider === 'claude' ? /^sessionKey/.test(row.name) :
            /^(?:SID|HSID|SSID|APISID|SAPISID|__Secure-[13]P(?:SID|APISID))$/.test(row.name)) authentication.push(row.host_key + ':' + row.name + '=' + value);
      } finally { plain.fill(0); }
    }
    const cookie = pairs.join('; ');
    if (!cookie || cookie.length > 65536) throw unavailable();
    if (!authentication.length) throw unavailable();
    // Rotating analytics/clearance cookies are not an account replacement.
    // The full current jar still goes only to the pinned provider transport.
    const revision = createHash('sha256').update(JSON.stringify([authentication.sort(), options.provider === 'claude' ? values.get('lastActiveOrg') : null])).digest('hex');
    const text = async (response: Response, max = 2000000) => {
      if (!response.ok) {
        let hints = '';
        try { const chunks: Uint8Array[] = []; let size = 0;
          if (response.body) try { for await (const chunk of response.body as any) { size += chunk.length; if (size > 8192) throw unavailable(); chunks.push(chunk); } }
            finally { await response.body.cancel().catch(() => {}); }
          const body = JSON.parse(Buffer.concat(chunks).toString('utf8')), message = String(body?.error?.message ?? '');
          hints = ['binding','session','csrf','cookie','origin','expired','organization','permission'].filter(word => message.toLowerCase().includes(word)).join(',');
        } catch {}
        throw Error('Native ' + options.provider + ' account verification rejected (HTTP ' + response.status +
          (response.headers.get('cf-mitigated') === 'challenge' ? '; browser authentication requires renewal' : '') + (hints ? '; ' + hints : '') + ')');
      }
      if (!response.body) throw unavailable();
      const chunks: Uint8Array[] = []; let bytes = 0;
      try { for await (const chunk of response.body as any) { bytes += chunk.length; if (bytes > max) throw unavailable(); chunks.push(chunk); }
        return Buffer.concat(chunks).toString('utf8'); } finally { await response.body.cancel().catch(() => {}); }
    };
    if (options.provider === 'claude') {
      if (!cached || cached.revision !== revision || cached.expires <= Date.now()) {
        const account = JSON.parse(await text(await originalClaudeHttp(http, 'https://claude.ai/api/account', {
          method: 'GET', cookie, maxBytes: 2000000, signal: AbortSignal.any([options.signal, AbortSignal.timeout(15000)]),
        })));
        if (typeof account.uuid !== 'string' || typeof account.email_address !== 'string' || !account.email_address) throw Error('Native Claude account identity was not supplied');
        bind(account.uuid);
        const organizations = Array.isArray(account.memberships) ? account.memberships.map((m: any) => m.organization).filter(Boolean) : [];
        const selected = values.get('lastActiveOrg')?.replace(/^"|"$/g, '');
        const organizationId = Array.isArray(organizations) ? organizations.find(o => o.uuid === selected)?.uuid ??
          (organizations.length === 1 ? organizations[0].uuid : undefined) : undefined;
        if (typeof organizationId !== 'string' || !/^[a-f0-9-]{36}$/i.test(organizationId)) throw Error('Native Claude active organization is not an admitted membership');
        cached = { revision, expires: Date.now() + 60000, organizationId };
      }
      const organizationId = cached.organizationId!, conversationId = randomUUID();
      await live();
      return { ownerId: options.ownerId, accountId: accountId!, provider: 'claude', revision,
        transport: { organizationId, conversationId,
          openSocket(url) {
            const u = new URL(url);
            if (u.origin !== 'wss://claude.ai' || u.pathname !== '/api/ws/voice/organizations/' + organizationId + '/chat_conversations/' + conversationId) throw unavailable();
            return new WebSocket(url, { headers: { Cookie: cookie, Origin: 'https://claude.ai' },
              handshakeTimeout: 10000, maxPayload: 2097152, perMessageDeflate: false });
          },
          async postToolResult(url, body, signal) {
            await live();
            if (url !== 'https://claude.ai/api/organizations/' + organizationId + '/chat_conversations/' + conversationId + '/tool_result') throw unavailable();
            const response = await originalClaudeHttp(http, url, { method: 'POST', cookie, body,
              maxBytes: 8192, signal: AbortSignal.any([signal, options.signal, AbortSignal.timeout(15000)]) });
            await response.body?.cancel(); await live(); return { ok: response.ok, status: response.status };
          } } };
    }
    if (!cached || cached.revision !== revision || cached.expires <= Date.now()) {
      let url = new URL('https://gemini.google.com/app'); url.searchParams.set('authuser', options.email);
      let html = '';
      for (let n = 0; n < 3; n++) {
        const response = await new Promise<{ status: number; location?: string; text: string }>((resolve, reject) => {
          const request = https.get(url, { maxHeaderSize: 262144, headers: { Cookie: cookie, Accept: 'text/html' }, signal: options.signal }, incoming => {
            const chunks: Buffer[] = []; let bytes = 0;
            incoming.on('data', chunk => { bytes += chunk.length; if (bytes > 2000000) request.destroy(unavailable()); else chunks.push(chunk); });
            incoming.once('error', () => reject(unavailable()));
            incoming.once('end', () => resolve({ status: incoming.statusCode ?? 0, location: incoming.headers.location, text: Buffer.concat(chunks).toString('utf8') }));
          });
          request.setTimeout(15000, () => request.destroy(unavailable())); request.once('error', () => reject(unavailable()));
        });
        if (response.status >= 300 && response.status < 400 && response.location) {
          const next = new URL(response.location, url);
          if (next.origin !== 'https://gemini.google.com') throw unavailable(); url = next; continue;
        }
        if (response.status !== 200) throw unavailable(); html = response.text; break;
      }
      const match = html.match(/window\.WIZ_global_data = ({[\s\S]*?});<\/script>/);
      const wiz = match ? JSON.parse(match[1]) : undefined;
      if (!wiz?.Lz8rbb || wiz.oPEP7c?.toLowerCase() !== options.email.toLowerCase() || !/^\d+$/.test(wiz.QrtxK)) throw unavailable();
      bind(String(wiz.W3Yyqf || wiz.oPEP7c));
      cached = { revision, expires: Date.now() + 60000, wiz };
    }
    const wiz = cached.wiz!;
    await live();
    return { ownerId: options.ownerId, accountId: accountId!, provider: 'gemini', revision,
      transport: { ffmpegPath: require('@ffmpeg-installer/ffmpeg').path,
        fetch: async input => {
          await live();
          const request = new Request(input), url = new URL(request.url), expected = new URL(GEMINI_CONSUMER_VOICE_URL);
          if (url.origin !== expected.origin || url.pathname !== expected.pathname) throw unavailable();
          const now = Math.floor(Date.now() / 1000);
          const authorization = [['SAPISIDHASH','SAPISID'],['SAPISID1PHASH','__Secure-1PAPISID'],['SAPISID3PHASH','__Secure-3PAPISID']]
            .flatMap(([name, key]) => { const value = values.get(key); return value ? [name + ' ' + now + '_' +
              createHash('sha1').update(now + ' ' + value + ' https://gemini.google.com').digest('hex')] : []; }).join(' ');
          if (!authorization) throw unavailable();
          const headers = new Headers(request.headers);
          headers.set('Cookie', cookie); headers.set('Authorization', authorization); headers.set('Origin', 'https://gemini.google.com');
          headers.set('Referer', 'https://gemini.google.com/'); headers.set('X-Goog-AuthUser', wiz.QrtxK);
          if (wiz.PI9WOb) headers.set('X-Server-Token', wiz.PI9WOb);
          return fetch(new Request(request, { headers, redirect: 'error' }));
        } } };
  };
  try { const initial = await read(); return { accountId: initial.accountId, read, close }; } catch (error) { close(); throw error; }
}
