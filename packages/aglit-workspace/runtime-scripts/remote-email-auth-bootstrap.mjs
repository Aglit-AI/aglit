import { chromium } from 'playwright';
import fs from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import readline from 'node:readline/promises';

const args = new Map();
for (let i = 2; i < process.argv.length; i += 1) {
  const arg = process.argv[i];
  if (!arg.startsWith('--')) {
    continue;
  }
  const key = arg.slice(2);
  const next = process.argv[i + 1];
  if (!next || next.startsWith('--')) {
    args.set(key, '1');
  } else {
    args.set(key, next);
    i += 1;
  }
}

const getArg = (name, envName, fallback = '') =>
  String(args.get(name) ?? process.env[envName] ?? fallback).trim();

const targetUrl = getArg('target-url', 'TARGET_URL');
const profileDir = getArg('profile', 'PERSISTENT_CONTEXT_DIR', '.deploy-state/playwright-live-auth-flow');
const email = getArg('email', 'VERIFICATION_EMAIL', 'allen@aglit.ai').toLowerCase();
const codeArg = getArg('code', 'VERIFICATION_CODE');
const codeFile = getArg('code-file', 'VERIFICATION_CODE_FILE');
const requestCode = args.has('request-code') || process.env.REQUEST_CODE === '1';
const headless = getArg('headless', 'HEADLESS', '1') !== '0';

if (!targetUrl) {
  console.error(
    [
      'TARGET_URL is required.',
      'Example:',
      '  TARGET_URL=https://aglit.aglit.ai/devices/<deviceId>/workspaces/<workspaceId>/chats \\',
      '  PERSISTENT_CONTEXT_DIR=.deploy-state/playwright-live-auth-flow-mac \\',
      '  VERIFICATION_CODE=123456 node scripts/remote-email-auth-bootstrap.mjs',
    ].join('\n')
  );
  process.exit(1);
}

const parsedTargetUrl = new URL(targetUrl);
const pathMatch = parsedTargetUrl.pathname.match(/\/devices\/([^/]+)\/workspaces\/([^/]+)/);
const deviceId = getArg('device-id', 'DEVICE_ID', pathMatch?.[1] ?? '');
const workspaceId = getArg('workspace-id', 'WORKSPACE_ID', pathMatch?.[2] ?? '');

if (!deviceId || !workspaceId) {
  console.error('deviceId and workspaceId are required, either in TARGET_URL or via --device-id/--workspace-id.');
  process.exit(1);
}

const readCode = async () => {
  if (/^\d{6}$/.test(codeArg)) {
    return codeArg;
  }
  if (codeFile) {
    const value = (await fs.readFile(path.resolve(codeFile), 'utf8')).trim();
    if (/^\d{6}$/.test(value)) {
      return value;
    }
    throw new Error(`Verification code file did not contain a six-digit code: ${path.resolve(codeFile)}`);
  }
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    const value = (await rl.question('Verification code: ')).trim();
    if (!/^\d{6}$/.test(value)) {
      throw new Error('Verification code must be six digits.');
    }
    return value;
  } finally {
    rl.close();
  }
};

const context = await chromium.launchPersistentContext(path.resolve(profileDir), {
  headless,
  viewport: { width: 1440, height: 1000 },
});

