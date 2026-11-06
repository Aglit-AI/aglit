import {
  createAuthenticatedSiteRuntimeFetch,
  createDirectRemoteStreamTransport,
  mountAppStream,
  type RemoteStreamBinding,
  type RemoteStreamSurface,
} from '@aglit-ai/sdk/browser';
import { GENERATED_PUBLIC_API_ROUTE_SPECS } from '@aglit-ai/public-api-client/generated-routes';
import type { GeneratedPublicApiRoutes } from '@aglit-ai/public-api-client/generated-routes';

const SITE_NAME = 'deliverance';
const DEVICE_ID = '6ff440cb793a8849';
const EMPLOYEE_ID = 'aglit-milly-agent';
const HOSTING_CHAT = '1964fbb0-74a2-45a0-adf6-9a04537ef069';
const SITE_ORIGIN = `https://${SITE_NAME}.${DEVICE_ID}.sites.aglit.ai`;
// Window 9387 was enumerated on original Milly and accepted as the backend's
// default app stream ID. A replaced window must be inspected and updated here;
// never substitute another window, the whole desktop, or a service-default chat.
const BINDING: RemoteStreamBinding = {
  deviceId: DEVICE_ID,
  employeeId: EMPLOYEE_ID,
  sessionId: HOSTING_CHAT,
  streamId: '9387',
  target: { streamType: 'app', appId: 'com.sebsong.deliverance', windowId: '9387' },
};

type SiteContext = GeneratedPublicApiRoutes['/_sites/context']['output'];
const play = document.getElementById('play') as HTMLButtonElement;
const audio = document.getElementById('audio') as HTMLButtonElement;
const status = document.getElementById('status')!;
const viewer = document.getElementById('viewer')!;
let surface: RemoteStreamSurface | null = null;
let bootstrap: AbortController | null = null;
let attempt = 0;
let pending = false;
let suspended = false;

const resetAudio = () => {
  audio.disabled = true;
  audio.setAttribute('aria-pressed', 'false');
  audio.textContent = 'Enable audio';
};
const closeViewer = async (owned: RemoteStreamSurface | null = surface): Promise<boolean> => {
  if (surface === owned) {
    surface = null;
    resetAudio();
  }
  try {
    await owned?.destroy();
    return true;
  } catch {
    return false;
  }
};

async function start() {
  if (pending || suspended || surface) return;
  pending = true;
  play.disabled = true;
  status.textContent = 'Connecting to Milly…';
  const current = ++attempt;
  const abort = new AbortController();
  bootstrap = abort;
  let candidate: RemoteStreamSurface | null = null;
  const active = () => current === attempt && !suspended;
  try {
    if (!window.isSecureContext || window.location.origin !== SITE_ORIGIN) {
      throw new Error('Open this game through its authenticated Demo Team site.');
    }
    const route = GENERATED_PUBLIC_API_ROUTE_SPECS['/_sites/context'];
    const response = await fetch(route.pathTemplate, {
      credentials: 'same-origin', cache: 'no-store', redirect: 'error', signal: abort.signal,
    });
    if (!response.ok) throw new Error('Sign in as a current Demo Team member to play.');
    const context = await response.json() as SiteContext;
    if (context.site?.name !== SITE_NAME || context.site.deviceId !== DEVICE_ID ||
        context.site.employeeId !== EMPLOYEE_ID || typeof context.user?.email !== 'string' || !context.user.email.trim()) {
      throw new Error('The verified game site does not match Milly.');
    }
    const runtimeFetch = await createAuthenticatedSiteRuntimeFetch({
      deviceId: DEVICE_ID,
      authenticatedEmail: context.user.email,
      runtimeSessionId: HOSTING_CHAT,
      signal: abort.signal,
    });
    if (!active()) return;
    const transport = createDirectRemoteStreamTransport(BINDING, {
      baseUrl: window.location.origin, runtimeFetch, captureSpeakerAudio: true,
    });
    candidate = mountAppStream(viewer, {
      transport, title: 'Deliverance on Milly', interactive: true, keyboardMode: 'hold',
      onStateChange(state) {
        if (!active()) return;
        if (state === 'connected') {
          status.textContent = 'Connected. Choose Take control, then click the game.';
          audio.disabled = false;
        } else if (state === 'closed') {
          status.textContent = 'Game connection closed. Press Play to reconnect.';
          void closeViewer(candidate).then(cleaned => {
            if (active() && !surface && !cleaned) {
              status.textContent = 'Milly could not confirm viewer cleanup. Press Play to retry.';
            }
          });
          play.disabled = pending || suspended || surface !== null;
        } else status.textContent = 'Connecting to Milly…';
      },
      onError() {
        if (active()) status.textContent = 'Milly’s saved game window is unavailable. Restore it before trying again.';
      },
    });
    surface = candidate;
    await candidate.connect();
    if (!active()) await closeViewer(candidate);
  } catch (error) {
    const cleaned = await closeViewer(candidate);
    if (active()) {
      resetAudio();
      status.textContent = candidate ? 'Milly’s saved game window is unavailable. Restore it before trying again.'
        : error instanceof Error ? error.message : 'The game could not connect.';
      if (!cleaned) status.textContent += ' Milly could not confirm viewer cleanup.';
    }
  } finally {
    if (bootstrap === abort) bootstrap = null;
    if (current === attempt) {
      pending = false;
      play.disabled = suspended || surface !== null;
    }
  }
}

play.addEventListener('click', () => { void start(); });
audio.addEventListener('click', () => {
  const owned = surface;
  if (!owned || audio.disabled) return;
  const enabled = owned.video.muted;
  owned.video.muted = !enabled;
  audio.setAttribute('aria-pressed', String(enabled));
  audio.textContent = enabled ? 'Mute audio' : 'Enable audio';
  if (enabled) void owned.video.play().catch(() => {
    if (surface !== owned) return;
    owned.video.muted = true;
    audio.setAttribute('aria-pressed', 'false');
    audio.textContent = 'Enable audio';
    status.textContent = 'Audio could not start. Try Enable audio again.';
  });
});
window.addEventListener('pagehide', () => {
  suspended = true;
  ++attempt;
  pending = false;
  bootstrap?.abort();
  bootstrap = null;
  play.disabled = true;
  void closeViewer();
});
window.addEventListener('pageshow', event => {
  if (!event.persisted) return;
  suspended = false;
  play.disabled = false;
  status.textContent = 'Press Play to reconnect.';
});
