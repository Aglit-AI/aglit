import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, openSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync, closeSync, lstatSync } from 'node:fs';
import { join } from 'node:path';

export type LocalAccountProvider = 'codex' | 'grok' | 'gemini' | 'claude' | 'muse' | 'antigravity';

export type LocalAccountReference = {
  id: string;
  provider: LocalAccountProvider;
  models: string[];
};

type SealedAccount = LocalAccountReference & {
  version: 1;
  ownerDigest: string;
  nonce: string;
  ciphertext: string;
  tag: string;
};

const digest = (value: string): string => createHash('sha256').update(value).digest('hex');

const isProvider = (value: unknown): value is LocalAccountProvider =>
  value === 'codex' || value === 'grok' || value === 'gemini' || value === 'claude' ||
  value === 'muse' || value === 'antigravity';

export class LocalAccountVault {
  constructor(
    private readonly root: string,
    private readonly key: Buffer,
    private readonly registeredModels: Readonly<Partial<Record<LocalAccountProvider, readonly string[]>>>,
    private readonly nativeFiles?: Readonly<{
      ensureDirectory(path: string): void;
      assertDirectory(path: string): unknown;
      assertFile(path: string): unknown;
    }>
  ) {
    if (key.length !== 32) throw new Error('A 256-bit protected vault key is required.');
    if (process.platform === 'win32' && !nativeFiles) {
      throw new Error('Protected account storage requires verifiable filesystem ownership.');
    }
  }

  private assertProtectedDirectory(directory: string): void {
    if (this.nativeFiles) { this.nativeFiles.assertDirectory(directory); return; }
    const entry = lstatSync(directory);
    if (!entry.isDirectory() || entry.isSymbolicLink() ||
        entry.uid !== process.getuid?.() || (entry.mode & 0o077) !== 0) {
      throw new Error('Protected account directory is unavailable.');
    }
  }

  private ensureOwnerDirectory(ownerId: string): string {
    if (this.nativeFiles) {
      this.nativeFiles.ensureDirectory(this.root);
      const directory = this.ownerDirectory(ownerId);
      this.nativeFiles.ensureDirectory(directory);
      return directory;
    }
    mkdirSync(this.root, { recursive: true, mode: 0o700 });
    this.assertProtectedDirectory(this.root);
    const directory = this.ownerDirectory(ownerId);
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    this.assertProtectedDirectory(directory);
    return directory;
  }

  private ownerDirectory(ownerId: string): string {
    if (!ownerId || ownerId !== ownerId.trim()) {
      throw new Error('An authenticated owner is required.');
    }
    return join(this.root, digest(ownerId));
  }

