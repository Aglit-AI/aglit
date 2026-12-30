import { x25519 } from '@noble/curves/ed25519';
import {projectPhoneProof} from './mobileProjectIdentity';
import * as Crypto from 'expo-crypto';
import { describeSshAccess } from '@aglit-ai/runtime-api/provider/ssh-access';
import { NativeModules, Platform } from 'react-native';
import * as SecureStore from 'expo-secure-store';
import {
  generateNonce, prepareSignedRemoteSessionRequest, signRaw,
} from '@aglit-ai/public-api-client/mobile-remote-session-client';
import { mobileDeviceIdentityStorageKey } from '../utils/mobileDeviceIdentity';
import { performVerifiedMobileDeviceRequest, type NativeDeviceAssetContext } from '../utils/verifiedMobileDeviceRequest';

const directConnectionHelp = 'Direct connection blocked or unreachable. Try the same trusted Wi-Fi. ' +
  (Platform.OS === 'ios' ? 'On this device, open Settings → Apps → Aglit → Local Network and turn it on for the installed app. ' : '') +
  'On Mac, enable Aglit in Privacy & Security → Local Network and allow incoming connections in Network → Firewall → Options. ' +
  'On Windows, use Windows Security → Firewall & network protection → Allow an app through firewall. Allow Aglit on private networks only.';

function streamKey() {
  const hex = (bytes: Uint8Array) => Array.from(bytes, n => n.toString(16).padStart(2,'0')).join('');
  const secret = Crypto.getRandomBytes(32);
  return { publicKey:hex(x25519.getPublicKey(secret)), secret:hex(secret) };
}

type NativeSsh = {
  createIdentity(): Promise<{ id: string; public_key: string }>;
  execute(id: string, username: string, hostKey: string, url: string, headers: Record<string, string>, command: string, timeout: number):
    Promise<{ output: string; exit_code: number; protocol: 'SSH-2.0'; host_key_verified: true }>;
  executePeer?: (...args: [...Parameters<NativeSsh['execute']>, unknown]) => ReturnType<NativeSsh['execute']>;
  close(id: string): Promise<void>;
};
export function describeMobileSshAccess() {
  const available = Platform.OS === 'android' && !!NativeModules.MobileSsh;
  return { ...describeSshAccess(), mobile_native_client: available,
    mobile: available ? 'Native SSH execution is available on this phone. Use p1_employee with ssh_execute and an exact paired device_id. The original host must opt in through Remote Control.' : 'This installed phone build does not include native SSH.',
    mobile_connect: available ? 'ssh DEVICE_ID --command "COMMAND" in the phone terminal, or p1_employee request_json {"action":"ssh_execute","device_id":"DEVICE_ID","command":"COMMAND"}' : null };
}

export const mobileSshDescription = 'ssh_execute runs a real native SSH client on this phone through the existing paired-device tunnel. request_json: {"action":"ssh_execute","device_id":"EXACT_PAIRED_DEVICE_ID","command":"COMMAND","timeout_ms":30000}. The target must be the signed-in owner’s personal Mac with Remote Control enabled. SSH uses an ephemeral phone key and the host key received over the verified encrypted pairing; no passwords or arbitrary hosts/ports. Maximum 120 seconds and 1 MiB combined output. Commands have SSH exec semantics, not a persistent terminal. A timeout has an unknown outcome; inspect before retrying.';

