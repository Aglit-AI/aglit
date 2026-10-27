import type { BrowserWindow } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { ensureCustomerWindowsPrivateDirectory, runCustomerWindowsVerification } from './customer-windows-private-custody';

/** A closed projection of existing renderer observations; never requests capture,
 * getStats, input, transport reconnection, or a qualification receipt. Keep this
 * function self-contained: its compiled text also runs in the renderer. */
function projectRtcState(input: any) {
  const object = (v: any): any => v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  const number = (v: any) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= Number.MAX_SAFE_INTEGER ? v : null;
  const bool = (v: any) => typeof v === 'boolean' ? v : null;
  const choice = (v: any, choices: string[]) => choices.includes(v) ? v : null;
  const peer = (v: any) => choice(v, ['new','connecting','connected','disconnected','failed','closed']);
  const ice = (v: any) => choice(v, ['new','checking','connected','completed','disconnected','failed','closed']);
  const counters = (v: any, keys: string[]) => Object.fromEntries(keys.map(key => [key, number(object(v)[key])]));
  const pair = (v: any) => v && typeof v === 'object' ? {
    state: choice(v.state, ['frozen','waiting','in-progress','failed','succeeded']),
    localCandidateType: choice(v.localCandidateType, ['host','srflx','prflx','relay']),
    remoteCandidateType: choice(v.remoteCandidateType, ['host','srflx','prflx','relay']),
    localProtocol: choice(v.localProtocol, ['udp','tcp']),
    remoteProtocol: choice(v.remoteProtocol, ['udp','tcp']),
  } : null;
  const uuid = (v: any) => typeof v === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(v) ? v : null;
  const quality = (value: any) => {
    if (!value || typeof value !== 'object') return null;
    const v = object(value), capture = object(v.capture), video = object(v.videoElement);
    return {
      webrtcSessionId: uuid(v.webrtcSessionId),
      peerConnectionState: peer(v.peerConnectionState), iceConnectionState: ice(v.iceConnectionState),
      capture: { ...counters(capture, ['width','height','frameRate','stalledSampleCount']),
        readyState: choice(capture.readyState, ['live','ended']), muted: bool(capture.muted) },
      outbound: counters(v.outbound, ['frameWidth','frameHeight','framesEncoded','framesSent','bytesSent','packetsSent','framesPerSecond']),
      inbound: counters(v.inbound, ['frameWidth','frameHeight','framesDecoded','framesDropped','bytesReceived','packetsReceived','packetsLost']),
      videoElement: { ...counters(video, ['videoWidth','videoHeight','currentTime','renderedWidth','renderedHeight']),
        readyState: choice(video.readyState, [0,1,2,3,4] as any) },
      selectedCandidatePair: pair(v.selectedCandidatePair),
    };
  };
  const steps = ['reconnect-request-skipped-background','reconnect-request-skipped-cooldown','reconnect-request-accepted',
    'stop-viewer','start-skipped-background','start-skipped-prerequisites','start-requested','soft-reconnect-scheduled',
    'before-create-session','after-session-create','input-channel-open','ice-candidate-error','ice-state-change','peer-state-change',
    'remote-track','after-create-offer','before-set-local-description','after-set-local-description',
    'after-local-description-ready-for-offer','after-ice-gathering-for-offer','before-offer-submit','after-offer-submit',
    'offer-submit-timeout-continuing','handshake-timeout','signaling-events','answer-applied','remote-ice-candidate',
    'poll-failure','startup-error','startup-transient-retry-scheduled','foreground-reconnect-skipped',
    'foreground-reconnect-requested','viewer-backgrounded-hidden','media-progress-stalled-observed',
    'media-progress-unmeasurable','media-progress-baseline','media-progress-flat','active-reconnect-skipped-stale-session',
    'active-reconnect-stale-connecting','active-reconnect-requested'];
  const v = object(input);
  return {
    sampledAt: number(v.sampledAt),
    // Only fixed product paths are retained; arbitrary paths can contain private names.
    origin: typeof v.origin === 'string' && /^(https:\/\/console\.aglit\.(ai|app)|http:\/\/127\.0\.0\.1:\d{1,5})$/.test(v.origin) ? v.origin : 'other',
    pathname: choice(v.pathname, ['/','/setup/local-employee','/pipeline']) ?? 'other',
    debugStatePresent: bool(v.debugStatePresent), hostDomPresent: bool(v.hostDomPresent), viewerStepsDomPresent: bool(v.viewerStepsDomPresent),
    host: quality(v.host), viewer: quality(v.viewer),
    hosts: (Array.isArray(v.hosts) ? v.hosts : []).slice(0, 8).map((entry: any) => {
      const h = object(entry);
      return { webrtcSessionId: uuid(h.webrtcSessionId), connectionState: peer(h.connectionState),
        iceConnectionState: ice(h.iceConnectionState), lastHostEventAt: number(h.lastHostEventAt),
        captureSettings: counters(h.captureSettings, ['width','height','frameRate']), lastHostQuality: quality(h.lastHostQuality) };
    }),
    viewerSteps: (Array.isArray(v.viewerSteps) ? v.viewerSteps : []).slice(-20).map((entry: any) => {
      const s = object(entry);
      return { ts: number(s.ts), step: choice(s.step, steps) ?? 'other',
        peerConnectionState: peer(s.peerConnectionState), peerIceConnectionState: ice(s.peerIceConnectionState),
        peerIceGatheringState: choice(s.peerIceGatheringState, ['new','gathering','complete']),
        peerSignalingState: choice(s.peerSignalingState, ['stable','have-local-offer','have-remote-offer','have-local-pranswer','have-remote-pranswer','closed']) };
    }),
  };
}

