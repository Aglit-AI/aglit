const assert = require('node:assert/strict');
const test = require('node:test');
const { resolveCloudflareDeployToken } = require('./cloudflare-deploy-auth.cjs');
const machine = 'allen@aglit.ai';

test('explicit API token does not invoke gcloud', () => {
  assert.equal(
    resolveCloudflareDeployToken({
      env: { CLOUDFLARE_API_TOKEN: 'machine-token' },
      execute: () => {
        throw new Error('unexpected');
      },
    }),
    'machine-token'
  );
});
test('missing machine identity and personal accounts fail before execution', () => {
  for (const account of [undefined, 'allen@aglit.ai', '']) {
    assert.throws(
      () =>
        resolveCloudflareDeployToken({
          env: { AGLIT_CLOUDFLARE_TOKEN_SERVICE_ACCOUNT: account },
          execute: () => {
            assert.fail('must not invoke gcloud');
          },
        }),
      /Personal OAuth/
    );
  }
});
test('named machine account overrides ambient personal credential selectors', () => {
  let invoked = false;
  assert.equal(
    resolveCloudflareDeployToken({
      env: {
        AGLIT_CLOUDFLARE_TOKEN_SERVICE_ACCOUNT: machine,
        CLOUDSDK_AUTH_ACCESS_TOKEN: 'personal',
        CLOUDSDK_AUTH_CREDENTIAL_FILE_OVERRIDE: 'personal-file',
        CLOUDSDK_AUTH_IMPERSONATE_SERVICE_ACCOUNT: 'other',
      },
      execute: (command, args, options) => {
        invoked = true;
        assert.equal(command, 'gcloud');
        assert.ok(args.includes('--account=' + machine));
        assert.equal(options.env.CLOUDSDK_AUTH_ACCESS_TOKEN, undefined);
        assert.equal(options.env.CLOUDSDK_AUTH_CREDENTIAL_FILE_OVERRIDE, undefined);
        assert.equal(options.env.CLOUDSDK_AUTH_IMPERSONATE_SERVICE_ACCOUNT, undefined);
        assert.equal(options.env.CLOUDSDK_CORE_DISABLE_PROMPTS, '1');
        return 'machine-token\n';
      },
    }),
    'machine-token'
  );
  assert.equal(invoked, true);
});
test('failed machine authentication never leaks output or retries personal auth', () => {
  let calls = 0;
  assert.throws(
    () =>
      resolveCloudflareDeployToken({
        env: { AGLIT_CLOUDFLARE_TOKEN_SERVICE_ACCOUNT: machine },
        execute: () => {
          calls++;
          throw new Error('sensitive captured output');
        },
      }),
    error =>
      !error.message.includes('sensitive captured output') &&
      /no personal OAuth fallback/.test(error.message)
  );
  assert.equal(calls, 1);
});
