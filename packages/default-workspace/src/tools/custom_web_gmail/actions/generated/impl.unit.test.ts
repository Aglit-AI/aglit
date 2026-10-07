import assert from 'node:assert/strict';
import test from 'node:test';

import { buildGmailApiRawMessageForTest, buildGmailProofSearchQueryForTest } from './impl.ts';

test('buildGmailProofSearchQueryForTest targets sent mail with recipient and subject', () => {
  const query = buildGmailProofSearchQueryForTest({
    to: 'allen@aglit.ai, team@aglit.ai',
    subject: 'Launch status update',
  });

  assert.match(query, /\bin:sent\b/);
  assert.match(query, /\bnewer_than:2d\b/);
  assert.match(query, /\bto:allen@aglit\.ai\b/);
  assert.match(query, /subject:"Launch status update"/);
});

test('buildGmailApiRawMessageForTest includes multipart attachments', () => {
  const rawMessage = buildGmailApiRawMessageForTest({
    to: 'allen@aglit.ai',
    subject: 'Proof email',
    textBody: 'Plain body',
    htmlBody: '<p>Plain body</p>',
    attachments: [
      {
        name: 'report.pdf',
        mimeType: 'application/pdf',
        base64: 'UERGREFUQQ==',
      },
    ],
  });

  assert.match(rawMessage, /To: allen@aglit\.ai/);
  assert.match(rawMessage, /Subject: Proof email/);
  assert.match(rawMessage, /Content-Type: multipart\/mixed; boundary="/);
  assert.match(rawMessage, /Content-Type: multipart\/alternative; boundary="/);
  assert.match(rawMessage, /Content-Type: application\/pdf; name="report\.pdf"/);
  assert.match(rawMessage, /Content-Disposition: attachment; filename="report\.pdf"/);
  assert.match(rawMessage, /UERGREFUQQ==/);
});

test('Gmail template produces branded HTML and a useful plain-text alternative', async () => {
  const { buildGmailTemplateBodies } = await import('./impl.ts');
  const body = buildGmailTemplateBodies(
    {
      action: 'send_email',
      email_template: {
        id: 'aglit_task_update',
        body_markdown: '## Project\n\n**Done**: shipped the plan.',
        agent_name: 'Milly',
        audit_url: 'https://console.aglit.ai/task',
        follow_up_suggestions: ['Plan the next step'],
      },
    },
    'Project update'
  );
  assert.ok(body);
  assert.match(body.html, /Milly responded:/);
  assert.match(body.html, /View progress/);
  assert.match(body.text, /Done: shipped the plan\./);
  assert.match(body.text, /Try asking next:\nPlan the next step/);
});

test('Gmail rejects invalid template inputs before token lookup or browser work', async () => {
  const { buildGmailTemplateBodies, runToolAction } = await import('./impl.ts');
  for (const email_template of [
    { id: 'unknown', body_markdown: 'Update' },
    { id: 'aglit_task_update', body_markdown: 'Update', unexpected: true },
    { id: 'aglit_task_update', body_markdown: 'Update', audit_url: 'javascript:alert(1)' },
    {
      id: 'aglit_task_update',
      body_markdown: 'Update',
      reply_to_email: 'bad\r\nBcc: x@example.com',
    },
    { id: 'aglit_task_update', body_markdown: 'Update', shared_demo_account: 'false' },
    {
      id: 'aglit_task_update',
      body_markdown: 'Update',
      follow_up_suggestions: Array(5).fill('Ask'),
    },
  ]) {
    assert.throws(() => buildGmailTemplateBodies({ action: 'send_email', email_template }));
    const result = await runToolAction({
      toolId: 'custom_web_gmail',
      action: 'send_email',
      input: { action: 'send_email', autoSend: true, email_template },
    });
    assert.equal(result.success, false);
    assert.equal(result.reason, 'invalid_email_template');
  }
  assert.throws(() =>
    buildGmailTemplateBodies({
      action: 'send_email',
      bodyText: 'Other',
      email_template: { id: 'aglit_task_update', body_markdown: 'Update' },
    })
  );
  assert.equal(buildGmailTemplateBodies({ action: 'send_email', bodyText: 'Plain' }), null);
});
