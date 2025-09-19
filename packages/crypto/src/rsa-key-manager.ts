import * as crypto from 'crypto';
import * as fs from 'fs/promises';
import * as path from 'path';
import { injectable, inject } from 'tsyringe';

const RSA_KEY_SIZE = 4096;
const RSA_PUBLIC_EXPONENT = 65537;
const SIGNATURE_ALGORITHM = 'RSA-SHA256';

export interface RSAKeypair {
  publicKey: string;
  privateKey: string;
  subdomainHash: string;
  fingerprint: string;
  createdAt: string;
  keySize: number;
}

interface StoredKeyInfo {
  fingerprint: string;
  subdomainHash: string;
  createdAt: string;
  keySize: number;
  encryptionMethod: 'none' | 'aes-256-gcm';
  lastUsed: string;
}

export interface SignatureResult {
  signature: string;
  algorithm: typeof SIGNATURE_ALGORITHM;
  timestamp: string;
  subdomainHash: string;
}

export interface VerificationResult {
  isValid: boolean;
  algorithm: typeof SIGNATURE_ALGORITHM;
  timestamp: string;
  error?: string;
}

export interface SecureStoreResult {
  success: boolean;
  keyId: string;
  error?: string;
}

export interface LoadPrivateKeyResult {
  privateKey: string | null;
  error?: string;
}

export interface StorageManager {
  getPath(type: string): string;
}

@injectable()
export class RSAKeyManagerService {
  private readonly keyStorageDir: string;
  private currentKeypair: RSAKeypair | null = null;

  constructor(@inject('StorageManager') private readonly storageManager: StorageManager) {
    this.keyStorageDir = path.join(this.storageManager.getPath('auth'), 'rsa');
    void this.initializeKeyStorage();
  }

  /**
   * Initialize secure key storage directory.
   */
  private async initializeKeyStorage(): Promise<void> {
    try {
      await fs.mkdir(this.keyStorageDir, { recursive: true, mode: 0o700 });
      console.log(`🔐 [RSA-KEY-MANAGER] Initialized secure key storage: ${this.keyStorageDir}`);
    } catch (error) {
      console.error('❌ [RSA-KEY-MANAGER] Failed to initialize key storage:', error);
      throw error;
    }
  }

  /**
   * Generate a cryptographically secure RSA keypair.
   */
  async generateKeypair(password?: string): Promise<RSAKeypair> {
    try {
      console.log('🔐 [RSA-KEY-MANAGER] Generating secure 4096-bit RSA keypair...');

      const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', {
        modulusLength: RSA_KEY_SIZE,
        publicKeyEncoding: {
          type: 'spki',
          format: 'pem'
        },
        privateKeyEncoding: {
          type: 'pkcs8',
          format: 'pem',
          cipher: password ? 'aes-256-cbc' : undefined,
          passphrase: password
        },
        publicExponent: RSA_PUBLIC_EXPONENT
      });

      const subdomainHash = this.deriveSubdomainHash(publicKey);
      const fingerprint = this.derivePublicKeyFingerprint(publicKey);

      const keypair: RSAKeypair = {
        publicKey,
        privateKey,
        subdomainHash,
        fingerprint,
        createdAt: new Date().toISOString(),
        keySize: RSA_KEY_SIZE
      };

      this.currentKeypair = keypair;

      console.log(`✅ [RSA-KEY-MANAGER] Generated keypair with subdomain: ${subdomainHash}.aglit.ai`);
      console.log(`🔑 [RSA-KEY-MANAGER] Key fingerprint: ${fingerprint}`);

