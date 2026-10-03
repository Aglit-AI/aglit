import assert from 'node:assert/strict';
import test from 'node:test';
import { renderAglitTaskEmail, markdownToAglitEmailText } from './task-email-template';

test('task email renders progress, images and follow-up links in the shared branded layout', () => {
  const html = renderAglitTaskEmail(
    '## Progress\n\n**Done:** reviewed the plan.\n\n![Project overview](https://example.com/overview.png)\n\n[Watch the walkthrough](https://example.com/video)',
    {
      agentName: 'Milly',
      headline: 'Your project is moving forward',
      subject: 'Project update',
      auditUrl: 'https://console.aglit.ai/task',
      workspaceUrl: 'https://console.aglit.ai/workspace',
      replyToEmail: 'milly@aglit.ai',
      followUpSuggestions: ['Review the next milestone', 'Review the next milestone'],
      sharedDemoAccount: false,
    }
  );
  assert.match(html, /Your project is moving forward/);
  assert.match(html, /<strong>Done:<\/strong>/);
  assert.match(html, /src="https:\/\/example.com\/overview.png"/);
  assert.match(html, /href="https:\/\/example.com\/video"/);
  assert.match(html, /mailto:milly@aglit.ai/);
  assert.equal((html.match(/&quot;Review the next milestone&quot;/g) ?? []).length, 1);
  assert.doesNotMatch(html, /shared demo account/);
});

test('task email escapes user text and keeps suggestions readable without a reply mailbox', () => {
  const html = renderAglitTaskEmail('<script>alert(1)</script>', {
    headline: '<unsafe>',
    followUpSuggestions: ['Pick the next step'],
  });
  assert.doesNotMatch(html, /<script>/);
  assert.match(html, /&lt;unsafe&gt;/);
  assert.match(html, /Pick the next step/);
  assert.doesNotMatch(html, /mailto:/);
  assert.doesNotMatch(html, /continue the same conversation/);
  assert.match(
    markdownToAglitEmailText('**Completed** [plan](https://example.com/plan)'),
    /Completed plan \(https:\/\/example.com\/plan\)/
  );
});
