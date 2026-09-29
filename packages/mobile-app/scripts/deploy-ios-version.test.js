const test = require('node:test');
const assert = require('node:assert/strict');
const { findOrCreateAppStoreVersion } = require('./deploy-ios');

for (const state of ['DEVELOPER_REJECTED', 'WAITING_FOR_REVIEW']) {
  test(`version conflict recovery preserves review state ${state}`, async t => {
    const original = global.fetch;
    t.after(() => {
      global.fetch = original;
    });
    const calls = [];
    const version = {
      id: 'release-slot',
      attributes: { platform: 'IOS', versionString: '1.0.246', appStoreState: state },
    };
    global.fetch = async (url, options) => {
      calls.push({ url, ...options });
      let status = 200;
      let body;
      if (options.method === 'POST') {
        status = 409;
        body = {
          errors: [{ detail: 'You cannot create a new version of the App in the current state' }],
        };
      } else if (options.method === 'PATCH') {
        body = {
          data: { ...version, attributes: { ...version.attributes, versionString: '1.0.250' } },
        };
      } else {
        body = { data: calls.length === 1 ? [] : [version] };
      }
      return new Response(JSON.stringify(body), {
        status,
        headers: { 'Content-Type': 'application/json' },
      });
    };
    if (state === 'DEVELOPER_REJECTED') {
      const result = await findOrCreateAppStoreVersion('test-token', 'app', '1.0.250');
      assert.equal(result.id, 'release-slot');
      assert.equal(result.attributes.versionString, '1.0.250');
      assert.deepEqual(JSON.parse(calls.at(-1).body).data.attributes, { versionString: '1.0.250' });
    } else {
      await assert.rejects(findOrCreateAppStoreVersion('test-token', 'app', '1.0.250'));
      assert.equal(
        calls.some(call => call.method === 'PATCH'),
        false
      );
    }
  });
}

test('build lookup filters on the server so newer builds cannot fall outside the first page', async t => {
  const { listCandidateBuilds } = require('./deploy-ios');
  const original = global.fetch;
  t.after(() => {
    global.fetch = original;
  });
  global.fetch = async url => {
    const query = new URL(url).searchParams;
    assert.equal(query.get('filter[app]'), 'app-id');
    assert.equal(query.get('filter[version]'), '354');
    assert.equal(query.get('filter[preReleaseVersion.version]'), '1.0.250');
    return new Response(
      JSON.stringify({
        data: [{ id: 'new-build', attributes: { version: '354', processingState: 'VALID' } }],
      }),
      { headers: { 'Content-Type': 'application/json' } }
    );
  };
  assert.equal(
    (await listCandidateBuilds('test-token', 'app-id', '1.0.250', 354))[0].id,
    'new-build'
  );
});
