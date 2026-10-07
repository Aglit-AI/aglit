// Synthetic local benchmark only; no model API, accounts or external requests.
const { performance } = require('node:perf_hooks');
const { JSDOM } = require('jsdom');
const fs = require('node:fs');
const path = require('node:path');
const html = '<form method=post><input name=username><input type=password><button>Sign in</button></form>';
const dom = new JSDOM(html, { url: 'https://login.example.test', runScripts: 'outside-only' });
try {
  const w = dom.window;
  w.HTMLElement.prototype.getBoundingClientRect = () => ({ width: 120, height: 24 });
  w.eval(fs.readFileSync(path.join(__dirname, 'credential-autofill.js'), 'utf8'));
  const durations = [];
  let modelCredentialBytes = 0;
  for (let i = 0; i < 100; i++) {
    const started = performance.now();
    const result = w.AGLIT_FILL_MANAGED_LOGIN({ origin: 'https://login.example.test', username: 'alice@example.test', password: 'synthetic-secret', submit: false });
    if (!result.ok || JSON.stringify(result).includes('synthetic-secret')) throw Error('Invalid benchmark result');
    durations.push(performance.now() - started);
    modelCredentialBytes += JSON.stringify(result).includes('synthetic-secret') ? Buffer.byteLength('synthetic-secret') : 0;
  }
  durations.sort((a, b) => a - b);
  console.log(JSON.stringify({ fixture: 'visible-post-form-jsdom', samples: durations.length,
    local_p50_ms: durations[49], local_p95_ms: durations[94], model_credential_bytes: modelCredentialBytes,
    model_credential_tokens: 0, end_to_end_model_latency: 'not measured',
    note: 'Zero tokens refers only to credentials. Total model tokens and production end-to-end latency were not measured.' }, null, 2));
} finally { dom.window.close(); }