  private accountPath(ownerId: string, accountId: string): string {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(accountId)) {
      throw new Error('Invalid account reference.');
    }
    return join(this.ownerDirectory(ownerId), `${accountId}.json`);
  }

  private read(ownerId: string, accountId: string): SealedAccount {
    this.assertProtectedDirectory(this.root);
    this.assertProtectedDirectory(this.ownerDirectory(ownerId));
    const filePath = this.accountPath(ownerId, accountId);
    const entry = lstatSync(filePath);
    if (this.nativeFiles) this.nativeFiles.assertFile(filePath);
    if (!entry.isFile() || entry.isSymbolicLink() || entry.nlink !== 1 ||
        (!this.nativeFiles && (entry.uid !== process.getuid?.() || (entry.mode & 0o077) !== 0))) {
      throw new Error('Account unavailable.');
    }
    const record = JSON.parse(readFileSync(filePath, 'utf8')) as SealedAccount;
    if (
      record.version !== 1 ||
      record.id !== accountId ||
      record.ownerDigest !== digest(ownerId) ||
      !isProvider(record.provider) ||
      !Array.isArray(record.models) ||
      !record.models.every(model => typeof model === 'string')
    ) {
      throw new Error('Account unavailable.');
    }
    const verified = this.unseal(record);
    verified.fill(0);
    return record;
  }

  private unseal(record: SealedAccount): Buffer {
    const decipher = createDecipheriv(
      'aes-256-gcm', this.key, Buffer.from(record.nonce, 'base64')
    );
    decipher.setAAD(Buffer.from(JSON.stringify([
      record.ownerDigest, record.provider, record.id, record.models,
    ])));
    decipher.setAuthTag(Buffer.from(record.tag, 'base64'));
    return Buffer.concat([
      decipher.update(Buffer.from(record.ciphertext, 'base64')),
      decipher.final(),
    ]);
  }

  private seal(
    ownerId: string,
    account: LocalAccountReference,
    credential: Buffer
  ): SealedAccount {
    const ownerDigest = digest(ownerId);
    const nonce = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, nonce);
    cipher.setAAD(Buffer.from(JSON.stringify([
      ownerDigest, account.provider, account.id, account.models,
    ])));
    const ciphertext = Buffer.concat([cipher.update(credential), cipher.final()]);
    return {
      ...account,
      version: 1,
      ownerDigest,
      nonce: nonce.toString('base64'),
      ciphertext: ciphertext.toString('base64'),
      tag: cipher.getAuthTag().toString('base64'),
    };
  }

  private persist(ownerId: string, record: SealedAccount): void {
    this.ensureOwnerDirectory(ownerId);
    const destination = this.accountPath(ownerId, record.id);
    const temporary = `${destination}.${randomUUID()}.tmp`;
    const handle = openSync(temporary, 'wx', 0o600);
    try {
      writeFileSync(handle, JSON.stringify(record));
    } finally {
      closeSync(handle);
    }
    try {
      renameSync(temporary, destination);
    } catch (error) {
      unlinkSync(temporary);
      throw error;
    }
  }

  enroll(
    ownerId: string,
    provider: LocalAccountProvider,
    credential: Buffer
  ): LocalAccountReference {
    if (provider === 'gemini') throw new Error('Gemini CLI is retired.');
    if (provider === 'muse' || provider === 'antigravity') throw new Error('Provider OAuth login required.');
    const models = isProvider(provider) ? this.registeredModels[provider] : undefined;
    if (!models?.length || !credential.length ||
        !models.every(model => typeof model === 'string' && model.trim())) {
      throw new Error('Invalid account enrollment.');
    }
    const id = randomUUID();
    const account = { id, provider, models: [...new Set(models)] };
    this.persist(ownerId, this.seal(ownerId, account, credential));
    return account;
  }

  /** Native OAuth composition only. Models come from the connected library
   * account; renderer input and the public enrollment router never call this. */
  enrollOAuthLibrary(ownerId: string, provider: Exclude<LocalAccountProvider, 'gemini'>,
    credential: Buffer, models: readonly string[]): LocalAccountReference {
    this.assertOAuthLibraryCredential(provider, credential);
    const account = { id: randomUUID(), provider, models: this.oauthModels(models) };
    this.persist(ownerId, this.seal(ownerId, account, credential));
    return account;
  }

  private oauthModels(models: readonly string[]): string[] {
    if (!Array.isArray(models) || models.length > 512 ||
        models.some(model => typeof model !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/.test(model)) ||
        new Set(models).size !== models.length) throw new Error('Verified OAuth models required.');
    return [...models];
  }

  private assertOAuthLibraryCredential(provider: LocalAccountProvider, credential: Buffer): void {
    if (!isProvider(provider) || provider === 'gemini' || !Buffer.isBuffer(credential) ||
        !credential.length || credential.length > 1048576) throw new Error('Provider OAuth login required.');
    try {
      const value = JSON.parse(credential.toString('utf8'));
      const channel = { codex: 'codex', grok: 'xai', muse: 'meta', antigravity: 'antigravity', claude: 'claude' }[provider];
      if (!value || typeof value !== 'object' || Array.isArray(value) ||
          Object.keys(value).sort().join(',') !== 'auth,kind,provider' ||
          value.kind !== 'aglit-oauth-library-credential-v1' || value.provider !== provider ||
          !value.auth || typeof value.auth !== 'object' || Array.isArray(value.auth) || value.auth.type !== channel)
        throw new Error();
    } catch { throw new Error('Provider OAuth login required.'); }
  }

  updateOAuthLibraryModels(ownerId: string, accountId: string, provider: Exclude<LocalAccountProvider, 'gemini'>,
    models: readonly string[]): LocalAccountReference {
    const next = this.oauthModels(models), credential = this.credential(ownerId, accountId, provider);
    try {
      this.assertOAuthLibraryCredential(provider, credential);
      const account = { id: accountId, provider, models: next };
      this.persist(ownerId, this.seal(ownerId, account, credential));
      return account;
    } finally { credential.fill(0); }
  }

  list(ownerId: string): LocalAccountReference[] {
    const directory = this.ownerDirectory(ownerId);
    let files: string[];
    try {
      this.assertProtectedDirectory(this.root);
      this.assertProtectedDirectory(directory);
      files = readdirSync(directory).filter(file => file.endsWith('.json'));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    }
    return files.map(file => {
      const record = this.read(ownerId, file.slice(0, -5));
      return { id: record.id, provider: record.provider, models: record.provider === 'gemini' ? [] : record.models };
    });
  }

  credential(ownerId: string, accountId: string, provider: LocalAccountProvider): Buffer {
    if (provider === 'gemini') throw new Error('Gemini CLI is retired.');
    const record = this.read(ownerId, accountId);
    if (record.provider !== provider) throw new Error('Account unavailable.');
    return this.unseal(record);
  }

  rotate(ownerId: string, accountId: string, provider: LocalAccountProvider, credential: Buffer): void {
    if (!credential.length) throw new Error('Invalid account credential.');
    const previous = this.credential(ownerId, accountId, provider);
    try {
      let library = false;
      try { library = JSON.parse(previous.toString('utf8'))?.kind === 'aglit-oauth-library-credential-v1'; } catch {}
      if (library)
        this.assertOAuthLibraryCredential(provider, credential);
    } finally { previous.fill(0); }
    const { id, models } = this.read(ownerId, accountId);
    this.persist(ownerId, this.seal(ownerId, { id, provider, models }, credential));
  }
}
