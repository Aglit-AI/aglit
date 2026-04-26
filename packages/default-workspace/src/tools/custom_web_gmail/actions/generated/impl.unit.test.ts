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
