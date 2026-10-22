// Emit the computer tool profile and the separate private host-control contract.
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '../..');
const source = path.join(root, 'packages/types/schema/mobile-employee-control.schema.json');
const target = path.join(root, 'packages/desktop-app/scripts/mobile-employee/control-schema.generated.json');
fs.writeFileSync(target, JSON.stringify(JSON.parse(fs.readFileSync(source, 'utf8')), null, 2) + '\n');
const computerSource = path.join(root, 'packages/types/schema/mobile-employee-computer.schema.json');
fs.writeFileSync(path.join(path.dirname(target), 'computer-schema.generated.json'), fs.readFileSync(computerSource));
const api = JSON.parse(fs.readFileSync(path.join(root, 'packages/types/schema/mobile-employee.openapi.json'), 'utf8'));
const [route, methods] = Object.entries(api.paths)[0];
const operation = methods.post;
fs.writeFileSync(path.join(path.dirname(target), 'model-operation.generated.json'), JSON.stringify({
  operation_id: operation.operationId, method: 'POST', path: route,
  upstream: operation['x-aglit-fixed-upstream'],
  max_request_bytes: operation['x-aglit-max-request-bytes'],
  max_response_bytes: operation['x-aglit-max-response-bytes'],
}, null, 2) + '\n');