const writeReceipt = String.raw`
$ErrorActionPreference='Stop'
$r=[Console]::In.ReadToEnd()|ConvertFrom-Json
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User
$acl=New-Object Security.AccessControl.FileSecurity
$acl.SetOwner($sid);$acl.SetAccessRuleProtection($true,$false)
foreach($who in @($sid,(New-Object Security.Principal.SecurityIdentifier('S-1-5-18')))){
 $acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($who,'FullControl','Allow')))
}
$bytes=[Convert]::FromBase64String($r.bytes)
if($bytes.Length -gt 65536){throw 'Bounded diagnostic required'}
$stream=[IO.FileStream]::new($r.file,[IO.FileMode]::CreateNew,[Security.AccessControl.FileSystemRights]::FullControl,[IO.FileShare]::None,4096,[IO.FileOptions]::WriteThrough,$acl)
try{$stream.Write($bytes,0,$bytes.Length);$stream.Flush($true)}finally{$stream.Dispose()}
[Console]::Write('saved')
`;

export async function captureCustomerHostStreamDiagnostics(deps: {
  window: BrowserWindow; assertOwner: () => Promise<void>; profile: string;
}) {
  if (process.platform !== 'win32') throw Error('Native Windows stream diagnostics required');
  const window = deps.window, contents = window.webContents, id = contents.id, windowId = window.id;
  const originalUrl = contents.getURL();
  const assertOriginal = async () => {
    await deps.assertOwner();
    if (window.isDestroyed() || window.id !== windowId || contents.isDestroyed() || contents.id !== id ||
        window.webContents !== contents || contents.getURL() !== originalUrl)
      throw Error('Original diagnostic window changed');
  };
  await assertOriginal();
  const program = `(() => {
    const readNode = id => { const node = document.getElementById(id); const text = node?.textContent;
      if (!text || text.length > 65536) return null; try { return JSON.parse(text); } catch { return null; } };
    const debug = window.__aglitRemoteDesktopWebRtcDebugState ?? window.__AGLIT_REMOTE_DESKTOP_WEBRTC_DEBUG__;
    const host = readNode('aglit-remote-desktop-host-debug');
    const steps = readNode('aglit-remote-desktop-viewer-steps');
    return JSON.stringify((${projectRtcState.toString()})({ sampledAt: Date.now(), origin: location.origin, pathname: location.pathname,
      debugStatePresent: !!debug, hostDomPresent: !!host, viewerStepsDomPresent: !!steps,
      host: debug?.latestQuality?.host, viewer: debug?.latestQuality?.viewer,
      hosts: host?.activeRequests, viewerSteps: debug?.viewerSteps ?? steps }));
  })()`;
  const sample = async () => {
    await assertOriginal();
    const startedAt = Date.now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const state: { status: 'observed' | 'read-timeout' | 'read-failed' } = { status: 'observed' };
    let observation: ReturnType<typeof projectRtcState> | null = null;
    try {
      const raw = await Promise.race([contents.executeJavaScript(program, false), new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => { state.status = 'read-timeout'; reject(Error('Read timed out')); }, 3000);
      })]);
      if (typeof raw !== 'string' || Buffer.byteLength(raw) > 32768) throw Error('Invalid observation');
      observation = projectRtcState(JSON.parse(raw));
    } catch { if (state.status !== 'read-timeout') state.status = 'read-failed'; }
    finally { if (timer) clearTimeout(timer); }
    await assertOriginal();
    const policy = contents.getWebRTCIPHandlingPolicy();
    const webRtcIpHandlingPolicy = ['default','default_public_interface_only','default_public_and_private_interfaces','disable_non_proxied_udp'].includes(policy) ? policy : null;
    return { startedAt, completedAt: Date.now(), status: state.status, webRtcIpHandlingPolicy, observation };
  };
  const first = await sample();
  await new Promise<void>(resolve => setTimeout(resolve, 16000));
  const second = await sample();
  await assertOriginal();
  const summary = { firstRead: first.status, secondRead: second.status,
    debugStateObserved: [first, second].some(s => s.observation?.debugStatePresent === true),
    hostQualityObserved: [first, second].some(s => Boolean(s.observation?.host || s.observation?.hosts.some((h: { lastHostQuality: unknown }) => h.lastHostQuality))),
    viewerQualityObserved: [first, second].some(s => Boolean(s.observation?.viewer)) };
  const receipt = { kind: 'aglit-host-stream-diagnostics-v1', acceptanceClaim: false,
    existingStatsMayBeStale: true, summary, samples: [first, second] };
  const directory = path.join(path.resolve(deps.profile), 'diagnostics');
  await ensureCustomerWindowsPrivateDirectory(path.resolve(deps.profile));
  await ensureCustomerWindowsPrivateDirectory(directory);
  await assertOriginal();
  const file = path.join(directory, 'stream-' + randomUUID() + '.json');
  const bytes = Buffer.from(JSON.stringify(receipt) + '\n');
  if (bytes.length > 65536) throw Error('Bounded stream diagnostic required');
  if (await runCustomerWindowsVerification(writeReceipt, { file, bytes: bytes.toString('base64') }) !== 'saved')
    throw Error('Private stream diagnostic unavailable');
  await assertOriginal();
  const stat = await fs.promises.lstat(file);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size !== bytes.length)
    throw Error('Original stream diagnostic changed');
  return { path: file, summary };
}
