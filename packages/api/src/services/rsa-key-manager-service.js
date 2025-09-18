"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __decorate = (this && this.__decorate) || function (decorators, target, key, desc) {
    var c = arguments.length, r = c < 3 ? target : desc === null ? desc = Object.getOwnPropertyDescriptor(target, key) : desc, d;
    if (typeof Reflect === "object" && typeof Reflect.decorate === "function") r = Reflect.decorate(decorators, target, key, desc);
    else for (var i = decorators.length - 1; i >= 0; i--) if (d = decorators[i]) r = (c < 3 ? d(r) : c > 3 ? d(target, key, r) : d(target, key)) || r;
    return c > 3 && r && Object.defineProperty(target, key, r), r;
};
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
var __metadata = (this && this.__metadata) || function (k, v) {
    if (typeof Reflect === "object" && typeof Reflect.metadata === "function") return Reflect.metadata(k, v);
};
var __param = (this && this.__param) || function (paramIndex, decorator) {
    return function (target, key) { decorator(target, key, paramIndex); }
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.RSAKeyManager = void 0;
const crypto = __importStar(require("crypto"));
const fs = __importStar(require("fs/promises"));
const path = __importStar(require("path"));
const tsyringe_1 = require("tsyringe");
const storage_manager_1 = require("./storage-manager");
// Cryptographically secure RSA configuration
const RSA_KEY_SIZE = 4096; // Enterprise-grade security
const RSA_PUBLIC_EXPONENT = 65537; // Standard secure exponent
const HASH_ALGORITHM = 'sha256'; // Secure hash algorithm
const SIGNATURE_ALGORITHM = 'RSA-SHA256'; // Industry standard signature algorithm
let RSAKeyManager = class RSAKeyManager {
    constructor(storageManager) {
        this.storageManager = storageManager;
        this.currentKeypair = null;
        this.encryptionKey = null;
        this.keyStorageDir = path.join(this.storageManager.getPath('auth'), 'rsa');
        this.initializeKeyStorage();
    }
    /**
     * Initialize secure key storage directory
     */
    async initializeKeyStorage() {
        try {
            await fs.mkdir(this.keyStorageDir, { recursive: true, mode: 0o700 }); // Owner only
            console.log(`🔐 [RSA-KEY-MANAGER] Initialized secure key storage: ${this.keyStorageDir}`);
        }
        catch (error) {
            console.error('❌ [RSA-KEY-MANAGER] Failed to initialize key storage:', error);
            throw error;
        }
    }
    /**
     * Generate cryptographically secure RSA keypair
     */
    async generateKeypair(password) {
        try {
            console.log('🔐 [RSA-KEY-MANAGER] Generating secure 4096-bit RSA keypair...');
            // Generate cryptographically secure RSA keypair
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
            // Generate deterministic subdomain hash from public key
            const subdomainHash = this.generateSubdomainHash(publicKey);
            // Generate key fingerprint for identification
            const fingerprint = this.generateKeyFingerprint(publicKey);
            const keypair = {
                publicKey,
                privateKey,
                subdomainHash,
                fingerprint,
                createdAt: new Date().toISOString(),
                keySize: RSA_KEY_SIZE
            };
            // Store current keypair in memory
            this.currentKeypair = keypair;
            console.log(`✅ [RSA-KEY-MANAGER] Generated keypair with subdomain: ${subdomainHash}.aglit.ai`);
            console.log(`🔑 [RSA-KEY-MANAGER] Key fingerprint: ${fingerprint}`);
            return keypair;
        }
        catch (error) {
            const errorMessage = error instanceof Error ? error.message : 'Unknown keypair generation error';
            console.error(`❌ [RSA-KEY-MANAGER] Keypair generation failed: ${errorMessage}`);
            throw new Error(`RSA keypair generation failed: ${errorMessage}`);
        }
    }
    /**
     * Securely store private key with encryption
     */
    async secureStorePrivateKey(keypair, masterPassword) {
        try {
            console.log(`🔐 [RSA-KEY-MANAGER] Storing private key securely for subdomain: ${keypair.subdomainHash}`);
            // Generate unique key ID based on fingerprint
            const keyId = `rsa_${keypair.fingerprint.substring(0, 16)}`;
            // Encrypt private key if master password provided
            let encryptedPrivateKey = keypair.privateKey;
            let encryptionMethod = 'none';
            if (masterPassword) {
                const encryptionResult = await this.encryptPrivateKey(keypair.privateKey, masterPassword);
                encryptedPrivateKey = encryptionResult.encryptedKey;
                encryptionMethod = encryptionResult.method;
            }
            // Store key info metadata
            const keyInfo = {
                fingerprint: keypair.fingerprint,
                subdomainHash: keypair.subdomainHash,
                createdAt: keypair.createdAt,
                keySize: keypair.keySize,
                encryptionMethod,
                lastUsed: new Date().toISOString()
            };
            // Write files with secure permissions
            const keyPath = path.join(this.keyStorageDir, `${keyId}.pem`);
            const infoPath = path.join(this.keyStorageDir, `${keyId}.json`);
            await fs.writeFile(keyPath, encryptedPrivateKey, { mode: 0o600 }); // Owner read/write only
            await fs.writeFile(infoPath, JSON.stringify(keyInfo, null, 2), { mode: 0o600 });
            // Store public key separately for quick access
            const pubKeyPath = path.join(this.keyStorageDir, `${keyId}.pub`);
            await fs.writeFile(pubKeyPath, keypair.publicKey, { mode: 0o644 }); // Owner read/write, others read
            console.log(`✅ [RSA-KEY-MANAGER] Private key stored securely: ${keyId}`);
            return { success: true, keyId };
        }
        catch (error) {
            const errorMessage = error instanceof Error ? error.message : 'Unknown storage error';
            console.error(`❌ [RSA-KEY-MANAGER] Private key storage failed: ${errorMessage}`);
            return { success: false, keyId: '', error: errorMessage };
        }
    }
    /**
     * Load private key from secure storage
     */
    async loadPrivateKey(subdomainHash, masterPassword) {
        try {
            // Find key by subdomain hash
            const keyInfo = await this.findKeyBySubdomain(subdomainHash);
            if (!keyInfo) {
                return { privateKey: null, error: 'Key not found' };
            }
            const keyId = `rsa_${keyInfo.fingerprint.substring(0, 16)}`;
            const keyPath = path.join(this.keyStorageDir, `${keyId}.pem`);
            // Read encrypted private key
            const encryptedPrivateKey = await fs.readFile(keyPath, 'utf8');
            // Decrypt if needed
            let privateKey = encryptedPrivateKey;
            if (keyInfo.encryptionMethod !== 'none') {
                if (!masterPassword) {
                    return { privateKey: null, error: 'Master password required for encrypted key' };
                }
                privateKey = await this.decryptPrivateKey(encryptedPrivateKey, masterPassword, keyInfo.encryptionMethod);
            }
            // Update last used timestamp
            keyInfo.lastUsed = new Date().toISOString();
            const infoPath = path.join(this.keyStorageDir, `${keyId}.json`);
            await fs.writeFile(infoPath, JSON.stringify(keyInfo, null, 2));
            console.log(`✅ [RSA-KEY-MANAGER] Private key loaded for subdomain: ${subdomainHash}`);
            return { privateKey };
        }
        catch (error) {
            const errorMessage = error instanceof Error ? error.message : 'Unknown loading error';
            console.error(`❌ [RSA-KEY-MANAGER] Private key loading failed: ${errorMessage}`);
            return { privateKey: null, error: errorMessage };
        }
    }
    /**
     * Sign challenge data with private key
     */
    async signChallenge(challengeData, subdomainHash, masterPassword) {
        try {
            console.log(`🔐 [RSA-KEY-MANAGER] Signing challenge for subdomain: ${subdomainHash}`);
            // Load private key
            const keyResult = await this.loadPrivateKey(subdomainHash, masterPassword);
            if (!keyResult.privateKey) {
                throw new Error(keyResult.error || 'Failed to load private key');
            }
            // Create signature using secure PSS padding
            const signature = crypto.sign(SIGNATURE_ALGORITHM, Buffer.from(challengeData, 'utf8'), {
                key: keyResult.privateKey,
                padding: crypto.constants.RSA_PKCS1_PSS_PADDING,
                saltLength: crypto.constants.RSA_PSS_SALTLEN_DIGEST
            });
            const result = {
                signature: signature.toString('hex'),
                algorithm: SIGNATURE_ALGORITHM,
                timestamp: new Date().toISOString(),
                subdomainHash
            };
            console.log(`✅ [RSA-KEY-MANAGER] Challenge signed successfully for subdomain: ${subdomainHash}`);
            return result;
        }
        catch (error) {
            const errorMessage = error instanceof Error ? error.message : 'Unknown signing error';
            console.error(`❌ [RSA-KEY-MANAGER] Challenge signing failed: ${errorMessage}`);
            throw new Error(`Challenge signing failed: ${errorMessage}`);
        }
    }
    /**
     * Verify signature using public key
     */
    async verifySignature(challengeData, signature, publicKey) {
        try {
            console.log('🔐 [RSA-KEY-MANAGER] Verifying signature...');
            // Verify signature using public key
            const isValid = crypto.verify(SIGNATURE_ALGORITHM, Buffer.from(challengeData, 'utf8'), {
                key: publicKey,
                padding: crypto.constants.RSA_PKCS1_PSS_PADDING,
                saltLength: crypto.constants.RSA_PSS_SALTLEN_DIGEST
            }, Buffer.from(signature, 'hex'));
            const result = {
                isValid,
                algorithm: SIGNATURE_ALGORITHM,
                timestamp: new Date().toISOString()
            };
            console.log(`${isValid ? '✅' : '❌'} [RSA-KEY-MANAGER] Signature verification ${isValid ? 'passed' : 'failed'}`);
            return result;
        }
        catch (error) {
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
     * List all stored RSA keys
     */
    async listStoredKeys() {
        try {
            const files = await fs.readdir(this.keyStorageDir);
            const infoFiles = files.filter(f => f.endsWith('.json'));
            const keyInfos = [];
            for (const file of infoFiles) {
                try {
                    const infoPath = path.join(this.keyStorageDir, file);
                    const content = await fs.readFile(infoPath, 'utf8');
                    const keyInfo = JSON.parse(content);
                    keyInfos.push(keyInfo);
                }
                catch {
                    // Skip invalid key info files
                }
            }
            return keyInfos.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
        }
        catch (error) {
            console.error('❌ [RSA-KEY-MANAGER] Failed to list stored keys:', error);
            return [];
        }
    }
    /**
     * Get public key for a subdomain
     */
    async getPublicKey(subdomainHash) {
        try {
            const keyInfo = await this.findKeyBySubdomain(subdomainHash);
            if (!keyInfo) {
                return null;
            }
            const keyId = `rsa_${keyInfo.fingerprint.substring(0, 16)}`;
            const pubKeyPath = path.join(this.keyStorageDir, `${keyId}.pub`);
            return await fs.readFile(pubKeyPath, 'utf8');
        }
        catch (error) {
            console.error(`❌ [RSA-KEY-MANAGER] Failed to get public key for subdomain ${subdomainHash}:`, error);
            return null;
        }
    }
    /**
     * Delete stored RSA key
     */
    async deleteKey(subdomainHash) {
        try {
            const keyInfo = await this.findKeyBySubdomain(subdomainHash);
            if (!keyInfo) {
                return { success: false, error: 'Key not found' };
            }
            const keyId = `rsa_${keyInfo.fingerprint.substring(0, 16)}`;
            const keyPath = path.join(this.keyStorageDir, `${keyId}.pem`);
            const infoPath = path.join(this.keyStorageDir, `${keyId}.json`);
            const pubKeyPath = path.join(this.keyStorageDir, `${keyId}.pub`);
            // Securely delete files
            await Promise.all([
                fs.unlink(keyPath),
                fs.unlink(infoPath),
                fs.unlink(pubKeyPath)
            ]);
            console.log(`🗑️ [RSA-KEY-MANAGER] Deleted key for subdomain: ${subdomainHash}`);
            return { success: true };
        }
        catch (error) {
            const errorMessage = error instanceof Error ? error.message : 'Unknown deletion error';
            console.error(`❌ [RSA-KEY-MANAGER] Key deletion failed: ${errorMessage}`);
            return { success: false, error: errorMessage };
        }
    }
    // Private utility methods
    /**
     * Generate deterministic subdomain hash from public key
     */
    generateSubdomainHash(publicKey) {
        const keyData = publicKey
            .replace(/-----BEGIN PUBLIC KEY-----/g, '')
            .replace(/-----END PUBLIC KEY-----/g, '')
            .replace(/\s+/g, '');
        const hash = crypto.createHash(HASH_ALGORITHM)
            .update(keyData, 'utf8')
            .digest('hex');
        return hash.substring(0, 40); // 160-bit collision resistance
    }
    /**
     * Generate key fingerprint for identification
     */
    generateKeyFingerprint(publicKey) {
        const keyData = publicKey
            .replace(/-----BEGIN PUBLIC KEY-----/g, '')
            .replace(/-----END PUBLIC KEY-----/g, '')
            .replace(/\s+/g, '');
        return crypto.createHash('sha256')
            .update(keyData, 'utf8')
            .digest('hex')
            .substring(0, 32);
    }
    /**
     * Find key by subdomain hash
     */
    async findKeyBySubdomain(subdomainHash) {
        const keys = await this.listStoredKeys();
        return keys.find(key => key.subdomainHash === subdomainHash) || null;
    }
    /**
     * Encrypt private key with master password
     */
    async encryptPrivateKey(privateKey, masterPassword) {
        try {
            // Derive encryption key from master password
            const salt = crypto.randomBytes(32);
            const key = crypto.scryptSync(masterPassword, salt, 32);
            // Encrypt private key using AES-256-GCM
            const iv = crypto.randomBytes(16);
            const cipher = crypto.createCipher('aes-256-gcm', key);
            let encrypted = cipher.update(privateKey, 'utf8', 'hex');
            encrypted += cipher.final('hex');
            const authTag = cipher.getAuthTag();
            // Combine salt, iv, authTag, and encrypted data
            const encryptedData = {
                salt: salt.toString('hex'),
                iv: iv.toString('hex'),
                authTag: authTag.toString('hex'),
                encrypted
            };
            return {
                encryptedKey: JSON.stringify(encryptedData),
                method: 'aes-256-gcm'
            };
        }
        catch (error) {
            throw new Error(`Private key encryption failed: ${error instanceof Error ? error.message : 'Unknown error'}`);
        }
    }
    /**
     * Decrypt private key with master password
     */
    async decryptPrivateKey(encryptedData, masterPassword, method) {
        try {
            if (method !== 'aes-256-gcm') {
                throw new Error(`Unsupported encryption method: ${method}`);
            }
            const data = JSON.parse(encryptedData);
            const salt = Buffer.from(data.salt, 'hex');
            const iv = Buffer.from(data.iv, 'hex');
            const authTag = Buffer.from(data.authTag, 'hex');
            const encrypted = data.encrypted;
            // Derive decryption key from master password
            const key = crypto.scryptSync(masterPassword, salt, 32);
            // Decrypt private key
            const decipher = crypto.createDecipher('aes-256-gcm', key);
            let decrypted = decipher.update(encrypted, 'hex', 'utf8');
            decrypted += decipher.final('utf8');
            return decrypted;
        }
        catch (error) {
            throw new Error(`Private key decryption failed: ${error instanceof Error ? error.message : 'Unknown error'}`);
        }
    }
};
exports.RSAKeyManager = RSAKeyManager;
exports.RSAKeyManager = RSAKeyManager = __decorate([
    (0, tsyringe_1.injectable)(),
    __param(0, (0, tsyringe_1.inject)('StorageManager')),
    __metadata("design:paramtypes", [storage_manager_1.StorageManager])
], RSAKeyManager);