try {
  const page = context.pages()[0] ?? (await context.newPage());
  const authEvents = [];
  page.on('response', async response => {
    const url = response.url();
    if (!url.includes('/auth') && !url.includes('/remote-access/api/auth')) {
      return;
    }
    let body = '';
    try {
      body = (await response.text()).slice(0, 500);
    } catch {}
    authEvents.push({
      status: response.status(),
      method: response.request().method(),
      url,
      body,
    });
  });

  await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 90_000 });
  await page.waitForTimeout(1500);

  if (requestCode) {
    const response = await page.evaluate(async userEmail => {
      const res = await fetch('/auth/email/request-code', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: userEmail }),
      });
      const text = await res.text();
      let body = text;
      try {
        body = text ? JSON.parse(text) : null;
      } catch {}
      return { ok: res.ok, status: res.status, body };
    }, email);
    if (!response.ok) {
      throw new Error(`request-code failed: ${JSON.stringify(response)}`);
    }
    console.log(JSON.stringify({ step: 'request-code', status: response.status, body: response.body }));
  }

  const code = await readCode();
  const result = await page.evaluate(
    async ({ code, deviceId, email, workspaceId }) => {
      const arrayBufferToBase64 = buffer => {
        const bytes = new Uint8Array(buffer);
        let binary = '';
        for (let i = 0; i < bytes.byteLength; i += 1) {
          binary += String.fromCharCode(bytes[i]);
        }
        return btoa(binary);
      };

      const openDb = (name, version, upgrade) =>
        new Promise((resolve, reject) => {
          const req = indexedDB.open(name, version);
          req.onupgradeneeded = () => upgrade(req.result);
          req.onerror = () => reject(req.error);
          req.onsuccess = () => resolve(req.result);
        });

      const put = (db, storeName, value) =>
        new Promise((resolve, reject) => {
          const tx = db.transaction(storeName, 'readwrite');
          tx.objectStore(storeName).put(value);
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
        });

      const getCookie = name => {
        const entry = document.cookie
          .split(';')
          .map(value => value.trim())
          .find(value => value.startsWith(`${name}=`));
        return entry ? decodeURIComponent(entry.split('=').slice(1).join('=')) : '';
      };

      const clientInstanceId = localStorage.getItem('aglit.remoteSession.clientId') || crypto.randomUUID();
      localStorage.setItem('aglit.remoteSession.clientId', clientInstanceId);

      const verifyRes = await fetch('/auth/email/verify-code', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, code }),
      });
      const verifyText = await verifyRes.text();
      let verifyBody = verifyText;
      try {
        verifyBody = verifyText ? JSON.parse(verifyText) : null;
      } catch {}
      if (!verifyRes.ok) {
        return { ok: false, stage: 'verify-code', status: verifyRes.status, body: verifyBody };
      }

      const signingKeyPair = await crypto.subtle.generateKey({ name: 'Ed25519' }, false, ['sign', 'verify']);
      const signingPublicKey = arrayBufferToBase64(await crypto.subtle.exportKey('spki', signingKeyPair.publicKey));
      const encryptionKeyPair = await crypto.subtle.generateKey(
        { name: 'ECDH', namedCurve: 'P-256' },
        false,
        ['deriveKey', 'deriveBits']
      );
      const encryptionPublicKey = arrayBufferToBase64(
        await crypto.subtle.exportKey('spki', encryptionKeyPair.publicKey)
      );
      const csrf = getCookie('aglit_csrf_token') || getCookie('_csrf');

      const authRes = await fetch(
        `/remote-access/api/auth?workspaceId=${encodeURIComponent(workspaceId)}&deviceId=${encodeURIComponent(
          deviceId
        )}`,
        {
          method: 'POST',
          credentials: 'include',
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'XMLHttpRequest',
            'X-Aglit-Client-Instance': clientInstanceId,
            'X-Aglit-Remote-Session': '',
            ...(csrf ? { 'X-AGLIT-CSRF': csrf } : {}),
          },
          body: JSON.stringify({
            clientInstanceId,
            deviceId,
            encryptionPublicKey,
            signingKeyAlgorithm: 'Ed25519',
            signingPublicKey,
            workspaceId,
          }),
        }
      );
      const authText = await authRes.text();
      let authBody = authText;
      try {
        authBody = authText ? JSON.parse(authText) : null;
      } catch {}
      if (!authRes.ok) {
        return { ok: false, stage: 'remote-auth', status: authRes.status, body: authBody };
      }

      const signingDb = await openDb('aglit-request-signing', 2, db => {
        if (!db.objectStoreNames.contains('signing-keys')) {
          db.createObjectStore('signing-keys', { keyPath: 'id' });
        }
      });
      await put(signingDb, 'signing-keys', {
        id: 'device-signing-key',
        userEmail: email,
        privateKey: signingKeyPair.privateKey,
        publicKeyBase64: signingPublicKey,
        algorithm: 'Ed25519',
        createdAt: Date.now(),
      });
      signingDb.close();

      const serverPublicKeyBase64 = authBody.serverEncryptionPublicKey || null;
      const encryptionDb = await openDb('aglit-request-encryption', 2, db => {
        if (!db.objectStoreNames.contains('encryption-keys')) {
          db.createObjectStore('encryption-keys', { keyPath: 'key' });
        }
      });
      await put(encryptionDb, 'encryption-keys', {
        key: 'device',
        userEmail: email,
        privateKey: encryptionKeyPair.privateKey,
        publicKeyBase64: encryptionPublicKey,
        serverPublicKeyBase64,
        algorithm: 'ECDH-P256',
        createdAt: Date.now(),
      });
      encryptionDb.close();

      if (authBody.sessionToken) {
        localStorage.setItem('aglit.remoteSession.token', authBody.sessionToken);
      }
      if (authBody.sessionId) {
        localStorage.setItem('aglit.remoteSession.sessionId', authBody.sessionId);
        localStorage.setItem(`aglit.publicChat.authSessionId.workspace:${workspaceId}`, authBody.sessionId);
        localStorage.setItem('aglit.publicChat.authSessionId', authBody.sessionId);
      }
      localStorage.setItem('aglit.remoteUser.email', email);

      return {
        ok: true,
        verifyStatus: verifyRes.status,
        remoteAuthStatus: authRes.status,
        hasSessionToken: Boolean(authBody.sessionToken),
        hasSessionId: Boolean(authBody.sessionId),
        signingKeyRegistered: authBody.signingKeyRegistered === true,
        encryptionKeyRegistered: authBody.encryptionKeyRegistered === true,
        hasServerEncryptionPublicKey: Boolean(serverPublicKeyBase64),
      };
    },
    { code, deviceId, email, workspaceId }
  );

  await page.reload({ waitUntil: 'domcontentloaded', timeout: 90_000 });
  await page.waitForTimeout(3000);
  const state = await page.evaluate(async () => {
    const readDbCount = (dbName, storeName) =>
      new Promise(resolve => {
        const req = indexedDB.open(dbName);
        req.onerror = () => resolve(0);
        req.onsuccess = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(storeName)) {
            resolve(0);
            return;
          }
          const tx = db.transaction(storeName, 'readonly');
          const get = tx.objectStore(storeName).getAll();
          get.onsuccess = () => resolve(get.result.length);
          get.onerror = () => resolve(0);
        };
      });
    return {
      url: location.href,
      loggedIn: !/Email Verification|Send Code|Verify and Connect|Verify & Access|Enter.*code/i.test(
        document.body.innerText
      ),
      hasRemoteSessionToken: Boolean(localStorage.getItem('aglit.remoteSession.token')),
      hasRemoteSessionId: Boolean(localStorage.getItem('aglit.remoteSession.sessionId')),
      remoteUserEmail: localStorage.getItem('aglit.remoteUser.email') || null,
      signingKeyCount: await readDbCount('aglit-request-signing', 'signing-keys'),
      encryptionKeyCount: await readDbCount('aglit-request-encryption', 'encryption-keys'),
      bodyText: document.body.innerText.slice(0, 500),
    };
  });

  console.log(
    JSON.stringify(
      {
        ok: result.ok === true && state.loggedIn,
        result,
        state,
        authEvents,
      },
      null,
      2
    )
  );

  if (result.ok !== true || !state.loggedIn) {
    process.exitCode = 1;
  }
} finally {
  await context.close();
}
