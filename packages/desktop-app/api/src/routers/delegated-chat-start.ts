import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

export async function claimDelegatedFirstMessage(
  sessionPath: string,
  email: string,
  messageId: string,
  message: string
): Promise<'accepted' | 'duplicate' | 'denied'> {
  const receipt = createHash('sha256').update(JSON.stringify([email, messageId, message])).digest('hex');
  const target = path.join(sessionPath, 'delegated-first-message');
  try {
    await writeFile(target, receipt, { flag: 'wx', mode: 0o600 });
    return 'accepted';
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    return await readFile(target, 'utf8') === receipt ? 'duplicate' : 'denied';
  }
}
