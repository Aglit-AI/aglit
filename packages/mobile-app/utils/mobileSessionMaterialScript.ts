import { publicMobileEncryptionMaterial, publicMobileSigningMaterial } from './mobileWebViewSecurity';

type Material = {
  remoteDeviceId: string | null; remoteSessionId: string | null; remoteSessionToken: string | null;
  clientInstanceId: string | null; signingKeys: unknown; encryptionKeys: unknown;
  verifiedIdentity?: { accountId: string; fingerprint: string };
};

/** Shared page protocol. Public key projection is repeated at the final serialization boundary. */
export function buildMobileSessionMaterialScript(value: Material): string {
  if (value.verifiedIdentity && (!value.remoteDeviceId || !/^[0-9a-f]{64}$/.test(value.verifiedIdentity.fingerprint) ||
      !value.verifiedIdentity.accountId.trim())) throw new Error('Verified native identity required');
  const material = { ...value, signingKeys: publicMobileSigningMaterial(value.signingKeys),
    encryptionKeys: publicMobileEncryptionMaterial(value.encryptionKeys) };
  return '(function(){var m=' + JSON.stringify(material) + ';' +
    'if(m.remoteDeviceId){window.__AGLIT_REMOTE_DEVICE_ID__=m.remoteDeviceId;window.__AGLIT_REMOTE_SESSION_DEVICE_ID__=m.remoteDeviceId;' +
    'try{localStorage.setItem("aglit.remoteSession.deviceId",m.remoteDeviceId);}catch(_){}}' +
    'if(m.remoteSessionId){window.__AGLIT_RESTORED_REMOTE_SESSION_ID__=m.remoteSessionId;window.__AGLIT_REMOTE_SESSION_ID__=m.remoteSessionId;' +
    'try{localStorage.setItem("aglit.remoteSession.sessionId",m.remoteSessionId);}catch(_){}}' +
    'if(m.remoteSessionToken){window.__AGLIT_REMOTE_SESSION_TOKEN__=m.remoteSessionToken;' +
    'try{localStorage.setItem("aglit.remoteSession.token",m.remoteSessionToken);}catch(_){}' +
    'var cookie="; path=/; SameSite=Lax"+(location.protocol==="https:"?"; Secure":"");' +
    'document.cookie="aglit_remote_session="+encodeURIComponent(m.remoteSessionToken)+cookie;' +
    'document.cookie="aglit_remote_session_token="+encodeURIComponent(m.remoteSessionToken)+cookie;}' +
    buildMobileVerifiedIdentityScript(value.remoteDeviceId, value.verifiedIdentity) +
    'if(m.clientInstanceId){window.__AGLIT_REMOTE_CLIENT_ID__=m.clientInstanceId;' +
    'try{localStorage.setItem("aglit.remoteSession.clientId",m.clientInstanceId);}catch(_){}}' +
    'if(m.signingKeys)window.__AGLIT_RESTORED_SIGNING_KEYS__=m.signingKeys;' +
    'window.__AGLIT_RESTORED_ENCRYPTION_KEYS__=m.encryptionKeys;' +
    'window.__AGLIT_MOBILE_BRIDGE_READY__=true;' +
    'dispatchEvent(new CustomEvent("aglitMobileBridgeRuntimeUpdated",{detail:{source:"native-session-material",deviceId:m.remoteDeviceId}}));' +
    '})();true;';
}

/** Publish only the native-verified public pin; never mutate session/key material. */
export function buildMobileVerifiedIdentityScript(remoteDeviceId: string | null, verifiedIdentity?: Material['verifiedIdentity']): string {
  if (!verifiedIdentity) return '';
  if (!remoteDeviceId || !/^[0-9a-f]{64}$/.test(verifiedIdentity.fingerprint) || !verifiedIdentity.accountId.trim())
    throw new Error('Verified native identity required');
  return '(function(){var m=' + JSON.stringify({ remoteDeviceId, verifiedIdentity }) + ';' +
    'if(m.verifiedIdentity&&m.remoteDeviceId){var identityScope=JSON.stringify([m.verifiedIdentity.accountId.trim().toLowerCase(),m.remoteDeviceId]);' +
    'var pinKey="aglit.verified-device-identity.v2:"+encodeURIComponent(JSON.stringify([identityScope,m.remoteDeviceId]));' +
    'var previous=localStorage.getItem(pinKey);if(previous&&previous!==m.verifiedIdentity.fingerprint)throw new Error("Computer identity changed");localStorage.setItem(pinKey,m.verifiedIdentity.fingerprint);}' +
    '})();';
}