async function pairedTransport(getContext: () => NativeDeviceAssetContext,
  ensureSession: (id: string, signal?: AbortSignal) => Promise<void>, deviceId: string, signal?: AbortSignal) {
    const initial = getContext();
    await ensureSession(deviceId, signal);
    const context = getContext(), session = context.sessions[deviceId];
    if (context.accountId !== initial.accountId || context.scopeId !== initial.scopeId || !context.deviceIds.includes(deviceId) ||
        !session?.sessionToken || !session.serverPublicKey || session.verifiedAccountId !== context.accountId ||
        !/^[0-9a-f]{64}$/.test(session.verifiedIdentityFingerprint ?? '')) throw new Error('Verified SSH pairing required');
    const pinKey = mobileDeviceIdentityStorageKey(context.accountId!, deviceId);
    const assertCurrent = async () => {
      const current = getContext(), paired = current.sessions[deviceId];
      if (signal?.aborted || !context.accountId || current.accountId !== context.accountId ||
          current.scopeId !== context.scopeId || !current.deviceIds.includes(deviceId) ||
          current.signing !== context.signing || current.encryption !== context.encryption ||
          paired?.sessionToken !== session.sessionToken || paired.serverPublicKey !== session.serverPublicKey ||
          paired.verifiedAccountId !== context.accountId || paired.verifiedIdentityFingerprint !== session.verifiedIdentityFingerprint ||
          await SecureStore.getItemAsync(pinKey) !== session.verifiedIdentityFingerprint) throw new Error('SSH pairing or account changed');
    };
    await assertCurrent();
    const url = new URL(context.runtimeBaseUrl);
    if (url.protocol !== 'https:' || url.username || url.password) throw new Error('Secure SSH transport required');
    const route = (operation: 'open' | 'close' | 'stream') => {
      const target = new URL(url);
      target.pathname = '/remote-access/api/ssh/' + operation; target.search = ''; target.hash = '';
      target.searchParams.set('deviceId', deviceId); return target;
    };
    const streamRequest = async (tunnelId: string, peerRoute?: unknown) => {
      if (!peerRoute) throw Error('Update both devices to use direct WireGuard connections.');
      const direct = 'https://peer.invalid';
      await assertCurrent();
      const stream = route('stream'); stream.searchParams.set('tunnel_id', tunnelId);
      const signed = prepareSignedRemoteSessionRequest({}, {
        requestContext: { method: 'GET', path: stream.toString() }, signing: context.signing,
        remoteSessionToken: session.sessionToken, headers: context.headers, generateNonce,
        signRequest: ({ privateKeyBase64, dataToSign, algorithm }) => signRaw(privateKeyBase64, dataToSign, algorithm),
      });
      for (const [query, header] of [['_v', 'version'], ['_ts', 'timestamp'], ['_nonce', 'nonce'], ['_sig', 'signature']])
        stream.searchParams.set(query, signed.headers['x-aglit-request-' + header]);
      const target = new URL(stream.pathname + stream.search, direct);
      target.protocol = 'wss:';
      return {stream: target, headers: {'X-Aglit-Remote-Session': session.sessionToken!}};
    };
    return {context, route, assertCurrent, streamRequest};
}

type ProjectOperation = {Action:'list'|'read'|'write'|'readBytes'|'writeBytes'|'mkdir'|'remove'; Path:string; Content?:string; Expected?:string; Data?:string; Previous?:string; Exclusive?:boolean};
export async function mobileProjectFile(getContext: () => NativeDeviceAssetContext,
  ensureSession: (id:string, signal?:AbortSignal)=>Promise<void>, deviceId:string, group:string, operation:ProjectOperation, local:Parameters<typeof projectPhoneProof>[0], signal?:AbortSignal) {
  const native = NativeModules.MobileProviderProxyModule;
  if (!native?.available || !native.projectFile || !['ios','android'].includes(Platform.OS)) throw Error('This build does not include project files');
  const {context,route,assertCurrent,streamRequest} = await pairedTransport(getContext,ensureSession,deviceId,signal);
  const phone_proof = await projectPhoneProof(local,context,deviceId,group,context.sessions[deviceId].sessionToken!,assertCurrent);
  const wg = streamKey();
  const opened = await performVerifiedMobileDeviceRequest(context.scopeId, deviceId, {
    method:'POST', path:route('open').toString(), body:{wireguard_key:wg.publicKey,purpose:'project-smb',project_id:group,client_platform:Platform.OS,phone_proof},
  }, () => ({...getContext(),signal}));
  const id = opened.tunnel_id;
  if (typeof id !== 'string' || !/^[a-f0-9-]{36}$/.test(id)) throw Error('Invalid project session');
  const close = () => performVerifiedMobileDeviceRequest(context.scopeId,deviceId,{
    method:'POST',path:route('close').toString(),body:{tunnel_id:id},
  },getContext).catch(()=>undefined);
  let checking = false, invalid = false;
  const timer = setInterval(() => {
    if (!checking && !invalid) {
      checking = true;
      void assertCurrent().catch(() => { invalid = true; return close(); }).finally(() => { checking = false; });
    }
  },1000);
  try {
    await assertCurrent();
    const project = opened.project as {groupId?:string;user?:string;password?:string} | undefined;
    if (project?.groupId !== group || project.user !== 'projectmember' || !/^[a-f0-9]{64}$/.test(project.password ?? ''))
      throw Error('Invalid enrolled project credentials');
    // A failure after upgrading must never cause a second SMB operation.
    const peerRoute = opened.peerRoute;
    const {stream,headers} = await streamRequest(id, peerRoute);
    const result = JSON.parse(await native.projectFile(JSON.stringify({...operation, WireGuardSecret:wg.secret, PeerRoute:peerRoute, Group:group,Password:project.password,URL:stream.toString(),Headers:headers})));
    await assertCurrent();
    if (!invalid && result?.error === 'direct project connection unreachable') throw Error(directConnectionHelp);
    if (invalid || typeof result?.text !== 'string') throw Error(result?.error || 'Project operation failed');
    return result as {text:string;data?:string;entries?:Array<{name:string;directory:boolean}>};
  } finally { clearInterval(timer); await close(); }
}

