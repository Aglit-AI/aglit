import assert from 'node:assert/strict';
import { afterEach, mock, test } from 'node:test';
import { downloadWorkspaceZip, MAX_WORKSPACE_ZIP_BYTES } from './workspace-zip-download';

const api = 'https://console.aglit.ai/api';
const token = 'synthetic-not-a-provider-token';
afterEach(() => mock.restoreAll());

function replies(responses: Response[]) {
  const requests: Array<{
    url: string;
    authorization: string | null;
    redirect: string | undefined;
  }> = [];
  mock.method(globalThis, 'fetch', async (url: URL, init: RequestInit) => {
    requests.push({
      url: String(url),
      authorization: new Headers(init.headers).get('authorization'),
      redirect: init.redirect,
    });
    const response = responses.shift();
    assert.ok(response, 'unexpected additional network request');
    return response;
  });
  return requests;
}
const ok = () =>
  new Response('synthetic-zip', {
    headers: { 'content-type': 'application/zip' },
  });
const redirect = (location: string) => new Response(null, { status: 302, headers: { location } });
const download = (sourceUrl: string) =>
  downloadWorkspaceZip({
    sourceUrl,
    publicApiBaseUrl: api,
    accessToken: token,
  });

test('external public ZIPs and lookalike hosts never receive the OAuth bearer', async () => {
  const requests = replies([ok(), ok(), ok()]);
  for (const source of [
    'https://cdn.example.invalid/workspace.zip',
    'https://console.aglit.ai.evil.invalid/api/workspace.zip',
    'https://console.aglit.ai/assets/workspace.zip',
  ]) {
    const result = await download(source);
    assert.equal(result.buffer.toString(), 'synthetic-zip');
  }
  assert.ok(
    requests.every((request) => request.authorization === null && request.redirect === 'manual')
  );
});

test('configured first-party API downloads retain the intended bearer through in-audience redirects', async () => {
  const requests = replies([redirect('/api/artifacts/next'), ok()]);
  await download(`${api}/artifacts/current`);
  assert.deepEqual(
    requests.map((request) => request.authorization),
    [`Bearer ${token}`, `Bearer ${token}`]
  );
});

test('cross-origin redirect strips credentials permanently even if redirected back to the API', async () => {
  const requests = replies([
    redirect('https://cdn.example.invalid/package.zip'),
    redirect(`${api}/artifacts/back`),
    ok(),
  ]);
  await download(`${api}/artifacts/current`);
  assert.deepEqual(
    requests.map((request) => request.authorization),
    [`Bearer ${token}`, null, null]
  );
});

test('an external or same-origin non-API source cannot redirect into an authenticated request', async () => {
  const requests = replies([
    redirect(`${api}/artifacts/target`),
    ok(),
    redirect(`${api}/artifacts/target`),
    ok(),
  ]);
  await download('https://cdn.example.invalid/package.zip');
  await download('https://console.aglit.ai/assets/package.zip');
  assert.ok(requests.every((request) => request.authorization === null));
});

test('origin configuration without /api still limits credentials to /api paths', async () => {
  const requests = replies([ok(), ok()]);
  await downloadWorkspaceZip({
    sourceUrl: `${api}/artifacts/one`,
    publicApiBaseUrl: 'https://console.aglit.ai',
    accessToken: token,
  });
  await downloadWorkspaceZip({
    sourceUrl: 'https://console.aglit.ai/public.zip',
    publicApiBaseUrl: 'https://console.aglit.ai',
    accessToken: token,
  });
  assert.deepEqual(
    requests.map((request) => request.authorization),
    [`Bearer ${token}`, null]
  );
});

test('URL credentials, non-HTTP schemes and HTTPS downgrade fail before unsafe requests', async () => {
  const requests = replies([redirect('http://cdn.example.invalid/package.zip')]);
  for (const source of [
    'file:///tmp/package.zip',
    'https://user:secret@cdn.example.invalid/package.zip',
    'http://cdn.example.invalid/package.zip',
  ]) {
    await assert.rejects(download(source), /HTTP|credentials/);
  }
  assert.equal(requests.length, 0);
  await assert.rejects(download(`${api}/artifacts/one`), /HTTPS/);
  assert.equal(requests.length, 1);
});

test('configured loopback API remains usable during development', async () => {
  const requests = replies([ok()]);
  await downloadWorkspaceZip({
    sourceUrl: 'http://127.0.0.1:8787/api/artifacts/one',
    publicApiBaseUrl: 'http://127.0.0.1:8787',
    accessToken: token,
  });
  assert.equal(requests[0].authorization, `Bearer ${token}`);
});

test('redirect loops, oversized bodies and upstream failures fail with bounded errors', async () => {
  const requests = replies(Array.from({ length: 6 }, () => redirect(`${api}/artifacts/loop`)));
  await assert.rejects(download(`${api}/artifacts/loop`), /redirect/);
  assert.equal(requests.length, 6);
  mock.restoreAll();
  replies([
    new Response('unused', {
      headers: { 'content-length': String(MAX_WORKSPACE_ZIP_BYTES + 1) },
    }),
    new Response('do not echo private upstream error', { status: 403 }),
  ]);
  await assert.rejects(download(`${api}/artifacts/large`), /128 MiB/);
  await assert.rejects(
    download(`${api}/artifacts/private`),
    (error) =>
      error instanceof Error && error.message === 'Workspace ZIP download failed (HTTP 403).'
  );
});
