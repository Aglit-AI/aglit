// Emit the VM mobile computer profile and the private host-control contract.
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '../..');
const source = path.join(root, 'packages/types/schema/mobile-employee-control.schema.json');
const target = path.join(root, 'packages/desktop-app/scripts/mobile-employee/control-schema.generated.json');
fs.writeFileSync(target, JSON.stringify(JSON.parse(fs.readFileSync(source, 'utf8')), null, 2) + '\n');
const computerSource = path.join(root, 'packages/types/schema/mobile-employee-computer.schema.json');
fs.writeFileSync(path.join(path.dirname(target), 'computer-schema.generated.json'), fs.readFileSync(computerSource));
