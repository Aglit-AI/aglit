const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const deployScript = fs.readFileSync(
  path.join(__dirname, 'deploy-remote-mac-app.sh'),
  'utf8'
);

test('clean Mac host deployment uses the bundled Python runtime', () => {
  assert.match(
    deployScript,
    /host_runtime_python="\$host_payload_app\/Contents\/Resources\/python-standalone\/python\/bin\/python3\.11"/
  );
  assert.match(deployScript, /"\$host_runtime_python" \\\n+      "\$PYTHON_STDIN_ENV_BOOTSTRAP"/);
  assert.doesNotMatch(
    deployScript,
    /HOST_RUNTIME_DEPLOY_ROOT=%q[\s\S]{0,1000}AGLIT_MANAGED_GENERATIONS_KEEP=%q python3 -c/
  );
});
