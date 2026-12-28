import fs from 'fs';
import type { NativeUserSubmissionBoundary } from '../chat/pending-user-message-service';
import { matchesNativeUserFileIdentity } from '../chat/native-user-file-identity';

export interface NativeUserHistory {
  capture(
    threadId: string,
    rolloutPath: string,
    stopped?: () => boolean
  ): NativeUserSubmissionBoundary | Promise<NativeUserSubmissionBoundary>;
  read(
    threadId: string,
    rolloutPath: string,
    cursor: string | undefined,
    boundary: NativeUserSubmissionBoundary | undefined,
    stopped: () => boolean
  ): Promise<{ data: Array<{ item: unknown }>; nextCursor: string | null }>;
}

const verifyThread = (fd: number, threadId: string): boolean => {
  const stat = fs.fstatSync(fd);
  if (!stat.isFile()) throw new Error('Native rollout is not a regular file');
  const head = Buffer.alloc(Math.min(stat.size, 1024 * 1024));
  fs.readSync(fd, head, 0, head.length, 0);
  const newline = head.indexOf(10);
  if (newline < 0) throw new Error('Native rollout has no complete identity record');
  const record = JSON.parse(head.subarray(0, newline).toString('utf8'));
  if (
    record.type !== 'session_meta' ||
    (record.payload?.id ?? record.payload?.session_id) !== threadId
  )
    throw new Error('Native rollout thread identity mismatch');
  const parent = record.payload?.forked_from_id;
  return typeof parent === 'string' && parent.length > 0 && parent !== threadId;
};

// Windows Codex can return C:\... on creation and \\?\C:\... on resume.
// Only tolerate that exact prefix on absolute drive paths. Keep case, thread,
// file identity and cursor checks intact. Never resolve a saved mailbox path.
function sameRolloutPath(saved: string, current: string): boolean {
  if (saved === current) return true;
  if (process.platform !== 'win32') return false;
  const prefix = '\\\\?\\';
  const alias = (plain: string, extended: string) =>
    /^[A-Za-z]:\\/.test(plain) && extended === prefix + plain;
  return alias(saved, current) || alias(current, saved);
}