export function createMobileSsh(
  getContext: () => NativeDeviceAssetContext,
  ensureSession: (deviceId: string, signal?: AbortSignal) => Promise<void>,
) {
  return async (raw: unknown, signal?: AbortSignal): Promise<Record<string, unknown>> => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Invalid SSH request');
    const input = raw as Record<string, unknown>;
    if (Object.keys(input).some(key => !['action', 'device_id', 'command', 'timeout_ms'].includes(key)) ||
        input.action !== 'ssh_execute' || typeof input.device_id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(input.device_id) ||
        typeof input.command !== 'string' || !input.command.trim() || input.command.length > 16000 || input.command.includes('\0')) throw new Error('Invalid SSH request');
    const timeout = input.timeout_ms ?? 30000;
    if (typeof timeout !== 'number' || !Number.isInteger(timeout) || timeout < 1000 || timeout > 120000) throw new Error('SSH timeout must be 1000–120000 milliseconds');
    const native: NativeSsh | undefined = NativeModules.MobileSsh;
    if (Platform.OS !== 'android' || !native) throw new Error('This installed phone build does not include native SSH');
    const deviceId = input.device_id;
    if (signal?.aborted) throw new Error('SSH stopped');
    const {context,route,assertCurrent,streamRequest} = await pairedTransport(getContext,ensureSession,deviceId,signal);
    const identity = await native.createIdentity();
    let tunnelId: string | undefined, timer: ReturnType<typeof setInterval> | undefined;
    let invalid = false, checking = false;
    const cancel = () => { invalid = true; void native.close(identity.id); };
    signal?.addEventListener('abort', cancel, { once: true });
    try {
      await assertCurrent();
      const wg = streamKey();
      const opened = await performVerifiedMobileDeviceRequest(context.scopeId, deviceId, {
        method: 'POST', path: route('open').toString(), body: { wireguard_key:wg.publicKey, public_key: identity.public_key },
      }, () => ({ ...getContext(), signal }));
      if (typeof opened.tunnel_id !== 'string' || !/^[a-f0-9-]{36}$/.test(opened.tunnel_id) ||
          typeof opened.username !== 'string' || !/^[A-Za-z0-9._-]{1,64}$/.test(opened.username) ||
          typeof opened.host_key !== 'string' || !/^ssh-ed25519 [A-Za-z0-9+/]{68}$/.test(opened.host_key)) throw new Error('Invalid SSH endpoint identity');
      tunnelId = opened.tunnel_id;
      await assertCurrent();
      const peerRoute = native.executePeer ? opened.peerRoute : undefined;
      const {stream,headers} = await streamRequest(tunnelId, peerRoute);
      timer = setInterval(() => {
        if (checking) return;
        checking = true; void assertCurrent().catch(cancel).finally(() => { checking = false; });
      }, 1000);
      if (invalid) throw new Error('SSH stopped');
      const args: Parameters<NativeSsh['execute']> = [identity.id, opened.username, opened.host_key, stream.toString(), headers, input.command, timeout];
      if (!native.executePeer || !NativeModules.MobileProviderProxyModule?.projectFile) throw Error('Update Aglit to use WireGuard.');
      const {port} = JSON.parse(await NativeModules.MobileProviderProxyModule.projectFile(JSON.stringify({
        Action:'openSSH', WireGuardSecret:wg.secret, PeerRoute:peerRoute,
      })));
      if (!Number.isInteger(port) || port<1024 || port>65535) throw Error(directConnectionHelp);
      await assertCurrent();
      const result = await native.executePeer(...args, {port,certificate:(peerRoute as {certificate:string}).certificate});
      await assertCurrent();
      if (invalid) throw new Error('SSH stopped; command outcome may be unknown');
      return { success: result.exit_code === 0, device_id: deviceId, ...result, completion_observed: true };
    } catch (error) {
      if ((error as {code?: string} | null)?.code === 'SSH_UNREACHABLE') throw Error(directConnectionHelp);
      throw error;
    } finally {
      clearInterval(timer); signal?.removeEventListener('abort', cancel);
      await native.close(identity.id).catch(() => {});
      if (tunnelId) await performVerifiedMobileDeviceRequest(context.scopeId, deviceId, {
        method: 'POST', path: route('close').toString(), body: { tunnel_id: tunnelId },
      }, getContext).catch(() => { /* The server also closes on stream loss and owner revocation. */ });
    }
  };
}
