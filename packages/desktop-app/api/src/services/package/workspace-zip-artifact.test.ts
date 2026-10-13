import assert from 'node:assert/strict';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';
import zlib from 'zlib';
import { afterEach, mock, test } from 'node:test';
import AdmZip from 'adm-zip';
import { resolveRemoteZipPackageRoots } from './remote-workspace-package-cache';
import { createRemotePackageArtifactZip, extractWorkspaceZip } from './workspace-zip-artifact';

const temporary: string[] = [];
afterEach(async () => {
  mock.restoreAll();
  for (const root of temporary.splice(0)) await fs.rm(root, { recursive: true, force: true });
});
async function fixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'aglit-zip-security-test-'));
  temporary.push(root);
  await fs.mkdir(path.join(root, 'defaults'));
  await fs.writeFile(
    path.join(root, 'package.json'),
    JSON.stringify({ name: 'synthetic-workspace', version: '0.0.0' })
  );
  await fs.writeFile(
    path.join(root, 'defaults/metadata.json'),
    JSON.stringify({ slug: 'synthetic-workspace' })
  );
  return root;
}
async function put(root: string, name: string, data = 'synthetic fixture, no real credentials') {
  const file = path.join(root, 'defaults', name);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, data);
}
const archive = (root: string) =>
  createRemotePackageArtifactZip({
    packageRoot: root,
    defaultsRoot: path.join(root, 'defaults'),
  });
const safeZip = () => {
  const zip = new AdmZip();
  zip.addFile('defaults/metadata.json', Buffer.from('{"slug":"synthetic"}'));
  return zip;
};

test('normal metadata, agents, tasks, icons, branding and scripts survive export and extraction', async () => {
  const root = await fixture();
  const names = [
    'agents/user-agents.json',
    'tasks/tasks.json',
    'assets/icon.png',
    'branding/theme.css',
    'scripts/runtime.py',
    'skills/skills.json',
    'browsers/browser-profiles.json',
    'terminals/terminal-profiles.json',
    'desktop-apps/desktop-app-profiles.json',
    'tools/custom-tools.json',
    'widgets/widgets.json',
  ];
  for (const name of names) await put(root, name);
  const bytes = await archive(root);
  const zip = new AdmZip(bytes);
  assert.ok(zip.getEntry('package.json'));
  for (const name of names) assert.ok(zip.getEntry(`defaults/${name}`));
  const target = path.join(root, 'extracted');
  await extractWorkspaceZip(bytes, target);
  for (const name of names)
    assert.equal(
      await fs.readFile(path.join(target, 'defaults', name), 'utf8'),
      'synthetic fixture, no real credentials'
    );
});

for (const name of [
  '.env',
  '.env.production',
  '.ssh/id_ed25519',
  'auth.json',
  'assets/credentials.json',
  'assets/backup.sql',
  'assets/image.png.bak',
  'assets/nested.zip',
  'assets/certificate.p12',
  'assets/identity.pem',
  'unknown/data.json',
]) {
  test(`export rejects ${name} without exposing contents`, async () => {
    const root = await fixture();
    await put(root, name, 'SYNTHETIC-VALUE-MUST-NOT-APPEAR-IN-ERROR');
    await assert.rejects(
      archive(root),
      (error) =>
        error instanceof Error &&
        /Workspace ZIP rejected/.test(error.message) &&
        !error.message.includes('SYNTHETIC-VALUE')
    );
  });
}

test('renaming a private key or recognizable credential does not allow exporting it', async () => {
  for (const value of [
    'REDACTED PRIVATE KEY',
    'ghp_' + 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8',
  ]) {
    const root = await fixture();
    await put(root, 'assets/ordinary.txt', value);
    await assert.rejects(archive(root), /private key material|credential token material/);
  }
});

test('obvious placeholder examples in legitimate resources remain publishable', async () => {
  const root = await fixture();
  await put(
    root,
    'skills/example.md',
    'Set apiKey to your own value. Example: sk-' + 'EXAMPLE_PLACEHOLDER_DO_NOT_USE_1234567890'
  );
  await archive(root);
});

