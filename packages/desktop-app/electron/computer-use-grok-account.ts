import { ensureModelPythonRuntime } from '../api/src/utils/model-python-runtime';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { PROVIDER_MODELS } from '@aglit-ai/types';
import { createLiteLLMAccountTransport } from '@aglit-ai/runtime-api/node/providers/litellm-account-transport';
import type { LocalModelConnection } from '@aglit-ai/runtime-api/node/providers/model-connection-service';
import { nativeInferenceBinding } from './native-inference-binding';
import { PathManager } from '../api/src/utils/path-manager';
import { getVenvPythonPath } from '../api/src/utils/python-env';

export type ImportedGrokAccount = { id: string; home: string; name: string; accountId: string };
const unavailable = () => Error('Reconnect the original Grok CLI account');
const refreshes = new Map<string, Promise<void>>();

/** Native owner admission is supplied by the same registry as connected Codex accounts. */
export async function localGrokModelConnection(ownerId: string, assertOwner: () => Promise<unknown>,
  account: ImportedGrokAccount, signal: AbortSignal): Promise<LocalModelConnection> {
  const home = account.home, file = path.join(home, 'auth.json');
  const original = fs.lstatSync(home);
  const live = async () => {
    signal.throwIfAborted(); await assertOwner(); signal.throwIfAborted();
    const now = fs.lstatSync(home);
    if (fs.realpathSync(home) !== home || !now.isDirectory() || now.isSymbolicLink() || now.uid !== process.getuid?.() ||
        now.mode & 0o022 || now.dev !== original.dev || now.ino !== original.ino) throw unavailable();
  };
  const read = async () => {
    await live(); const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    let bytes: Buffer | undefined;
    try {
      const stat = fs.fstatSync(fd);
      if (!stat.isFile() || stat.nlink !== 1 || stat.uid !== process.getuid?.() || stat.mode & 0o077 || stat.size < 1 || stat.size > 150000) throw unavailable();
      bytes = fs.readFileSync(fd);
      const value = JSON.parse(bytes.toString('utf8'));
      const records = Object.values(value).filter((entry: any) => entry?.oidc_issuer === 'https://auth.x.ai' && typeof entry.key === 'string') as Array<{ email: string; expires_at: string }>;
      if (records.length !== 1 || typeof records[0].email !== 'string' || !/^[^\s@]+@[^\s@]+$/.test(records[0].email) ||
          account.accountId && records[0].email.toLowerCase() !== account.accountId) throw unavailable();
      const expiresAt = Date.parse(records[0].expires_at);
      if (!Number.isFinite(expiresAt)) throw unavailable();
      const binding = nativeInferenceBinding({ ownerId, accountId: account.id, provider: 'grok' }, bytes, PROVIDER_MODELS.grok);
      await live();
      return { ...binding, expiresAt: Math.min(expiresAt, binding.expiresAt ?? Infinity), identity: records[0].email.toLowerCase(),
        revision: createHash('sha256').update(bytes).digest('hex') };
    } finally { bytes?.fill(0); fs.closeSync(fd); }
  };
  const fresh = async () => {
    let binding = await read();
    if (binding.expiresAt <= Date.now()) {
      let pending = refreshes.get(home);
      if (!pending) {
        pending = new Promise<void>((resolve, reject) => {
          const child = spawn(PathManager.getGrokCliPath(), ['models'], { cwd: home,
            env: { ...process.env, GROK_HOME: home }, stdio: 'ignore', signal, timeout: 30000, windowsHide: true });
          child.once('error', reject); child.once('close', code => code === 0 ? resolve() : reject(unavailable()));
        }).finally(() => { refreshes.delete(home); });
        refreshes.set(home, pending);
      }
      await pending; binding = await read();
    }
    if (binding.expiresAt <= Date.now()) throw unavailable();
    return binding;
  };
  // Discovery reads metadata only; it never starts a login or refresh process.
  const initial = await read();
  let transport: ReturnType<typeof createLiteLLMAccountTransport> | undefined;
  return { id: account.id, name: account.name, kind: 'local', available: initial.expiresAt > Date.now(),
    accountRevision: initial.revision, expiresAt: initial.expiresAt,
    models: PROVIDER_MODELS.grok.map(model => ({ id: model.id, name: model.name, provider: 'grok' })),
    async readCredential(model) {
      if (!PROVIDER_MODELS.grok.some(entry => entry.id === model)) throw unavailable();
      const { identity: _identity, revision: _revision, ...binding } = await fresh(); return binding;
    },
    async dispatch(request, requestSignal) {
      await fresh();
      transport ??= createLiteLLMAccountTransport({ ownerId, accountId: account.id, provider: 'xai', signal,
        python: getVenvPythonPath('litellm'), prepare: ensureModelPythonRuntime, assertOwner: live, readBinding: fresh });
      return transport.dispatch(Buffer.from(JSON.stringify(request)), requestSignal);
    },
  };
}
