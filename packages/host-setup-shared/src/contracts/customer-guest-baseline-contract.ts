import { createHash, createPublicKey } from 'node:crypto';
import type {CustomerDevelopmentGuestBaseline} from './customer-development-guest-baseline';

type CustomerGuestArchive = Readonly<{
  platform: 'darwin'; arch: 'arm64';
  sourceCommit: string; version: string; url: string; bytes: number; sha256: string;
  publisherTeamId: '8DVJD3J343'; bundleId: 'ai.aglit.desktop'; baselineFingerprint: string;
}>;
/** Packaged desktop releases do not require a Git runtime or update feed. */
export type CustomerGuestBaseline = CustomerGuestArchive & (
  | Readonly<{ kind: 'aglit-customer-native-guest-archive-v2' }>
  | Readonly<{ kind: 'aglit-customer-native-guest-baseline-v1';
      runtimeReleaseKeyId: string; runtimeReleasePublicKey: string; runtimeReleaseFeedUrl: string; portableGitSha256: string }>
);
export type NativeCustomerGuestBaseline = CustomerGuestBaseline | CustomerDevelopmentGuestBaseline;
export function parseCustomerGuestBaseline(value: unknown): CustomerGuestBaseline {
  const archive = !!value && typeof value === 'object' && 'kind' in value && value.kind === 'aglit-customer-native-guest-archive-v2';
  const keys = archive
    ? 'arch,baselineFingerprint,bundleId,bytes,kind,platform,publisherTeamId,sha256,sourceCommit,url,version'
    : 'arch,baselineFingerprint,bundleId,bytes,kind,platform,portableGitSha256,publisherTeamId,runtimeReleaseFeedUrl,runtimeReleaseKeyId,runtimeReleasePublicKey,sha256,sourceCommit,url,version';
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).sort().join(',') !== keys) throw new Error('Reviewed native guest baseline unavailable');
  const v = value as CustomerGuestBaseline;
  if ((!archive && v.kind !== 'aglit-customer-native-guest-baseline-v1') || v.platform !== 'darwin' || v.arch !== 'arm64' ||
      v.publisherTeamId !== '8DVJD3J343' || v.bundleId !== 'ai.aglit.desktop' || !/^[a-f0-9]{40}$/.test(v.sourceCommit) ||
      !/^\d+\.\d+\.\d+$/.test(v.version) || !Number.isSafeInteger(v.bytes) || v.bytes < 65536 || v.bytes > 4294967296 ||
      ![v.sha256, v.baselineFingerprint].every(x => typeof x === 'string' && /^[a-f0-9]{64}$/.test(x)) ||
      !/^https:\/\/github\.com\/[A-Za-z0-9_-]+\/[A-Za-z0-9_.-]+\/releases\/download\/[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+\.zip$/.test(v.url)) throw new Error('Closed immutable native guest archive required');
  if (v.kind === 'aglit-customer-native-guest-archive-v2') return Object.freeze({ ...v });
  if (![v.runtimeReleaseKeyId, v.portableGitSha256].every(x => typeof x === 'string' && /^[a-f0-9]{64}$/.test(x)) ||
      typeof v.runtimeReleasePublicKey !== 'string' || v.runtimeReleasePublicKey.length > 256 ||
      !/^-----BEGIN PUBLIC KEY-----\r?\n[A-Za-z0-9+/]{59}=\r?\n-----END PUBLIC KEY-----(?:\r?\n)?$/.test(v.runtimeReleasePublicKey) ||
      !/^https:\/\/github\.com\/[A-Za-z0-9_-]+\/[A-Za-z0-9_.-]+\.git#runtime-production\/darwin\/arm64\/[A-Za-z0-9_-]+$/.test(v.runtimeReleaseFeedUrl)) throw new Error('Closed legacy runtime baseline required');
  const key = createPublicKey(v.runtimeReleasePublicKey);
  if (key.asymmetricKeyType !== 'ed25519' || createHash('sha256').update(key.export({ type: 'spki', format: 'der' })).digest('hex') !== v.runtimeReleaseKeyId)
    throw new Error('Native embedded runtime verification key required');
  return Object.freeze({ ...v });
}
