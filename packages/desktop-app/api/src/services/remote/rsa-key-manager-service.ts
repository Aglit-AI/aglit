import { derivePublicKeyFingerprint } from '@aglit-ai/crypto';
import * as crypto from 'crypto';
import { inject, singleton } from 'tsyringe';
import { FileStorageManager } from '../core/file-storage-manager';

const RSA_KEY_SIZE = 4096;
const RSA_PUBLIC_EXPONENT = 65537;
const SIGNATURE_ALGORITHM = 'RSA-SHA256';

export interface RSAKeypair {
  publicKey: string;
  privateKey: string;
  fingerprint: string;
  createdAt: string;
  keySize: number;
}

interface StoredKeyInfo {
  fingerprint: string;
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

@singleton()
export class RSAKeyManagerService {
  private currentKeypair: RSAKeypair | null = null;

  constructor(@inject('StorageManager') private readonly storageManager: FileStorageManager) {
    // No directory creation needed - StorageManager handles everything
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
          format: 'pem',
        },
        privateKeyEncoding: {
          type: 'pkcs8',
          format: 'pem',
          cipher: password ? 'aes-256-cbc' : undefined,
          passphrase: password,
        },
        publicExponent: RSA_PUBLIC_EXPONENT,
      });

      const fingerprint = derivePublicKeyFingerprint(publicKey);

      const keypair: RSAKeypair = {
        publicKey,
        privateKey,
        fingerprint,
        createdAt: new Date().toISOString(),
        keySize: RSA_KEY_SIZE,
      };

      this.currentKeypair = keypair;

      console.log(
        `✅ [RSA-KEY-MANAGER] Generated app-level RSA keypair with fingerprint: ${fingerprint.substring(0, 16)}...`
      );
      console.log(`🔑 [RSA-KEY-MANAGER] Key fingerprint: ${fingerprint}`);

      return keypair;
    } catch (error) {
      const errorMessage =
        error instanceof Error ? error.message : 'Unknown keypair generation error';
      console.error(`❌ [RSA-KEY-MANAGER] Keypair generation failed: ${errorMessage}`);
      throw new Error(`RSA keypair generation failed: ${errorMessage}`);
    }
  }

  /**
   * Store the private key securely using StorageManager.
   */
  async secureStorePrivateKey(
    keypair: RSAKeypair,
    masterPassword?: string
  ): Promise<SecureStoreResult> {
    try {
      console.log(
        `🔐 [RSA-KEY-MANAGER] Storing private key securely for fingerprint: ${keypair.fingerprint.substring(0, 16)}...`
      );

      const keyId = `rsa_${keypair.fingerprint.substring(0, 16)}`;

      let encryptedPrivateKey = keypair.privateKey;
      let encryptionMethod: StoredKeyInfo['encryptionMethod'] = 'none';

      if (masterPassword) {
        const encryptionResult = await this.encryptPrivateKey(keypair.privateKey, masterPassword);
        encryptedPrivateKey = encryptionResult.encryptedKey;
        encryptionMethod = encryptionResult.method;
      }

      const keyData = {
        privateKey: encryptedPrivateKey,
        publicKey: keypair.publicKey,
        keyInfo: {
          fingerprint: keypair.fingerprint,
          createdAt: keypair.createdAt,
          keySize: keypair.keySize,
          encryptionMethod,
          lastUsed: new Date().toISOString(),
        },
      };

      await this.storageManager.put('rsa-keys', keyId, keyData);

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
  async loadPrivateKey(
    subdomainHash: string,
    masterPassword?: string
  ): Promise<LoadPrivateKeyResult> {
    try {
      const keyInfo = await this.findKeyBySubdomain(subdomainHash);
      if (!keyInfo) {
        return { privateKey: null, error: 'Key not found' };
      }

      const keyId = `rsa_${keyInfo.fingerprint.substring(0, 16)}`;
      const keyData = await this.storageManager.get<any>('rsa-keys', keyId);

      if (!keyData) {
        return { privateKey: null, error: 'Key data not found' };
      }

      let privateKey = keyData.privateKey;
      if (keyInfo.encryptionMethod !== 'none') {
        if (!masterPassword) {
          return { privateKey: null, error: 'Master password required for encrypted key' };
        }
        privateKey = await this.decryptPrivateKey(
          keyData.privateKey,
          masterPassword,
          keyInfo.encryptionMethod
        );
      }

      // Update last used timestamp
      keyData.keyInfo.lastUsed = new Date().toISOString();
      await this.storageManager.put('rsa-keys', keyId, keyData);

      console.log(`✅ [RSA-KEY-MANAGER] Private key loaded for subdomain: ${subdomainHash}`);
      return { privateKey };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown loading error';
      console.error(`❌ [RSA-KEY-MANAGER] Private key loading failed: ${errorMessage}`);
      return { privateKey: null, error: errorMessage };
    }
  }

  /**
   * Sign challenge data using the stored private key.
   */
  async signChallenge(
    challengeData: string,
    subdomainHash: string,
    masterPassword?: string
  ): Promise<SignatureResult> {
    console.log(`🔐 [RSA-KEY-MANAGER] Signing challenge for subdomain: ${subdomainHash}`);

    const keyResult = await this.loadPrivateKey(subdomainHash, masterPassword);
    if (!keyResult.privateKey) {
      throw new Error(keyResult.error || 'Failed to load private key');
    }

    const signature = crypto.sign(SIGNATURE_ALGORITHM, Buffer.from(challengeData, 'utf8'), {
      key: keyResult.privateKey,
      padding: crypto.constants.RSA_PKCS1_PSS_PADDING,
      saltLength: crypto.constants.RSA_PSS_SALTLEN_DIGEST,
    });

    const result: SignatureResult = {
      signature: signature.toString('hex'),
      algorithm: SIGNATURE_ALGORITHM,
      timestamp: new Date().toISOString(),
      subdomainHash,
    };

    console.log(
      `✅ [RSA-KEY-MANAGER] Challenge signed successfully for subdomain: ${subdomainHash}`
    );
    return result;
  }

  /**
   * Verify a signature with the provided public key.
   */
  async verifySignature(
    challengeData: string,
    signature: string,
    publicKey: string
  ): Promise<VerificationResult> {
    try {
      console.log('🔐 [RSA-KEY-MANAGER] Verifying signature...');

      const isValid = crypto.verify(
        SIGNATURE_ALGORITHM,
        Buffer.from(challengeData, 'utf8'),
        {
          key: publicKey,
          padding: crypto.constants.RSA_PKCS1_PSS_PADDING,
          saltLength: crypto.constants.RSA_PSS_SALTLEN_DIGEST,
        },
        Buffer.from(signature, 'hex')
      );

      console.log(
        `${isValid ? '✅' : '❌'} [RSA-KEY-MANAGER] Signature verification ${isValid ? 'passed' : 'failed'}`
      );

      return {
        isValid,
        algorithm: SIGNATURE_ALGORITHM,
        timestamp: new Date().toISOString(),
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown verification error';
      console.error(`❌ [RSA-KEY-MANAGER] Signature verification failed: ${errorMessage}`);
      return {
        isValid: false,
        algorithm: SIGNATURE_ALGORITHM,
        timestamp: new Date().toISOString(),
        error: errorMessage,
      };
    }
  }

  /**
   * List stored RSA keys metadata.
   */
  async listStoredKeys(): Promise<StoredKeyInfo[]> {
    try {
      const keyIds = await this.storageManager.list('rsa-keys');
      const keyInfos: StoredKeyInfo[] = [];

      for (const keyId of keyIds) {
        try {
          const keyData = await this.storageManager.get<any>('rsa-keys', keyId);
          if (keyData?.keyInfo) {
            keyInfos.push(keyData.keyInfo);
          }
        } catch {
          // Ignore malformed key data
        }
      }

      return keyInfos.sort(
        (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
      );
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
      const keyData = await this.storageManager.get<any>('rsa-keys', keyId);
      return keyData?.publicKey || null;
    } catch (error) {
      console.error(
        `❌ [RSA-KEY-MANAGER] Failed to get public key for subdomain ${subdomainHash}:`,
        error
      );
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
      await this.storageManager.delete('rsa-keys', keyId);

      console.log(`🗑️ [RSA-KEY-MANAGER] Deleted key for subdomain: ${subdomainHash}`);
      return { success: true };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown deletion error';
      console.error(`❌ [RSA-KEY-MANAGER] Key deletion failed: ${errorMessage}`);
      return { success: false, error: errorMessage };
    }
  }

  /**
   * Locate key metadata by subdomain hash.
   */
  private async findKeyBySubdomain(subdomainHash: string): Promise<StoredKeyInfo | null> {
    // Note: This method is deprecated in the new app-level RSA key architecture
    // For now, return null as we no longer store per-subdomain keys
    return null;
  }

  /**
   * Encrypt private key with master password.
   */
  private async encryptPrivateKey(
    privateKey: string,
    masterPassword: string
  ): Promise<{ encryptedKey: string; method: StoredKeyInfo['encryptionMethod'] }> {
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
      encrypted: encrypted.toString('hex'),
    };

    return {
      encryptedKey: JSON.stringify(encryptedData),
      method: 'aes-256-gcm',
    };
  }

  /**
   * Decrypt private key with master password.
   */
  private async decryptPrivateKey(
    encryptedData: string,
    masterPassword: string,
    method: StoredKeyInfo['encryptionMethod']
  ): Promise<string> {
    if (method !== 'aes-256-gcm') {
      throw new Error(`Unsupported encryption method: ${method}`);
    }

    const parsed = JSON.parse(encryptedData) as {
      salt: string;
      iv: string;
      authTag: string;
      encrypted: string;
    };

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
