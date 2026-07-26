import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

const read = relativePath => fs.readFileSync(path.join(repoRoot, relativePath), 'utf8');

const walk = relativePath => {
  const absolutePath = path.join(repoRoot, relativePath);
  return fs.readdirSync(absolutePath, { withFileTypes: true }).flatMap(entry => {
    const child = path.join(relativePath, entry.name);
    return entry.isDirectory() ? walk(child) : [child];
  });
};

const scannedFiles = [
  ...walk('packages/desktop-app/api/src/services/tool/first-party-providers'),
  ...walk('packages/types/schema/tool-schemas'),
  'package.json',
  'packages/desktop-app/package.json',
  'packages/desktop-app/api/vite.config.ts',
  'packages/desktop-app/scripts/build-electron-main.js',
  'packages/desktop-app/scripts/before-pack.js',
];

const forbiddenRuntimeNeedles = [
  'p1_office',
  'system_office',
  'OfficeTool',
  'office-tool',
  'office-provider',
];

for (const relativePath of scannedFiles) {
  const content = read(relativePath);
  for (const needle of forbiddenRuntimeNeedles) {
    assert.equal(
      content.includes(needle),
      false,
      `${relativePath} still contains retired office runtime marker ${needle}`
    );
  }
}

const manifestsAndPackaging = [
  'package.json',
  'packages/desktop-app/package.json',
  'packages/desktop-app/api/vite.config.ts',
  'packages/desktop-app/scripts/build-electron-main.js',
  'packages/desktop-app/scripts/before-pack.js',
];

const retiredDependencies = [
  'docx',
  'exceljs',
  'xlsx',
  'nodemailer',
  'python-shell',
  'fluent-ffmpeg',
];

for (const relativePath of manifestsAndPackaging) {
  const content = read(relativePath);
  for (const dependency of retiredDependencies) {
    assert.equal(
      content.includes(`'${dependency}'`) || content.includes(`"${dependency}"`),
      false,
      `${relativePath} still packages retired dependency ${dependency}`
    );
  }
}

const systemSchema = read('packages/types/schema/tool-schemas/system/p1_system.yaml');
const transcriptionSchema = read('packages/types/schema/tool-schemas/system/transcribe_audio.yaml');
const transcriptionTool = read(
  'packages/desktop-app/api/src/services/tool/first-party-providers/system/tools/transcribe-audio-tool.ts'
);

assert.match(systemSchema, /transcribe_audio\.yaml/);
assert.match(transcriptionSchema, /const:\s*transcribe_audio/);
assert.match(transcriptionTool, /system_transcribe_audio/);
assert.match(transcriptionTool, /transcribeFileWithCartesia/);

for (const nativeWorkflow of [
  'packages/default-workspace/src/tools/custom_web_gmail',
  'packages/default-workspace/src/tools/custom_web_google_docs',
  'packages/default-workspace/src/tools/custom_web_google_sheets',
  'packages/default-workspace/src/tools/custom_web_microsoft_365',
]) {
  assert.equal(
    fs.existsSync(path.join(repoRoot, nativeWorkflow)),
    true,
    `Missing native browser workflow: ${nativeWorkflow}`
  );
}

console.log(
  JSON.stringify(
    {
      status: 'ok',
      retiredTool: 'p1_office',
      canonicalTranscription: 'p1_system.transcribe_audio',
      scannedFiles: scannedFiles.length,
      nativeWorkflowCount: 4,
    },
    null,
    2
  )
);
