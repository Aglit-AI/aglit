// RSA Key Manager types are now exported from the API package

// RSA Operations
export {
  RSAOperations,
  type RSASignOptions,
  type RSAVerifyOptions,
  type RSASignatureResult,
  type RSAVerificationResult,
} from './rsa-operations';

// Crypto Key helpers
import { CryptoKeyService } from './crypto-key-service';
export { CryptoKeyService };

// Export specific functions for convenience
export const deriveSubdomainHash = CryptoKeyService.deriveSubdomainHash;
export const derivePublicKeyFingerprint = CryptoKeyService.derivePublicKeyFingerprint;