/** Read only the rollout returned by the native thread RPC, never discover other chats. */
export const nativeUserHistory: NativeUserHistory = {
  async capture(threadId, rolloutPath, stopped = () => false) {
    const deadline = Date.now() + 30_000;
    while (!stopped()) {
      let fd: number | undefined;
      try {
        fd = fs.openSync(rolloutPath, 'r');
        verifyThread(fd, threadId);
        const stat = fs.fstatSync(fd, { bigint: true });
        if (stat.size > BigInt(Number.MAX_SAFE_INTEGER))
          throw new Error('Native rollout exceeds the supported cursor range');
        let end = Number(stat.size);
        while (end > 0 && !stopped()) {
          const tail = Buffer.alloc(Math.min(end, 64 * 1024));
          fs.readSync(fd, tail, 0, tail.length, end - tail.length);
          // Include an incomplete last record rather than starting mid-JSON.
          const newline = tail.lastIndexOf(10);
          if (newline >= 0)
            return {
              threadId,
              rolloutPath,
              cursor: String(end - tail.length + newline + 1),
              fileIdentity: { dev: stat.dev.toString(), ino: stat.ino.toString() },
            };
          end -= tail.length;
          if (Date.now() >= deadline) throw new Error('Codex native submission boundary timed out');
          await new Promise<void>(resolve => setImmediate(resolve));
        }
        throw new Error('Native conversation closed');
      } catch (error) {
        if (
          (error as NodeJS.ErrnoException).code !== 'ENOENT' &&
          (error as Error).message !== 'Native rollout has no complete identity record'
        )
          throw error;
        if (Date.now() >= deadline) throw new Error('Codex native submission boundary timed out');
      } finally {
        if (fd !== undefined) fs.closeSync(fd);
      }
      // thread/start responds before the new rollout is necessarily flushed.
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    throw new Error('Native conversation closed');
  },
  async read(threadId, rolloutPath, cursor, boundary, stopped) {
    if (boundary && (boundary.threadId !== threadId || !sameRolloutPath(boundary.rolloutPath, rolloutPath)))
      throw new Error('Pending native user input belongs to a different rollout');
    const offset = Number(cursor ?? 0);
    if (!Number.isSafeInteger(offset) || offset < 0)
      throw new Error('Invalid native rollout cursor');
    const handle = await fs.promises.open(rolloutPath, 'r');
    try {
      const isFork = verifyThread(handle.fd, threadId);
      if (boundary?.beforeFirstTurn && isFork)
        throw new Error('Initial native submission cannot belong to a fork');
      const stat = await handle.stat({ bigint: true });
      if (stat.size > BigInt(Number.MAX_SAFE_INTEGER))
        throw new Error('Native rollout exceeds the supported cursor range');
      const size = Number(stat.size);
      if (
        offset > size ||
        (boundary && !boundary.beforeFirstTurn && !matchesNativeUserFileIdentity(stat, boundary.fileIdentity))
      )
        throw new Error('Native rollout was replaced or truncated');
      const data: Array<{ item: unknown }> = [];
      const buffer = Buffer.alloc(64 * 1024);
      let position = offset;
      let fragments: Buffer[] = [];
      let skipLine = false;
      while (position < size) {
        if (stopped()) throw new Error('Native conversation closed');
        const { bytesRead } = await handle.read(
          buffer,
          0,
          Math.min(buffer.length, size - position),
          position
        );
        if (!bytesRead) throw new Error('Native rollout was truncated during recovery');
        let begin = 0;
        for (let index = 0; index < bytesRead; index++) {
          if (buffer[index] !== 10) continue;
          if (!skipLine) fragments.push(Buffer.from(buffer.subarray(begin, index)));
          const line = skipLine ? '' : Buffer.concat(fragments).toString('utf8');
          fragments = [];
          skipLine = false;
          const end = position + index + 1;
          if (line.includes('"item_completed"') && line.includes('"UserMessage"')) {
            const record = JSON.parse(line);
            const event = record.payload;
            if (
              record.type === 'event_msg' &&
              event?.type === 'item_completed' &&
              event.item?.type === 'UserMessage'
            ) {
              if (event.thread_id === threadId) {
                data.push({
                  item: {
                    type: 'userMessage',
                    clientId: event.item.client_id,
                    content: event.item.content,
                  },
                });
              } else if (!isFork || boundary || typeof event.thread_id !== 'string' || !event.thread_id) {
                throw new Error('Native rollout user identity mismatch');
              }
              // A legacy full scan of a fork can encounter copied parent events.
              // Only this thread's events can confirm a submission to this chat.
            }
          }
          begin = index + 1;
          if (data.length === 100)
            return { data, nextCursor: end < size ? String(end) : null };
        }
        if (begin < bytesRead && !skipLine) {
          fragments.push(Buffer.from(buffer.subarray(begin, bytesRead)));
          // Discard long tool/output records once their native type is known,
          // instead of retaining a whole old tool payload in memory.
          const prefix = fragments[0].toString('utf8');
          const type = prefix.match(/"type"\s*:\s*"([^"]+)"/)?.[1];
          const itemType = prefix.match(/"item"\s*:\s*\{\s*"type"\s*:\s*"([^"]+)"/)?.[1];
          if ((type && type !== 'event_msg') || (itemType && itemType !== 'UserMessage')) {
            skipLine = true;
            fragments = [];
          }
        }
        position += bytesRead;
      }
      // A partial record cannot establish absence: keep the original pending.
      if (fragments.length || skipLine)
        throw new Error('Native rollout ends in an incomplete record');
      return { data, nextCursor: null };
    } finally {
      await handle.close();
    }
  },
};
