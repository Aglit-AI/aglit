import { createHash } from 'node:crypto';
import { access, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { PipelineStepCompletion } from '@aglit-ai/pipeline-app/device-service';
import { UserOAuthRouter } from '../../routers/user-oauth-router';
import type { FileStorageManager } from './file-storage-manager';
import { currentModelOwner } from '../provider/user-model-connections';

const GMAIL_SEND_SCOPE = 'https://www.googleapis.com/auth/gmail.send';

/** A controller mails its original owner once per stage and run, even across retries and restarts. */
export async function sendAndroidPipelineFailureEmail(
  storage: FileStorageManager,
  input: PipelineStepCompletion,
  query: URLSearchParams
): Promise<void> {
  const { scope, pipelineId, runId, nodeKey } = input;
  const recipient = scope.ownerEmail.trim().toLowerCase();
  if (input.status !== 'failed' || !scope.emailOnFailure || !nodeKey.startsWith('android/') ||
      !/^[a-z0-9._+%-]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(recipient)) return;

  const key = createHash('sha256')
    .update(JSON.stringify([scope.ownerId, scope.deviceId, pipelineId, runId, nodeKey]))
    .digest('hex');
  const messageId = '<aglit-pipeline-' + key + '@aglit.ai>';
  const directory = join(storage.userDataPath, 'pipelines', 'android-failure-email');
  const receipt = join(directory, key + '.json');
  const record = { messageId, attemptId: input.attemptId };
  try {
    await access(receipt);
    return;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }

  const auth = await UserOAuthRouter.getGoogleAccessTokensForScopes(storage, [GMAIL_SEND_SCOPE], recipient);
  const sender = auth.ok && auth.tokens.find(token => token.email === recipient);
  if (!sender) {
    console.warn('[Pipelines] Android failure email requires a Gmail send connection for the Pipeline owner.');
    return;
  }
  const owner = await currentModelOwner(storage);
  if (owner.ownerId !== scope.ownerId || owner.email !== recipient) return;

  const link = new URL('https://console.staging.aglit.ai/');
  link.search = query.toString();
  const message = [
    'From: ' + recipient,
    'To: ' + recipient,
    'Subject: Aglit Mobile Android Pipeline failure',
    'Message-ID: ' + messageId,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: 8bit',
    '',
    input.stepName + ' failed at ' + input.completedAt + '.',
    'Open the Pipeline to inspect the failed attempt and any retries.',
    link.href,
  ].join('\r\n');
  // Only claim once ready to dispatch. A missing grant must not consume the alert.
  await mkdir(directory, { recursive: true, mode: 0o700 });
  try {
    await writeFile(receipt, JSON.stringify({ ...record, status: 'claimed' }), { flag: 'wx', mode: 0o600 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return;
    throw error;
  }

  // Hold the receipt when Gmail's response is lost. A retry must never duplicate an accepted send.
  const response = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
    method: 'POST',
    redirect: 'error',
    headers: { Authorization: 'Bearer ' + sender.accessToken, 'Content-Type': 'application/json' },
    body: JSON.stringify({ raw: Buffer.from(message, 'utf8').toString('base64url') }),
    signal: AbortSignal.timeout(15000),
  }).catch(async () => {
    await writeFile(receipt, JSON.stringify({ ...record, status: 'unconfirmed' }));
    throw new Error('Gmail did not confirm the Pipeline alert.');
  });
  if (!response.ok) {
    const status = response.status >= 500 ? 'unconfirmed' : 'rejected';
    await writeFile(receipt, JSON.stringify({ ...record, status, httpStatus: response.status }));
    throw new Error('Gmail did not confirm the Pipeline alert.');
  }
  const result = await response.json() as { id?: unknown };
  if (typeof result.id !== 'string' || !result.id) throw new Error('Gmail did not return a delivery receipt.');
  await writeFile(receipt, JSON.stringify({ ...record, status: 'sent', gmailMessageId: result.id }));
}
