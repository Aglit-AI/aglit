import assert from 'node:assert/strict';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';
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
