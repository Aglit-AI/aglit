import { createXaiUpstream } from './providers/xai';
import type { ModelAccessCredential } from '../model-connection-service';
const capabilities = new Map<string, { expires: number; result: Promise<boolean> }>();
/** A provider label or a text-model entitlement is not evidence of voice access.
 * Probe this exact admitted account without microphone audio or user content. */
export function grokVoiceAccess(binding: ModelAccessCredential, revision: string,
  connect: typeof createXaiUpstream = createXaiUpstream): Promise<boolean> {
  if (binding.provider !== 'xai' || !['https://api.x.ai/v1', 'https://cli-chat-proxy.grok.com/v1'].includes(binding.baseUrl) ||
      binding.expiresAt !== undefined && binding.expiresAt <= Date.now()) return Promise.resolve(false);
  const key = JSON.stringify([binding.ownerId, binding.accountId, revision]);
  const cached = capabilities.get(key);
  if (cached && cached.expires > Date.now()) return cached.result;
  const result = new Promise<boolean>(resolve => {
    let upstream: ReturnType<typeof createXaiUpstream> | undefined, settled = false;
    const finish = (available: boolean) => {
      if (settled) return;
      settled = true; clearTimeout(deadline); upstream?.close(); resolve(available);
    };
    const deadline = setTimeout(() => finish(false), 7000);
    try {
      upstream = connect({ authorization: binding.apiKey, voice: 'eve', handlers: {
        onReady() { finish(true); }, onError() { finish(false); }, onClose() { finish(false); },
        onAudio() {}, onTranscript() {}, onToolCall() {},
      } });
      if (settled) upstream.close();
    } catch { finish(false); }
  });
  if (capabilities.size >= 128) capabilities.delete(capabilities.keys().next().value!);
  capabilities.set(key, { expires: Date.now() + 60000, result });
  return result;
}
