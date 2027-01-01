import { randomUUID } from 'node:crypto';
import { mkdir, open, rename, unlink, lstat, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { getCodexNativeIoService } from '../../../provider/codex-native-io-service';
import { commitText } from './file-write-reservation';
import { ensureParentDirectoryExists, supervisedWrite } from './file-tool-service';

type Target = NonNullable<Awaited<ReturnType<typeof supervisedWrite>>>;
type Edit = {
  file: string; before?: string; after: string;
  signal?: AbortSignal;
  authorize: () => void;
  backup: () => Promise<string | null>;
};

async function saveDraft(target: Target, edit: Edit) {
  await mkdir(target.drafts, { recursive: true, mode: 0o700 });
  const file = path.join(target.drafts, randomUUID() + '.json');
  const handle = await open(file + '.tmp', 'wx', 0o600);
  try {
    await handle.writeFile(JSON.stringify({ binding: target.key, file: edit.file,
      before: edit.before ?? null, after: edit.after }));
    await handle.sync();
  } finally {
    await handle.close();
  }
  await rename(file + '.tmp', file);
  return file;
}

function transient(e: unknown) {
  const error = e as NodeJS.ErrnoException;
  return ['ENOTCONN','ENXIO','EIO','ESTALE','ETIMEDOUT','ECONNRESET','ENETUNREACH','EHOSTUNREACH']
    .includes(error.code ?? '') || /project share (disconnected|is reconnecting)/i.test(error.message);
}

// The caller holds the canonical file reservation. Only retry preflight.
// Never dispatch a second mutation after an ambiguous native response.
export async function deliverProjectEdit(target: Target, edit: Edit) {
  edit.signal?.throwIfAborted();
  const draft = await saveDraft(target, edit);
  return { draft, delivery: reconcile(target, edit, draft) };
}

async function reconcile(target: Target, edit: Edit, draft: string) {
  const { file, before, after } = edit;
  const io = getCodexNativeIoService();
  const expected = Buffer.from(after);
  const deadline = Date.now() + 5 * 60_000;
  let backup: string | null = null;
  let sent = false;
  try {
    for (;;) {
      edit.signal?.throwIfAborted();
      if (await target.ready()) {
        try {
          edit.signal?.throwIfAborted();
          edit.authorize();
          if (!sent && before === undefined) {
            await ensureParentDirectoryExists(file);
            edit.authorize();
          }
          const parent = path.dirname(file);
          const relative = path.relative(await realpath(target.root), await realpath(parent));
          if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative))
            throw Error('Destination left the original project.');
          const volume = (await stat(target.root)).dev;
          if ((await stat(parent)).dev !== volume) throw Error('Project share disconnected.');
          const current = await lstat(file).catch((e: NodeJS.ErrnoException) => {
            if (e.code !== 'ENOENT') throw e;
            return undefined;
          });
          if (current && (!current.isFile() || current.dev !== volume))
            throw Error('Project destination changed type or volume.');
          if (!sent && before === undefined && current)
            throw Error('Another writer created this file. Compare both versions.');
          const bytes = current && await io.readFile(file);
          if (sent) {
            if (!await target.ready()) throw Error('Project share disconnected.');
            if (bytes?.equals(expected)) break;
            throw Error('Shared bytes do not match. Compare the file with the draft.');
          }
          if (before !== undefined && !bytes?.equals(Buffer.from(before)))
            throw Error('Project file changed. Compare the draft with the shared version.');
          if (before !== undefined && !backup) {
            backup = await edit.backup();
            if (!backup) {
              if (await target.ready()) throw Error('Cannot preserve a backup before editing.');
              throw Error('Project share disconnected.');
            }
          }
          if (!await target.ready()) throw Error('Project share disconnected.');
          edit.signal?.throwIfAborted();
          edit.authorize();
          sent = true;
          if (before === undefined) {
            // Exclusive creation closes the race with another computer between
            // checking for a conflict and publishing the new file.
            const handle = await open(file, 'wx', 0o666);
            try {
              if ((await handle.stat()).dev !== volume) throw Error('Project share disconnected.');
              await handle.writeFile(expected);
            } finally { await handle.close(); }
          } else {
            await commitText(io, file, before, after);
          }
          if (await target.ready()) {
            edit.authorize();
            if ((await io.readFile(file)).equals(expected) && await target.ready()) break;
          }
        } catch (error) {
          if (!transient(error) && !(sent && (error as Error).message.startsWith('Delivery unconfirmed.'))) throw error;
        }
      }
      if (Date.now() >= deadline) throw Error(sent ? 'Delivery unconfirmed.' : 'Project still offline.');
      await delay(2000, undefined, { signal: edit.signal });
    }
  } catch (error) {
    throw Error((error as Error).message + ' Local edit preserved at ' + draft + '. Do not report as synced.');
  }
  await unlink(draft).catch(() => console.warn('[Project Sync] Delivered edit retained locally', draft));
  return backup;
}


// Keep the reservation until the actual operation settles, even if the tool
// has returned a pending receipt. A pending receipt is never a success event.
export async function waitForDelivery(queued: Awaited<ReturnType<typeof deliverProjectEdit>>,
    release: () => void) {
  const delivery = queued.delivery.finally(release);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const outcome = await Promise.race([
      delivery.then(backup => ({ backup })),
      new Promise<{ pending: true }>(resolve => {
        timer = setTimeout(() => resolve({ pending: true }), 8000);
      }),
    ]);
    if ('backup' in outcome) return outcome;
    void delivery.catch(error => console.warn('[Project Sync] Pending edit needs attention', error.message));
    return { pending: {
      content: [{ type: 'text' as const, text: 'Saved locally. Project synchronization pending. Continue independent work. ' +
        'Do not repeat this write or report it as delivered. Verify the shared file before completion. ' +
        'The draft is removed after verification and retained on conflict or timeout: ' + queued.draft }],
      _meta: { delivery: 'pending', draft: queued.draft },
    }};
  } finally {
    clearTimeout(timer);
  }
}
