/// <reference types="jest" />
/**
 * Integration test for RSA signature verification between client and server
 * This test ensures our consolidated signature approach works correctly
 */

import { RSAOperations } from './rsa-operations';
import * as crypto from 'crypto';

describe('RSA Signature Integration', () => {
  let testKeypair: { publicKey: string; privateKey: string };

  beforeAll(() => {
    // Generate test keypair (same as production)
    testKeypair = crypto.generateKeyPairSync('rsa', {
      modulusLength: 4096,
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
      publicExponent: 65537,
    });
  });

  describe('Consolidated Signature Approach', () => {
    it('should create signatures that match server verification expectations', () => {
      const timestamp = Date.now();

      // Client: Use consolidated signing method
      const clientResult = RSAOperations.signForSubdomainRegistration(
        testKeypair.publicKey,
        timestamp,
        testKeypair.privateKey
      );

      expect(clientResult.signature).toBeDefined();
      expect(clientResult.algorithm).toBe('RSA-SHA256');
      expect(clientResult.padding).toBe('PKCS1');
    });

    it('should verify correctly with server-side logic', () => {
      const timestamp = Date.now();

      // Client: Create signature
      const clientResult = RSAOperations.signForSubdomainRegistration(
        testKeypair.publicKey,
        timestamp,
        testKeypair.privateKey
      );

      // Server: Verify signature (exact logic from Cloudflare Worker)
      const normalizedPublicKey = testKeypair.publicKey.replace(/\r\n/g, '\n').trim();
      const serverSignedData = normalizedPublicKey + timestamp.toString();

      const isValid = crypto.verify(
        'RSA-SHA256',
        Buffer.from(serverSignedData, 'utf8'),
        {
          key: normalizedPublicKey,
          padding: crypto.constants.RSA_PKCS1_PADDING,
        },
        Buffer.from(clientResult.signature, 'hex')
      );

      expect(isValid).toBe(true);
    });

    it('should handle different public key line ending formats', () => {
      const timestamp = Date.now();

      // Test with different line endings
      const keyWithCRLF = testKeypair.publicKey.replace(/\n/g, '\r\n');
      const keyWithLF = testKeypair.publicKey.replace(/\r\n/g, '\n');

      // Both should produce the same signature when using consolidated method
      const signatureCRLF = RSAOperations.signForSubdomainRegistration(
        keyWithCRLF,
        timestamp,
        testKeypair.privateKey
      );

      const signatureLF = RSAOperations.signForSubdomainRegistration(
        keyWithLF,
        timestamp,
        testKeypair.privateKey
      );

      // Both should verify correctly with server logic
      const normalizedKey = testKeypair.publicKey.replace(/\r\n/g, '\n').trim();
      const signedData = normalizedKey + timestamp.toString();

      const validCRLF = crypto.verify(
        'RSA-SHA256',
        Buffer.from(signedData, 'utf8'),
        {
          key: normalizedKey,
          padding: crypto.constants.RSA_PKCS1_PADDING,
        },
        Buffer.from(signatureCRLF.signature, 'hex')
      );

      const validLF = crypto.verify(
        'RSA-SHA256',
        Buffer.from(signedData, 'utf8'),
        {
          key: normalizedKey,
          padding: crypto.constants.RSA_PKCS1_PADDING,
        },
        Buffer.from(signatureLF.signature, 'hex')
      );

      expect(validCRLF).toBe(true);
      expect(validLF).toBe(true);
    });

    it('should reject invalid signatures', () => {
      const timestamp = Date.now();
      const wrongTimestamp = timestamp + 1000;

      // Client: Create signature with correct timestamp
      const clientResult = RSAOperations.signForSubdomainRegistration(
        testKeypair.publicKey,
        timestamp,
        testKeypair.privateKey
      );

      // Server: Try to verify with wrong timestamp (should fail)
      const normalizedPublicKey = testKeypair.publicKey.replace(/\r\n/g, '\n').trim();
      const wrongSignedData = normalizedPublicKey + wrongTimestamp.toString();

      const isValid = crypto.verify(
        'RSA-SHA256',
        Buffer.from(wrongSignedData, 'utf8'),
        {
          key: normalizedPublicKey,
          padding: crypto.constants.RSA_PKCS1_PADDING,
        },
        Buffer.from(clientResult.signature, 'hex')
      );

      expect(isValid).toBe(false);
    });
  });

  describe('Error Prevention', () => {
    it('should prevent the old data mismatch issue', () => {
      const timestamp = Date.now();

      // This test ensures we don't regress to the old problematic approach
      // where client and server used different data formats

      // Client: Use consolidated method
      const clientResult = RSAOperations.signForSubdomainRegistration(
        testKeypair.publicKey,
        timestamp,
        testKeypair.privateKey
      );

      // Server: Use exact same normalization
      const normalizedPublicKey = testKeypair.publicKey.replace(/\r\n/g, '\n').trim();
      const serverSignedData = normalizedPublicKey + timestamp.toString();

      // Should verify successfully (this would fail with the old approach)
      const isValid = crypto.verify(
        'RSA-SHA256',
        Buffer.from(serverSignedData, 'utf8'),
        {
          key: normalizedPublicKey,
          padding: crypto.constants.RSA_PKCS1_PADDING,
        },
        Buffer.from(clientResult.signature, 'hex')
      );

      expect(isValid).toBe(true);
    });
  });
});