      return keypair;
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown keypair generation error';
      console.error(`❌ [RSA-KEY-MANAGER] Keypair generation failed: ${errorMessage}`);
      throw new Error(`RSA keypair generation failed: ${errorMessage}`);
    }
  }

  /**
   * Store the private key securely on disk.
   */
  async secureStorePrivateKey(keypair: RSAKeypair, masterPassword?: string): Promise<SecureStoreResult> {
    try {
      console.log(`🔐 [RSA-KEY-MANAGER] Storing private key securely for subdomain: ${keypair.subdomainHash}`);

      const keyId = `rsa_${keypair.fingerprint.substring(0, 16)}`;

      let encryptedPrivateKey = keypair.privateKey;
      let encryptionMethod: StoredKeyInfo['encryptionMethod'] = 'none';

      if (masterPassword) {
        const encryptionResult = await this.encryptPrivateKey(keypair.privateKey, masterPassword);
        encryptedPrivateKey = encryptionResult.encryptedKey;
        encryptionMethod = encryptionResult.method;
      }

      const keyInfo: StoredKeyInfo = {
        fingerprint: keypair.fingerprint,
        subdomainHash: keypair.subdomainHash,
        createdAt: keypair.createdAt,
        keySize: keypair.keySize,
        encryptionMethod,
        lastUsed: new Date().toISOString()
      };

      const keyPath = path.join(this.keyStorageDir, `${keyId}.pem`);
      const infoPath = path.join(this.keyStorageDir, `${keyId}.json`);
      const pubKeyPath = path.join(this.keyStorageDir, `${keyId}.pub`);

      await fs.writeFile(keyPath, encryptedPrivateKey, { mode: 0o600 });
      await fs.writeFile(infoPath, JSON.stringify(keyInfo, null, 2), { mode: 0o600 });
      await fs.writeFile(pubKeyPath, keypair.publicKey, { mode: 0o644 });

      console.log(`✅ [RSA-KEY-MANAGER] Private key stored securely: ${keyId}`);
      return { success: true, keyId };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown storage error';
      console.error(`❌ [RSA-KEY-MANAGER] Private key storage failed: ${errorMessage}`);
      return { success: false, keyId: '', error: errorMessage };
    }
  }

  /**
   * Load a stored private key.
   */
  async loadPrivateKey(subdomainHash: string, masterPassword?: string): Promise<LoadPrivateKeyResult> {
    try {
      const keyInfo = await this.findKeyBySubdomain(subdomainHash);
      if (!keyInfo) {
        return { privateKey: null, error: 'Key not found' };
      }

      const keyId = `rsa_${keyInfo.fingerprint.substring(0, 16)}`;
      const keyPath = path.join(this.keyStorageDir, `${keyId}.pem`);
      const infoPath = path.join(this.keyStorageDir, `${keyId}.json`);

      const encryptedPrivateKey = await fs.readFile(keyPath, 'utf8');

      let privateKey = encryptedPrivateKey;
      if (keyInfo.encryptionMethod !== 'none') {
        if (!masterPassword) {
          return { privateKey: null, error: 'Master password required for encrypted key' };
        }
        privateKey = await this.decryptPrivateKey(encryptedPrivateKey, masterPassword, keyInfo.encryptionMethod);
      }

      keyInfo.lastUsed = new Date().toISOString();
      await fs.writeFile(infoPath, JSON.stringify(keyInfo, null, 2), { mode: 0o600 });

      console.log(`✅ [RSA-KEY-MANAGER] Private key loaded for subdomain: ${subdomainHash}`);
      return { privateKey };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown loading error';
      console.error(`❌ [RSA-KEY-MANAGER] Private key loading failed: ${errorMessage}`);
      return { privateKey: null, error: errorMessage };
    }
  }

  /**
   * Sign challenge data using the stored private key - UPDATED TO USE PKCS1 v1.5 PADDING
   */
  async signChallenge(challengeData: string, subdomainHash: string, masterPassword?: string): Promise<SignatureResult> {
    console.log(`🔐 [RSA-KEY-MANAGER] Signing challenge for subdomain: ${subdomainHash}`);

    const keyResult = await this.loadPrivateKey(subdomainHash, masterPassword);
    if (!keyResult.privateKey) {
      throw new Error(keyResult.error || 'Failed to load private key');
    }

    // FIXED: Changed from PSS to PKCS1 v1.5 padding to match verification
    const signature = crypto.sign(SIGNATURE_ALGORITHM, Buffer.from(challengeData, 'utf8'), {
      key: keyResult.privateKey,
      padding: crypto.constants.RSA_PKCS1_PADDING
    });

    const result: SignatureResult = {
      signature: signature.toString('hex'),
      algorithm: SIGNATURE_ALGORITHM,
      timestamp: new Date().toISOString(),
      subdomainHash
    };

    console.log(`✅ [RSA-KEY-MANAGER] Challenge signed successfully for subdomain: ${subdomainHash}`);
    return result;
  }

  /**
   * Verify a signature with the provided public key - UPDATED TO USE PKCS1 v1.5 PADDING
   */
  async verifySignature(challengeData: string, signature: string, publicKey: string): Promise<VerificationResult> {
    try {
      console.log('🔐 [RSA-KEY-MANAGER] Verifying signature...');

      // FIXED: Changed from PSS to PKCS1 v1.5 padding to match signing
      const isValid = crypto.verify(SIGNATURE_ALGORITHM, Buffer.from(challengeData, 'utf8'), {
        key: publicKey,
        padding: crypto.constants.RSA_PKCS1_PADDING
      }, Buffer.from(signature, 'hex'));

      console.log(`${isValid ? '✅' : '❌'} [RSA-KEY-MANAGER] Signature verification ${isValid ? 'passed' : 'failed'}`);

      return {
        isValid,
        algorithm: SIGNATURE_ALGORITHM,
        timestamp: new Date().toISOString()
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown verification error';
      console.error(`❌ [RSA-KEY-MANAGER] Signature verification failed: ${errorMessage}`);
      return {
        isValid: false,
        algorithm: SIGNATURE_ALGORITHM,
        timestamp: new Date().toISOString(),
        error: errorMessage
      };
    }
  }

  /**
   * List stored RSA keys metadata.
   */
  async listStoredKeys(): Promise<StoredKeyInfo[]> {
    try {
      const files = await fs.readdir(this.keyStorageDir);
      const infoFiles = files.filter(file => file.endsWith('.json'));

      const keyInfos: StoredKeyInfo[] = [];
      for (const file of infoFiles) {
        try {
          const infoPath = path.join(this.keyStorageDir, file);
          const content = await fs.readFile(infoPath, 'utf8');
          const keyInfo = JSON.parse(content) as StoredKeyInfo;
          keyInfos.push(keyInfo);
        } catch {
          // Ignore malformed metadata files
        }
      }

      return keyInfos.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
    } catch (error) {
      console.error('❌ [RSA-KEY-MANAGER] Failed to list stored keys:', error);
      return [];
    }
  }

  /**
   * Retrieve a public key for a given subdomain hash.
   */
  async getPublicKey(subdomainHash: string): Promise<string | null> {
    try {
      const keyInfo = await this.findKeyBySubdomain(subdomainHash);
      if (!keyInfo) {
        return null;
      }

      const keyId = `rsa_${keyInfo.fingerprint.substring(0, 16)}`;
      const pubKeyPath = path.join(this.keyStorageDir, `${keyId}.pub`);
      return await fs.readFile(pubKeyPath, 'utf8');
    } catch (error) {
      console.error(`❌ [RSA-KEY-MANAGER] Failed to get public key for subdomain ${subdomainHash}:`, error);
      return null;
    }
  }

  /**
   * Delete a stored RSA key.
   */
  async deleteKey(subdomainHash: string): Promise<{ success: boolean; error?: string }> {
    try {
      const keyInfo = await this.findKeyBySubdomain(subdomainHash);
      if (!keyInfo) {
        return { success: false, error: 'Key not found' };
      }

      const keyId = `rsa_${keyInfo.fingerprint.substring(0, 16)}`;
      const keyPath = path.join(this.keyStorageDir, `${keyId}.pem`);
      const infoPath = path.join(this.keyStorageDir, `${keyId}.json`);
      const pubKeyPath = path.join(this.keyStorageDir, `${keyId}.pub`);

      await Promise.all([
        fs.unlink(keyPath),
        fs.unlink(infoPath),
        fs.unlink(pubKeyPath)
      ]);

      console.log(`🗑️ [RSA-KEY-MANAGER] Deleted key for subdomain: ${subdomainHash}`);
      return { success: true };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown deletion error';
      console.error(`❌ [RSA-KEY-MANAGER] Key deletion failed: ${errorMessage}`);
      return { success: false, error: errorMessage };
    }
  }

  /**
   * Generate subdomain hash from public key - moved from domain-verification-service
   */
  deriveSubdomainHash(publicKey: string): string {
    // Remove PEM headers and whitespace for consistent hashing
    const keyData = publicKey
      .replace(/-----BEGIN PUBLIC KEY-----/g, '')
      .replace(/-----END PUBLIC KEY-----/g, '')
      .replace(/\s+/g, '');

    const keyBody = publicKey.trim().split(/\r?\n/).slice(1, -1).join('\n');
    const hash = crypto.createHash('sha256');
    hash.update(keyBody, 'utf8');
    return hash.digest('hex').substring(0, 16);
  }

  /**
   * Generate public key fingerprint - moved from domain-verification-service
   */
  derivePublicKeyFingerprint(publicKey: string): string {
    const hash = crypto.createHash('sha256');
    hash.update(publicKey, 'utf8');
    return hash.digest('hex').substring(0, 32);
  }

  /**
   * Locate key metadata by subdomain hash.
   */
  private async findKeyBySubdomain(subdomainHash: string): Promise<StoredKeyInfo | null> {
    const keys = await this.listStoredKeys();
    return keys.find(key => key.subdomainHash === subdomainHash) ?? null;
  }

  /**
   * Encrypt private key with master password.
   */
  private async encryptPrivateKey(privateKey: string, masterPassword: string): Promise<{ encryptedKey: string; method: StoredKeyInfo['encryptionMethod'] }> {
    const salt = crypto.randomBytes(32);
    const key = crypto.scryptSync(masterPassword, salt, 32);
    const iv = crypto.randomBytes(12);

    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    const encrypted = Buffer.concat([cipher.update(privateKey, 'utf8'), cipher.final()]);
    const authTag = cipher.getAuthTag();

    const encryptedData = {
      salt: salt.toString('hex'),
      iv: iv.toString('hex'),
      authTag: authTag.toString('hex'),
      encrypted: encrypted.toString('hex')
    };

    return {
      encryptedKey: JSON.stringify(encryptedData),
      method: 'aes-256-gcm'
    };
  }

  /**
   * Decrypt private key with master password.
   */
  private async decryptPrivateKey(encryptedData: string, masterPassword: string, method: StoredKeyInfo['encryptionMethod']): Promise<string> {
    if (method !== 'aes-256-gcm') {
      throw new Error(`Unsupported encryption method: ${method}`);
    }

    const parsed = JSON.parse(encryptedData) as { salt: string; iv: string; authTag: string; encrypted: string };

    const salt = Buffer.from(parsed.salt, 'hex');
    const iv = Buffer.from(parsed.iv, 'hex');
    const authTag = Buffer.from(parsed.authTag, 'hex');
    const encrypted = Buffer.from(parsed.encrypted, 'hex');

    const key = crypto.scryptSync(masterPassword, salt, 32);
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(authTag);

    const decrypted = Buffer.concat([decipher.update(encrypted), decipher.final()]);
    return decrypted.toString('utf8');
  }
}