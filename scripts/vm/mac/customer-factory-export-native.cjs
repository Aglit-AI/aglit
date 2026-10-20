'use strict';
// Dependency-free read-only native admission for the separate Python exporter.
const fs = require('node:fs');
const path = require('node:path');
const c = require('./customer-factory-qualification/build-contract.cjs');
const { admitCapacity, RAW_FLOOR } = require('./customer-factory-qualification/capacity.cjs');
const schema = require('./customer-factory-export.schema.json');
const legacyPrepSchema = require('./customer-factory-input.schema.json');
const lifetimePins = require('./customer-factory-qualification/input-shared-admin-v1.schema.json')
  .properties.lifetimeHelper.allOf[1].properties;
const ARCHIVE_LIMIT = 64 * 1024 ** 3;
function main(argv) {
  c.need(argv.length === 2 && ['--capacity', '--material'].includes(argv[0]) && path.resolve(argv[1]) === argv[1]);
  const custody = new c.Custody();
  try {
    const item = custody.file(argv[1], 65536, true);
    if (argv[0] === '--material') {
      const raw = custody.small(item); c.materialInput(raw.toString('utf8')); custody.stable();
      return { materialSha256: c.sha(raw) };
    }
    const input = c.parse(custody.small(item).toString('utf8')); c.validate(input, schema, 0, schema);
    const prepItem = custody.file(input.preparationInput, 65536, true);
    c.need(custody.hash(prepItem) === input.preparationInputSha256);
    const prep = c.parse(custody.small(prepItem).toString('utf8'));
    c.need(['aglit-customer-mac-factory-input-v2', 'aglit-customer-mac-factory-input-v3', 'aglit-customer-mac-factory-input-v4'].includes(prep.kind));
    const prepSchema = prep.kind === 'aglit-customer-mac-factory-input-v4'
      ? require('./customer-factory-input-v4.schema.json') : prep.kind === 'aglit-customer-mac-factory-input-v3'
        ? require('./customer-factory-input-v3.schema.json') : legacyPrepSchema;
    c.validate(prep, prepSchema, 0, prepSchema);
    const native = path.join(input.candidateDirectory, 'native-inputs'); custody.directory(native, true);
    c.need(fs.readdirSync(native).sort().join(',') === Object.keys(input.nativeInputs).sort().join(','));
    for (const [name, pin] of Object.entries(input.nativeInputs)) {
      const file = path.join(native, name), held = custody.file(file, 1048576);
      c.need(held.size === pin.bytes && custody.hash(held) === pin.sha256);
      if (name === 'customer-tart-channel') {
        c.signedCurrentArchiveCloneHelper(file);
        c.need(c.native(file, ['--archive-clone-version']) === 'native-local-archive-clone-v1');
      } else if (name === 'customer-tart-lifetime') {
        // Admit the existing material's fixed signed pins before a heavy export,
        // as well as the independent normalized native-code binding.
        c.need(pin.sha256 === lifetimePins.sha256.const && pin.bytes === lifetimePins.bytes.const);
        c.signedCurrentLifetimeHelper(file);
      }
      else if (name === 'customer-restore-image') {
        c.need(pin.bytes === prep.restoreHelper.bytes && pin.sha256 === prep.restoreHelper.sha256);
        c.signedRestoreHelper(file, prep.restoreHelper);
      } else c.signedPublisherHelper(file, true);
    }
    const directory = path.join(input.factoryDirectory, 'tart-home', 'vms');
    custody.directory(directory); const vms = fs.readdirSync(directory); c.need(vms.length === 1);
    c.need(/^aglit-customer-factory-[0-9a-f-]{36}$/.test(vms[0]));
    const disk = custody.file(path.join(directory, vms[0], 'disk.img'), 128 * 1024 ** 3);
    const required = disk.size + ARCHIVE_LIMIT + RAW_FLOOR;
    const capacity = admitCapacity(custody, path.join(native, 'customer-restore-image'), prep.restoreHelper,
      input.candidateDirectory, required);
    const observation = capacity.observe(); custody.stable();
    return observation;
  } finally { custody.close(); }
}
if (require.main === module) {
  try { process.stdout.write(JSON.stringify(main(process.argv.slice(2))) + '\n'); }
  catch { process.stderr.write('Closed native export admission rejected; original inputs are preserved\n'); process.exitCode = 2; }
}
module.exports = { main, ARCHIVE_LIMIT };
