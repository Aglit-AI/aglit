import * as crypto from 'crypto';

const RSA_KEY_SIZE = 4096;
const RSA_PUBLIC_EXPONENT = 65537;
const SIGNATURE_ALGORITHM = 'RSA-SHA256';

export interface RSASignOptions {
  padding?: number;
  saltLength?: number;
}

export interface RSAVerifyOptions {
  padding?: number;
  saltLength?: number;
}

export interface RSASignatureResult {
  signature: string;
  algorithm: string;
  padding: 'PKCS1' | 'PSS';
  timestamp: string;
}

export interface RSAVerificationResult {
  isValid: boolean;
  algorithm: string;
  padding: 'PKCS1' | 'PSS';
  timestamp: string;
  error?: string;
}

/**
 * Core RSA operations with standardized padding support
 */
export class RSAOperations {
  /**
   * Sign data using RSA with PKCS1 v1.5 padding (default)
   */
  static signWithPKCS1(data: string, privateKey: string): RSASignatureResult {
    try {
      const signature = crypto.sign(SIGNATURE_ALGORITHM, Buffer.from(data, 'utf8'), {
        key: privateKey,
        padding: crypto.constants.RSA_PKCS1_PADDING,
      });

      return {
        signature: signature.toString('hex'),
        algorithm: SIGNATURE_ALGORITHM,
        padding: 'PKCS1',
        timestamp: new Date().toISOString(),
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown signing error';
      throw new Error(`RSA PKCS1 signing failed: ${errorMessage}`);
    }
  }

  /**
   * Sign public key + timestamp for subdomain registration (PKCS1 v1.5)
   * This consolidates the data creation and signing to avoid inconsistencies
   */
  static signForSubdomainRegistration(
    publicKey: string,
    timestamp: number,
    privateKey: string
  ): RSASignatureResult {
    try {
      // Normalize public key format (consistent with server)
      const normalizedPublicKey = publicKey.replace(/\r\n/g, '\n').trim();

      // Create signed data: normalizedPublicKey + timestamp
      const signedData = normalizedPublicKey + timestamp.toString();

      const signature = crypto.sign(SIGNATURE_ALGORITHM, Buffer.from(signedData, 'utf8'), {
        key: privateKey,
        padding: crypto.constants.RSA_PKCS1_PADDING,
      });

      return {
        signature: signature.toString('hex'),
        algorithm: SIGNATURE_ALGORITHM,
        padding: 'PKCS1',
        timestamp: new Date().toISOString(),
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown signing error';
      throw new Error(`Subdomain registration signing failed: ${errorMessage}`);
    }
  }

  /**
   * Sign data using RSA with PSS padding
   */
  static signWithPSS(data: string, privateKey: string): RSASignatureResult {
    try {
      const signature = crypto.sign(SIGNATURE_ALGORITHM, Buffer.from(data, 'utf8'), {
        key: privateKey,
        padding: crypto.constants.RSA_PKCS1_PSS_PADDING,
        saltLength: crypto.constants.RSA_PSS_SALTLEN_DIGEST,
      });

      return {
        signature: signature.toString('hex'),
        algorithm: SIGNATURE_ALGORITHM,
        padding: 'PSS',
        timestamp: new Date().toISOString(),
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown signing error';
      throw new Error(`RSA PSS signing failed: ${errorMessage}`);
    }
  }

  /**
   * Verify signature using RSA with PKCS1 v1.5 padding (default)
   */
  static verifyWithPKCS1(
    data: string,
    signature: string,
    publicKey: string
  ): RSAVerificationResult {
    try {
      const isValid = crypto.verify(
        SIGNATURE_ALGORITHM,
        Buffer.from(data, 'utf8'),
        {
          key: publicKey,
          padding: crypto.constants.RSA_PKCS1_PADDING,
        },
        Buffer.from(signature, 'hex')
      );

      return {
        isValid,
        algorithm: SIGNATURE_ALGORITHM,
        padding: 'PKCS1',
        timestamp: new Date().toISOString(),
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown verification error';
      return {
        isValid: false,
        algorithm: SIGNATURE_ALGORITHM,
        padding: 'PKCS1',
        timestamp: new Date().toISOString(),
        error: errorMessage,
      };
    }
  }

  /**
   * Verify signature using RSA with PSS padding
   */
  static verifyWithPSS(data: string, signature: string, publicKey: string): RSAVerificationResult {
    try {
      const isValid = crypto.verify(
        SIGNATURE_ALGORITHM,
        Buffer.from(data, 'utf8'),
        {
          key: publicKey,
          padding: crypto.constants.RSA_PKCS1_PSS_PADDING,
          saltLength: crypto.constants.RSA_PSS_SALTLEN_DIGEST,
        },
        Buffer.from(signature, 'hex')
      );

      return {
        isValid,
        algorithm: SIGNATURE_ALGORITHM,
        padding: 'PSS',
        timestamp: new Date().toISOString(),
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown verification error';
      return {
        isValid: false,
        algorithm: SIGNATURE_ALGORITHM,
        padding: 'PSS',
        timestamp: new Date().toISOString(),
        error: errorMessage,
      };
    }
  }

  /**
   * Attempt verification with multiple padding schemes
   */
  static verifyWithFallback(
    data: string,
    signature: string,
    publicKey: string
  ): RSAVerificationResult {
    // Try PKCS1 v1.5 first (recommended)
    const pkcs1Result = this.verifyWithPKCS1(data, signature, publicKey);
    if (pkcs1Result.isValid) {
      return pkcs1Result;
    }

    // Fallback to PSS
    const pssResult = this.verifyWithPSS(data, signature, publicKey);
    if (pssResult.isValid) {
      return pssResult;
    }

    // Return PKCS1 result with fallback indication
    return {
      ...pkcs1Result,
      error: `Both PKCS1 and PSS verification failed. PKCS1 error: ${pkcs1Result.error}, PSS error: ${pssResult.error}`,
    };
  }

  /**
   * Generate RSA keypair
   */
  static generateKeyPair(password?: string): { publicKey: string; privateKey: string } {
    return crypto.generateKeyPairSync('rsa', {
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
  }

  /**
   * Extract key information from public key
   */
  static getKeyInfo(publicKey: string): { keySize: number; valid: boolean } {
    try {
      const keyObject = crypto.createPublicKey(publicKey);
      const keyDetails = keyObject.asymmetricKeyDetails;

      return {
        keySize: keyDetails?.modulusLength || 0,
        valid: (keyDetails?.modulusLength || 0) >= 2048,
      };
    } catch (error) {
      return {
        keySize: 0,
        valid: false,
      };
    }
  }
}
