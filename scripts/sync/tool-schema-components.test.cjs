const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createComponentCollector } = require('./tool-schema-components');
const ts = require('typescript');

function fixture(run) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-schema-components-'));
  const write = (name, schemas) => {
    const filename = path.join(dir, name);
    fs.writeFileSync(filename, JSON.stringify({ components: { schemas } }));
    return filename;
  };
  try { run(dir, write); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

test('imports nested and transitive components, including local recursive references', () => fixture((dir, write) => {
  write('leaf.json', { Leaf: { type: 'string', enum: ['ios', 'android'] } });
  write('devices.json', {
    Device: { type: 'object', properties: { platform: { $ref: './leaf.json#/components/schemas/Leaf' }, next: { $ref: '#/components/schemas/Device' } } },
    Unused: { type: 'string' },
  });
  const definitions = {};
  createComponentCollector(definitions)({ properties: { rows: { type: 'array', items: { $ref: './devices.json#/components/schemas/Device' } } } }, path.join(dir, 'tool.json'));
  assert.deepEqual(Object.keys(definitions).sort(), ['Device', 'Leaf']);
  assert.deepEqual(definitions.Leaf.enum, ['ios', 'android']);
  for (const reference of [definitions.Device.properties.platform.$ref, definitions.Device.properties.next.$ref]) {
    assert.ok(definitions[reference.split('/').at(-1)], 'emitted component refs resolve by canonical name');
  }
}));

test('rejects conflicts with existing definitions and between imported documents', () => fixture((dir, write) => {
  write('first.json', { Device: { type: 'string' } });
  write('second.json', { Device: { type: 'number' } });
  const ref = name => ({ $ref: `./${name}.json#/components/schemas/Device` });
  assert.throws(() => createComponentCollector({ Device: { type: 'boolean' } })(ref('first'), path.join(dir, 'tool.json')), /Conflicting/);
  const collect = createComponentCollector({});
  collect(ref('first'), path.join(dir, 'tool.json'));
  assert.throws(() => collect(ref('second'), path.join(dir, 'tool.json')), /Conflicting/);
}));

test('rejects missing component instead of emitting an untyped object', () => fixture((dir, write) => {
  write('empty.json', {});
  assert.throws(() => createComponentCollector({})({ $ref: './empty.json#/components/schemas/Missing' }, path.join(dir, 'tool.json')), /Unresolved/);
}));

test('generated descriptor accepts a list of different capabilities', () => {
  const generated = fs.readFileSync(path.resolve(__dirname, '../../packages/types/src/generated/tool-schemas.ts'), 'utf8');
  const descriptor = generated.match(/export interface RegisteredDeviceDescriptor \{[\s\S]*?\n\}/)?.[0];
  assert.ok(descriptor, 'regenerate the tool contract before this check');
  const filename = '/generated-device-check.ts';
  const source = `interface Array<T> { length: number; [index: number]: T; }\n${descriptor.replace('export ', '')}\nconst device: RegisteredDeviceDescriptor = { deviceId: 'phone', displayName: 'Phone', kind: 'phone', capabilities: ['screen_view', 'pointer_input'] };`;
  const options = { noLib: true, strict: true, noEmit: true, target: ts.ScriptTarget.ES2022 };
  const host = ts.createCompilerHost(options);
  host.getSourceFile = name => name === filename ? ts.createSourceFile(filename, source, options.target, true) : undefined;
  const program = ts.createProgram([filename], options, host);
  const diagnostics = program.getSemanticDiagnostics(program.getSourceFile(filename));
  assert.deepEqual(diagnostics.map(d => ts.flattenDiagnosticMessageText(d.messageText, '\n')), []);
});
