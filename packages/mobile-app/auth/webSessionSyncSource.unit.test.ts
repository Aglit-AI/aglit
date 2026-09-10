import assert from 'node:assert/strict';
import { test } from 'node:test';
import { JSDOM } from 'jsdom';
import { buildWebSessionSyncFormSource } from './webSessionSyncSource.ts';

test('session handoff submits escaped credentials from the configured origin', () => {
  const uri = 'https://app.aglit.ai/remote-access/api/session/sync';
  const fields = new URLSearchParams({
    sessionId: 'session',
    csrfToken: '\"><script>throw new Error("injection")</script>&',
    redirectTo: 'https://app.aglit.ai/devices/device/workspaces/workspace/chats/session',
  });
  const source = buildWebSessionSyncFormSource(uri, fields);
  let submission:
    | { origin: string; action: string; method: string; values: [string, string][] }
    | undefined;
  const dom = new JSDOM(source.html, {
    url: source.baseUrl,
    runScripts: 'dangerously',
    beforeParse(window) {
      window.HTMLFormElement.prototype.submit = function () {
        submission = {
          origin: window.location.origin,
          action: this.action,
          method: this.method,
          values: Array.from(new window.FormData(this).entries()) as [string, string][],
        };
      };
    },
  });
  assert.deepEqual(submission, {
    origin: 'https://app.aglit.ai',
    action: uri,
    method: 'post',
    values: Array.from(fields.entries()),
  });
  assert.equal(dom.window.document.scripts.length, 1);
  dom.window.close();
});
