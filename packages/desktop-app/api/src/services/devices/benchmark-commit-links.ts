import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const exec = promisify(execFile);
type Links = { linked: Set<string>; shipped: Set<string> };
const key = (kind: 'chat' | 'thread', id: string) => kind + ':' + (kind === 'thread' ? id.toLowerCase() : id);

/** Read-only Git evidence. Missing repos/refs are unknown, never an unshipped result. */
export async function readCommitLinks(repo: string, since: number): Promise<Links | undefined> {
  const git = async (...args: string[]) => (await exec('git', ['-C', repo, ...args], {
    encoding: 'utf8', timeout: 10_000, maxBuffer: 16 * 1024 * 1024,
  })).stdout;
  try {
    const after = '--since=' + new Date(since).toISOString();
    const [log, master] = await Promise.all([
      git('log', '--all', after, '--format=%H%x1f%(trailers:key=Codex-Thread-Id,valueonly,separator=%x2C)%x1f%(trailers:key=Aglit-Chat-Id,valueonly,separator=%x2C)%x1f%(trailers:key=Chat-Session-Id,valueonly,separator=%x2C)%x1e'),
      git('rev-list', 'master', after),
    ]);
    const onMaster = new Set(master.split(/\s+/));
    const linked = new Set<string>(), shipped = new Set<string>();
    for (const record of log.split('\x1e')) {
      const parts = record.replace(/^\n+/, '').split('\x1f');
      if (parts.length !== 4) continue;
      const [sha, threads, chats, legacy] = parts;
      for (const [kind, values] of [['thread', threads], ['chat', chats + ',' + legacy]] as const) {
        for (const value of values.split(',').map(value => value.trim()).filter(Boolean)) {
          const id = key(kind, value);
          linked.add(id);
          if (onMaster.has(sha)) shipped.add(id);
        }
      }
    }
    return { linked, shipped };
  } catch {
    return undefined;
  }
}

export function commitLinkFacts(links: Links | undefined, chat: string, thread?: string) {
  if (!links) return undefined;
  const keys = [key('chat', chat), ...(thread ? [key('thread', thread)] : [])];
  return { linked: keys.some(id => links.linked.has(id)), shipped: keys.some(id => links.shipped.has(id)) };
}
