import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import { repositoryIdentity } from '@aglit-ai/pipeline-app/device-service';

const git = promisify(execFile);

export async function projectRepositoryIdentity(directory: string) {
  if (!path.isAbsolute(directory)) return;
  const urls = await git('git', ['config', '--no-includes', '--file', path.join(directory, '.git', 'config'), '--get-all', 'remote.origin.url'],
    { timeout: 2000, maxBuffer: 4096, encoding: 'utf8' }).then(result => result.stdout.trim().split(/\r?\n/), () => []);
  try { if (urls.length === 1) return repositoryIdentity(urls[0]); }
  catch { return undefined; }
}