test('both internal and external symlinks are rejected before their contents are read', async () => {
  for (const outside of [false, true]) {
    const root = await fixture();
    const secret = path.join(root, outside ? 'private.txt' : 'defaults/metadata.json');
    if (outside) await fs.writeFile(secret, 'synthetic private fixture');
    await fs.mkdir(path.join(root, 'defaults/assets'));
    await fs.symlink(secret, path.join(root, 'defaults/assets/icon.txt'));
    await assert.rejects(archive(root), /links and special files/);
  }
});

test('extraction rejects traversal, private filenames, symlinks and collisions before writing', async () => {
  const root = await fixture();
  const cases: Buffer[] = [];
  for (const name of [
    'defaults/assets/.env',
    'defaults/assets/auth.json',
    'defaults/assets/nested.zip',
  ]) {
    const zip = safeZip();
    zip.addFile(name, Buffer.from('synthetic'));
    cases.push(zip.toBuffer());
  }
  const link = safeZip();
  link.addFile('defaults/assets/link.txt', Buffer.from('/private/synthetic'));
  link.getEntry('defaults/assets/link.txt')!.header.attr = (0o120777 << 16) >>> 0;
  cases.push(link.toBuffer());
  const collision = safeZip();
  collision.addFile('defaults/Metadata.json', Buffer.from('{}'));
  cases.push(collision.toBuffer());
  const traversal = safeZip();
  traversal.addFile('xx/evil.txt', Buffer.from('synthetic'));
  const escaped = Buffer.from(traversal.toBuffer());
  for (
    let at = escaped.indexOf('xx/evil.txt');
    at !== -1;
    at = escaped.indexOf('xx/evil.txt', at + 1)
  )
    escaped.write('../evil.txt', at);
  cases.push(escaped);
  for (const [index, bytes] of cases.entries()) {
    const target = path.join(root, `rejected-${index}`);
    await assert.rejects(extractWorkspaceZip(bytes, target), /Workspace ZIP rejected/);
    await assert.rejects(fs.access(target), /ENOENT/);
  }
});

test('extraction also rejects renamed private key content', async () => {
  const root = await fixture();
  const zip = safeZip();
  zip.addFile(
    'defaults/assets/ordinary.txt',
    Buffer.from('REDACTED PRIVATE KEY')
  );
  await assert.rejects(
    extractWorkspaceZip(zip.toBuffer(), path.join(root, 'rejected')),
    /private key material/
  );
});

test('extraction never writes through an existing destination', async () => {
  const root = await fixture();
  await assert.rejects(
    extractWorkspaceZip(safeZip().toBuffer(), path.join(root, 'defaults')),
    /EEXIST/
  );
  assert.equal(
    await fs.readFile(path.join(root, 'defaults/metadata.json'), 'utf8'),
    '{"slug":"synthetic-workspace"}'
  );
});

test('first remote ZIP fetch creates a safe cache parent in empty user data and reuses the result', async () => {
  const root = await fixture();
  const userDataPath = path.join(root, 'empty-user-data');
  await fs.mkdir(userDataPath);
  const bytes = safeZip().toBuffer();
  let requests = 0;
  mock.method(globalThis, 'fetch', async (_url: URL, init: RequestInit) => {
    requests += 1;
    assert.equal(new Headers(init.headers).get('authorization'), null);
    return new Response(new Uint8Array(bytes), { headers: { 'content-type': 'application/zip' } });
  });
  const options = {
    userDataPath,
    reference: {
      id: 'synthetic-reference',
      sourceReference: 'https://cdn.example.invalid/package.zip',
      version: '1.0.0',
    },
    publicApiBaseUrl: 'https://console.aglit.ai/api',
    accessToken: 'synthetic-not-a-provider-token',
  };
  const first = await resolveRemoteZipPackageRoots(options);
  assert.ok(first);
  assert.equal(
    await fs.readFile(path.join(first.defaultsRoot, 'metadata.json'), 'utf8'),
    '{"slug":"synthetic"}'
  );
  const cached = await resolveRemoteZipPackageRoots(options);
  assert.deepEqual(cached, first);
  assert.equal(requests, 1);
  await assert.rejects(
    resolveRemoteZipPackageRoots({
      ...options,
      reference: { ...options.reference, id: '../outside' },
    }),
    /unsafe cache identifier/
  );
  assert.equal(requests, 1);
});

