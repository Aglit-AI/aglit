import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'crypto';
import type {
  LocalModelProvider,
  LocalProviderLoginSessions,
} from '../api/src/routers/local-model-accounts-router';
import { LocalAccountKeyStore } from './local-account-key-store';

type Login = {
  ownerId: string;
  provider: LocalModelProvider;
  expiresAt: number;
  sealed?: { nonce: Buffer; bytes: Buffer; tag: Buffer };
};

/**
 * Host-only custody, not a login implementation or an authentication boundary.
 * Only the verified local host OAuth principal may begin a login. Give complete
 * exclusively to the existing trusted provider-login driver, never IPC/HTTP/UI.
 */
export class LocalProviderLoginCustody implements LocalProviderLoginSessions {
  private readonly key: Buffer;
  private readonly logins = new Map<string, Login>();
  private closed = false;

  constructor(
    keyStore: LocalAccountKeyStore,
    // Inject the router's LocalProviderLoginOwnershipError to preserve its 403 contract.
    private readonly ownershipError: new () => Error,
    private readonly now: () => number = Date.now
  ) {
    this.key = keyStore.load();
  }

  begin(
    ownerId: string,
    provider: LocalModelProvider
  ): {
    loginSessionId: string;
    complete: (result: Buffer) => void;
    cancel: () => void;
  } {
    if (
      this.closed ||
      !ownerId ||
      ownerId !== ownerId.trim() ||
      (provider !== 'codex' && provider !== 'grok' && provider !== 'gemini' && provider !== 'claude')
    )
      throw new this.ownershipError();
    this.prune();
    if (this.logins.size >= 32) throw new Error('Provider login capacity unavailable');
    const loginSessionId = randomUUID();
    const login: Login = { ownerId, provider, expiresAt: this.now() + 5 * 60 * 1000 };
    this.logins.set(loginSessionId, login);
    return {
      loginSessionId,
      complete: result => {
        try {
          if (
            this.closed ||
            this.logins.get(loginSessionId) !== login ||
            login.sealed ||
            this.now() >= login.expiresAt
          )
            throw new this.ownershipError();
          if (!Buffer.isBuffer(result) || !result.length || result.length > 1024 * 1024) {
            throw new Error('Provider login result unavailable');
          }
          const nonce = randomBytes(12);
          const cipher = createCipheriv('aes-256-gcm', this.key, nonce);
          cipher.setAAD(this.aad(loginSessionId, login));
          login.sealed = {
            nonce,
            bytes: Buffer.concat([cipher.update(result), cipher.final()]),
            tag: cipher.getAuthTag(),
          };
        } catch (error) {
          this.remove(loginSessionId);
          throw error;
        } finally {
          // The trusted driver transfers buffer ownership to custody.
          if (Buffer.isBuffer(result)) result.fill(0);
        }
      },
      cancel: () => this.remove(loginSessionId),
    };
  }

  async consume(
    ownerId: string,
    provider: LocalModelProvider,
    loginSessionId: string
  ): Promise<Buffer> {
    const login = this.logins.get(loginSessionId);
    let plaintext: Buffer | undefined;
    let final: Buffer | undefined;
    // Delete before decryption or any asynchronous work; failed attempts also burn the result.
    this.logins.delete(loginSessionId);
    try {
      if (
        this.closed ||
        !login ||
        login.ownerId !== ownerId ||
        login.provider !== provider ||
        this.now() >= login.expiresAt ||
        !login.sealed
      )
        throw new this.ownershipError();
      const decipher = createDecipheriv('aes-256-gcm', this.key, login.sealed.nonce);
      decipher.setAAD(this.aad(loginSessionId, login));
      decipher.setAuthTag(login.sealed.tag);
      plaintext = decipher.update(login.sealed.bytes);
      final = decipher.final();
      return Buffer.concat([plaintext, final]);
    } finally {
      plaintext?.fill(0);
      final?.fill(0);
      if (login) this.erase(login);
    }
  }

  dispose(): void {
    this.closed = true;
    for (const login of this.logins.values()) this.erase(login);
    this.logins.clear();
    this.key.fill(0);
  }

  private aad(id: string, login: Login): Buffer {
    return Buffer.from(JSON.stringify([1, id, login.ownerId, login.provider, login.expiresAt]));
  }

  private erase(login: Login): void {
    login.sealed?.bytes.fill(0);
    login.sealed?.nonce.fill(0);
    login.sealed?.tag.fill(0);
  }

  private remove(id: string): void {
    const login = this.logins.get(id);
    this.logins.delete(id);
    if (login) this.erase(login);
  }

  private prune(): void {
    for (const [id, login] of this.logins) {
      if (this.now() >= login.expiresAt) this.remove(id);
    }
  }
}
