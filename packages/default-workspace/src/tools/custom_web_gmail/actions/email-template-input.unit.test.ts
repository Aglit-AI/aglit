import assert from 'node:assert/strict';
import test from 'node:test';

import {
  buildStringEmailTemplate,
  readNativeEmailTemplateFile,
  resolveFileEmailTemplate,
} from './email-template-input.ts';

test('native file adapter dispatches through the exact audited SDK contract', async () => {
  const result = await readNativeEmailTemplateFile('/owned/template.html', {
    runTool: async request => {
      assert.equal(request.toolName, 'p1_file');
      assert.deepEqual(request.args, {
        action: 'view',
        file_path: '/owned/template.html',
        max_lines: 2000,
        x_aglit_ai_risk_score: 15,
      });
      assert.equal(request.timeoutMs, 30000);
      return { success: true, content: '<p>owned template</p>' };
    },
    unwrapToolResult: response => response as { success: boolean; content: string },
  });
  assert.equal(result.content, '<p>owned template</p>');
});

test('an unavailable native file result fails without rendering a template', async () => {
  await assert.rejects(
    resolveFileEmailTemplate(
      { action: 'send_email', email_template: { file_path: '/owned/template.html' } },
      filePath =>
        readNativeEmailTemplateFile(filePath, {
          runTool: async () => null,
          unwrapToolResult: () => null,
        })
    ),
    /Email template file read failed or was incomplete/
  );
});

test('HTML substitutions escape values and never recursively substitute', () => {
  const body = buildStringEmailTemplate({
    action: 'send_email',
    email_template: {
      template: '<p>{{name}}: {{message}}</p>',
      substitutions: { name: '<img src=x onerror=alert(1)>', message: '{{other}}' },
    },
  });
  assert.match(body.html, /&lt;img/);
  assert.match(body.html, /{{other}}/);
  assert.doesNotMatch(body.html, /<img/);
});
test('plain text and Markdown retain useful alternative bodies', () => {
  assert.deepEqual(
    buildStringEmailTemplate({
      action: 'send_email',
      email_template: { template: 'Hi {{name}}', format: 'text', substitutions: { name: 'Allen' } },
    }),
    { html: '<div style="white-space:pre-wrap">Hi Allen</div>', text: 'Hi Allen' }
  );
  const body = buildStringEmailTemplate({
    action: 'send_email',
    email_template: {
      template: '**{{name}}**',
      format: 'markdown',
      substitutions: { name: 'Allen' },
    },
  });
  assert.equal(body.html, '<p><strong>Allen</strong></p>');
  assert.equal(body.text, 'Allen');
});
test('file path resolves once through the provided audited reader', async () => {
  let reads = 0;
  const body = await resolveFileEmailTemplate(
    {
      action: 'send_email',
      email_template: { file_path: '/session/template.html', substitutions: { count: 3 } },
    },
    async path => {
      reads++;
      assert.equal(path, '/session/template.html');
      return {
        success: true,
        content: '<p>{{count}} done</p>',
        continuation: { hasMore: false, isPartial: false },
      };
    }
  );
  assert.equal(reads, 1);
  assert.equal(body.html, '<p>3 done</p>');
});
test('denied and partial file reads never render a fallback', async () => {
  for (const result of [
    { success: false },
    { success: true, content: '<p>x</p>', continuation: { hasMore: true } },
    { success: true, content: '<p>x</p>', continuation: { isPartial: true } },
  ]) {
    await assert.rejects(
      resolveFileEmailTemplate(
        { action: 'send_email', email_template: { file_path: '/session/template.html' } },
        async () => result
      )
    );
  }
});
test('invalid or ambiguous inputs fail before file access', async () => {
  for (const email_template of [
    { file_path: 'relative.html' },
    { file_path: '/a.html', template: '<p>x</p>' },
    { file_path: '/a.html', id: 'aglit_task_update' },
    { file_path: '/a.html', unexpected: true },
    { file_path: '/a.html', substitutions: { x: {} } },
    { file_path: '/a.unknown' },
  ]) {
    await assert.rejects(
      resolveFileEmailTemplate({ action: 'send_email', email_template }, async () => {
        throw Error('Reader must not be called');
      }),
      /Email template|email template|email substitution|email templates/
    );
  }
  assert.throws(
    () =>
      buildStringEmailTemplate({
        action: 'send_email',
        email_template: { template: '<p>{{missing}}</p>' },
      }),
    /Missing email substitution/
  );
  assert.throws(() =>
    buildStringEmailTemplate({
      action: 'send_email',
      bodyHtml: '<p>other</p>',
      email_template: { template: '<p>x</p>' },
    })
  );
});
test('Windows absolute paths and file formats work without changing native permissions', async () => {
  const body = await resolveFileEmailTemplate(
    {
      action: 'send_email',
      email_template: { file_path: 'C:\\templates\\daily.txt', substitutions: { name: 'Allen' } },
    },
    async () => ({ success: true, content: 'Hi {{name}}' })
  );
  assert.equal(body.text, 'Hi Allen');
});