function declaredEmptyDeflatedZip(payload: Buffer): Buffer {
  const zip = safeZip();
  const name = 'defaults/assets/empty.txt';
  // Store deflated bytes verbatim, then construct a central/local declaration
  // of an empty deflated entry. Fixtures remain tiny even in the malformed case.
  zip.addFile(name, zlib.deflateRawSync(payload));
  zip.getEntry(name)!.header.method = 0;
  const parsed = new AdmZip(zip.toBuffer());
  const entry = parsed.getEntry(name)!;
  entry.header.method = 8;
  entry.header.size = 0;
  entry.header.crc = 0;
  return parsed.toBuffer();
}

test('a forged zero expanded size cannot remove the decompression output cap', async () => {
  const root = await fixture();
  const bytes = declaredEmptyDeflatedZip(Buffer.from('small synthetic nonempty payload'));
  const original = zlib.inflateRawSync;
  const calls: number[] = [];
  mock.method(zlib, 'inflateRawSync', (input: Buffer, options: zlib.ZlibOptions) => {
    // Metadata has a normal positive cap; the malicious empty entry must have 1.
    calls.push(options.maxOutputLength!);
    assert.ok(options.maxOutputLength! > 0);
    return original(input, options);
  });
  const target = path.join(root, 'malformed-zero');
  await assert.rejects(extractWorkspaceZip(bytes, target), /invalid empty compressed entry/);
  assert.ok(calls.includes(1));
  await assert.rejects(fs.access(target), /ENOENT/);
});

test('legitimate stored and deflated empty resources extract as empty files', async () => {
  const root = await fixture();
  const stored = safeZip();
  stored.addFile('defaults/assets/empty.txt', Buffer.alloc(0));
  for (const [index, bytes] of [
    stored.toBuffer(),
    declaredEmptyDeflatedZip(Buffer.alloc(0)),
  ].entries()) {
    const target = path.join(root, `normal-empty-${index}`);
    await extractWorkspaceZip(bytes, target);
    assert.equal((await fs.stat(path.join(target, 'defaults/assets/empty.txt'))).size, 0);
  }
});

test('a cached direct-layout workspace can be republished without its runtime ready marker', async () => {
  const root = await fixture();
  const userDataPath = path.join(root, 'direct-user-data');
  await fs.mkdir(userDataPath);
  const zip = new AdmZip();
  zip.addFile('metadata.json', Buffer.from('{"slug":"synthetic-direct"}'));
  zip.addFile('agents/user-agents.json', Buffer.from('[]'));
  mock.method(globalThis, 'fetch', async () => new Response(new Uint8Array(zip.toBuffer())));
  const cached = await resolveRemoteZipPackageRoots({
    userDataPath,
    reference: {
      id: 'direct-reference',
      sourceReference: 'https://cdn.example.invalid/direct.zip',
    },
    publicApiBaseUrl: 'https://console.aglit.ai/api',
  });
  assert.ok(cached);
  assert.equal(cached.packageRoot, cached.defaultsRoot);
  await fs.access(path.join(cached.defaultsRoot, '.ready'));
  // Even marker contents that would fail the content scanner must be ignored,
  // never inspected or copied into the republished archive.
  await fs.writeFile(
    path.join(cached.defaultsRoot, '.ready'),
    '-----BEGIN PRIVATE KEY-----\nsynthetic service marker'
  );
  const exported = new AdmZip(await createRemotePackageArtifactZip(cached));
  assert.deepEqual(
    exported
      .getEntries()
      .map((entry) => entry.entryName)
      .sort(),
    ['defaults/agents/user-agents.json', 'defaults/metadata.json']
  );
  await fs.writeFile(path.join(cached.defaultsRoot, '.env'), 'synthetic private fixture');
  await assert.rejects(createRemotePackageArtifactZip(cached), /private state/);
});
