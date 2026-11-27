import { open, readFile } from 'node:fs/promises';
import { join } from 'node:path';

export type ChatOwnerAccount = Readonly<{ accountId: string; teamId: string }>;
type ChatTarget = Readonly<{ employeeId: string; sessionId: string }>;

const isIdentifier = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= 256 &&
  value.trim() === value && !/[\r\n\0]/.test(value);

const bindingPath = (sessionPath: string) => join(sessionPath, 'chat-owner-binding.json');

export async function persistChatOwnerAtCreation(
  sessionPath: string,
  target: ChatTarget,
  owner: ChatOwnerAccount
): Promise<void> {
  const { accountId, teamId } = owner;
  const { employeeId, sessionId } = target;
  if (![accountId, teamId, employeeId, sessionId].every(isIdentifier)) {
    throw new Error('Invalid chat owner binding');
  }
  const handle = await open(bindingPath(sessionPath), 'wx', 0o600);
  try {
    await handle.writeFile(JSON.stringify({ version: 1, accountId, teamId, employeeId, sessionId }));
    await handle.sync();
  } finally {
    await handle.close();
  }
}

export async function readPersistedChatOwner(
  sessionPath: string,
  target: ChatTarget
): Promise<ChatOwnerAccount | null> {
  try {
    const binding: unknown = JSON.parse(await readFile(bindingPath(sessionPath), 'utf8'));
    if (!binding || typeof binding !== 'object' || Array.isArray(binding)) return null;
    const { version, employeeId, sessionId, accountId, teamId } = binding as Record<string, unknown>;
    if (version !== 1 || employeeId !== target.employeeId || sessionId !== target.sessionId ||
        !isIdentifier(accountId) || !isIdentifier(teamId)) return null;
    return { accountId, teamId };
  } catch (error) {
    if (error instanceof SyntaxError || (error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}
