import type { KVNamespace } from '@cloudflare/workers-types';
export type ThirdPartyDeviceAuthEnv = {
  ENVIRONMENT?: string;
  SCOPED_REMOTE_DEVICES?: KVNamespace;
};
export type DeviceAuthResult =
  | {
      ok: true;
      deviceId: string;
      signedPath: string;
      publicKeyFingerprint?: string;
      ownerUserId?: string;
      ownerEmail?: string;
    }
  | {
      ok: false;
      status: number;
      code: string;
      message: string;
    };
export declare const verifyThirdPartyDeviceRequest: (input: {
  request: Request;
  bodySha256: string;
  expectedPath?: string;
  /** Only scoped employee-file routes authenticate a signed stream manifest. */
  expectedSignatureVersion?: 'v1' | 'asset-v1';
  env: ThirdPartyDeviceAuthEnv;
}) => Promise<DeviceAuthResult>;
export declare const buildCanonicalThirdPartyDeviceRequest: (params: {
  method: string;
  path: string;
  timestamp: string;
  nonce: string;
  deviceId: string;
  bodySha256: string;
}) => string;
//# sourceMappingURL=device-signature-auth.d.ts.map
